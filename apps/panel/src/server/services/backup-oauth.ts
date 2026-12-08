import "server-only";
import { cookies } from "next/headers";
import { z } from "zod";
import { isOAuthTargetType } from "@gsp/shared";
import {
  backupOAuthAuthorizeUrl,
  BackupOAuthError,
  createOAuthChallenge,
  decryptSecret,
  encryptSecret,
  exchangeBackupOAuthCode,
} from "@gsp/shared/server";
import type { CurrentSession } from "../auth/session";
import { env, secureCookies } from "../env";
import { connectBackupTarget, oauthTargetConfig } from "./backup-targets";

const STATE_COOKIE = "gsp_backup_oauth";
const STATE_TTL_SECONDS = 10 * 60;
const CALLBACK_PATH = "/api/backup-targets/oauth/callback";

/** Diese Adresse tragen Admins bei Microsoft, Google bzw. Dropbox als Redirect-URI ein. */
export function backupOAuthRedirectUri(): string {
  return `${env().APP_URL}${CALLBACK_PATH}`;
}

const pendingSchema = z.object({
  targetId: z.string().min(1).max(32),
  userId: z.string().min(1).max(32),
  state: z.string().min(16).max(128),
  verifier: z.string().min(43).max(128),
  exp: z.number().int(),
});

/** Startet den Login beim Anbieter; null, wenn das Ziel kein OAuth-Ziel ist. */
export async function startBackupOAuth(current: CurrentSession, targetId: string): Promise<string | null> {
  const config = await oauthTargetConfig(targetId);
  if (!config) {
    return null;
  }
  const { state, verifier, challenge } = createOAuthChallenge();
  const cookieStore = await cookies();
  cookieStore.set(
    STATE_COOKIE,
    encryptSecret(
      JSON.stringify({
        targetId,
        userId: current.user.id,
        state,
        verifier,
        exp: Math.floor(Date.now() / 1000) + STATE_TTL_SECONDS,
      }),
      env().APP_KEY,
    ),
    {
      httpOnly: true,
      // Der Anbieter leitet per Top-Level-GET zurück; dabei schickt der Browser Lax-Cookies mit.
      sameSite: "lax",
      secure: secureCookies(),
      path: CALLBACK_PATH,
      maxAge: STATE_TTL_SECONDS,
    },
  );
  return backupOAuthAuthorizeUrl(config.type, {
    clientId: config.clientId,
    redirectUri: backupOAuthRedirectUri(),
    state,
    challenge,
  });
}

export type BackupOAuthFinish =
  | { status: "ok"; targetId: string }
  | {
      status: "error";
      targetId: string | null;
      error: "state" | "denied" | "token_exchange" | "no_refresh_token" | "account" | "not_found";
    };

/** Schließt den Login ab: prüft state und Nutzer, tauscht den Code und speichert das Token. */
export async function finishBackupOAuth(
  current: CurrentSession,
  params: URLSearchParams,
): Promise<BackupOAuthFinish> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(STATE_COOKIE)?.value;
  cookieStore.delete({ name: STATE_COOKIE, path: CALLBACK_PATH });
  let pending: z.infer<typeof pendingSchema> | null = null;
  if (raw) {
    try {
      const parsed = pendingSchema.safeParse(JSON.parse(decryptSecret(raw, env().APP_KEY)));
      pending = parsed.success ? parsed.data : null;
    } catch {
      pending = null;
    }
  }
  if (
    !pending ||
    pending.userId !== current.user.id ||
    pending.exp < Math.floor(Date.now() / 1000) ||
    params.get("state") !== pending.state
  ) {
    return { status: "error", targetId: pending?.targetId ?? null, error: "state" };
  }
  const code = params.get("code");
  if (params.get("error") || !code) {
    return { status: "error", targetId: pending.targetId, error: "denied" };
  }
  const config = await oauthTargetConfig(pending.targetId);
  if (!config || !isOAuthTargetType(config.type)) {
    return { status: "error", targetId: null, error: "not_found" };
  }
  try {
    const account = await exchangeBackupOAuthCode(config.type, {
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      redirectUri: backupOAuthRedirectUri(),
      code: code.slice(0, 4096),
      verifier: pending.verifier,
    });
    if (!(await connectBackupTarget(current, pending.targetId, account))) {
      return { status: "error", targetId: null, error: "not_found" };
    }
  } catch (error) {
    if (error instanceof BackupOAuthError) {
      console.warn("Backup-Ziel: OAuth fehlgeschlagen", error.code, error.message);
      return { status: "error", targetId: pending.targetId, error: error.code };
    }
    throw error;
  }
  return { status: "ok", targetId: pending.targetId };
}
