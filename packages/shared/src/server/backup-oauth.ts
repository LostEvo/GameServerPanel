import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { OAuthBackupTargetType, RcloneToken } from "../backups/targets";

/**
 * Anmeldung bei OneDrive, Google Drive und Dropbox für Backup-Ziele (OAuth 2.0 Authorization Code mit
 * PKCE). Das Panel tauscht den Code gegen ein Token im Format von rclone; der Daemon erneuert es danach
 * selbst und meldet das neue Token zurück.
 */

interface OAuthProvider {
  authorizeUrl: string;
  tokenUrl: string;
  scopes: readonly string[];
  /** Zusätzliche Parameter der Login-Seite, damit der Anbieter ein Refresh-Token ausstellt */
  extra: Readonly<Record<string, string>>;
}

export const BACKUP_OAUTH_PROVIDERS: Readonly<Record<OAuthBackupTargetType, OAuthProvider>> = {
  onedrive: {
    authorizeUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scopes: ["Files.ReadWrite", "User.Read", "offline_access"],
    extra: { prompt: "select_account" },
  },
  gdrive: {
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scopes: ["https://www.googleapis.com/auth/drive.file"],
    extra: { access_type: "offline", prompt: "consent" },
  },
  dropbox: {
    authorizeUrl: "https://www.dropbox.com/oauth2/authorize",
    tokenUrl: "https://api.dropboxapi.com/oauth2/token",
    scopes: [],
    extra: { token_access_type: "offline" },
  },
};

/** Zufälliger state und PKCE-Verifier für einen Login */
export function createOAuthChallenge(): { state: string; verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString("base64url");
  return {
    state: randomBytes(24).toString("base64url"),
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
  };
}

export function backupOAuthAuthorizeUrl(
  type: OAuthBackupTargetType,
  input: { clientId: string; redirectUri: string; state: string; challenge: string },
): string {
  const provider = BACKUP_OAUTH_PROVIDERS[type];
  const url = new URL(provider.authorizeUrl);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (provider.scopes.length > 0) {
    url.searchParams.set("scope", provider.scopes.join(" "));
  }
  for (const [key, value] of Object.entries(provider.extra)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

const tokenResponseSchema = z.object({
  access_token: z.string().min(1).max(8192),
  token_type: z.string().max(32).optional(),
  refresh_token: z.string().min(1).max(8192),
  expires_in: z.coerce
    .number()
    .int()
    .positive()
    .max(10 * 365 * 24 * 3600)
    .optional(),
});

export class BackupOAuthError extends Error {
  constructor(
    readonly code: "token_exchange" | "no_refresh_token" | "account",
    message: string,
  ) {
    super(message);
    this.name = "BackupOAuthError";
  }
}

export interface BackupOAuthAccount {
  /** rclone-Token als JSON */
  token: string;
  /** E-Mail oder Name des verbundenen Kontos */
  account: string;
  /** Nur OneDrive: das Laufwerk des Kontos */
  driveId?: string;
  driveType?: "personal" | "business" | "documentLibrary";
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 15_000;

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length > 256 * 1024) {
    throw new Error("Antwort zu groß");
  }
  return JSON.parse(text) as unknown;
}

/** Tauscht den Code der Login-Seite gegen ein Token und liest das verbundene Konto. */
export async function exchangeBackupOAuthCode(
  type: OAuthBackupTargetType,
  input: { clientId: string; clientSecret: string; redirectUri: string; code: string; verifier: string },
  options: { fetch?: FetchLike; now?: Date } = {},
): Promise<BackupOAuthAccount> {
  const fetchImpl = options.fetch ?? fetch;
  const provider = BACKUP_OAUTH_PROVIDERS[type];
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: input.redirectUri,
    client_id: input.clientId,
    code_verifier: input.verifier,
  });
  if (input.clientSecret !== "") {
    body.set("client_secret", input.clientSecret);
  }
  let parsed: z.infer<typeof tokenResponseSchema>;
  try {
    const response = await fetchImpl(provider.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json = await readJson(response);
    if (!response.ok) {
      const description =
        typeof json === "object" && json !== null && "error_description" in json
          ? String(json.error_description).slice(0, 300)
          : `HTTP ${response.status}`;
      throw new BackupOAuthError("token_exchange", description);
    }
    const result = tokenResponseSchema.safeParse(json);
    if (!result.success) {
      const missingRefresh =
        typeof json === "object" && json !== null && !("refresh_token" in json) && "access_token" in json;
      throw new BackupOAuthError(
        missingRefresh ? "no_refresh_token" : "token_exchange",
        missingRefresh ? "Der Anbieter hat kein Refresh-Token ausgestellt." : "Unerwartete Antwort.",
      );
    }
    parsed = result.data;
  } catch (error) {
    if (error instanceof BackupOAuthError) {
      throw error;
    }
    throw new BackupOAuthError("token_exchange", error instanceof Error ? error.message : String(error));
  }
  const now = options.now ?? new Date();
  const token: RcloneToken = {
    access_token: parsed.access_token,
    token_type: parsed.token_type ?? "Bearer",
    refresh_token: parsed.refresh_token,
    expiry: new Date(now.getTime() + (parsed.expires_in ?? 3600) * 1000).toISOString(),
  };
  const account = await readAccount(type, parsed.access_token, fetchImpl);
  return { token: JSON.stringify(token), ...account };
}

const oneDriveSchema = z.object({
  id: z.string().min(1).max(255),
  driveType: z.enum(["personal", "business", "documentLibrary"]),
  owner: z.object({ user: z.object({ displayName: z.string().max(255).optional() }).optional() }).optional(),
});
const graphUserSchema = z.object({
  mail: z.string().max(255).nullish(),
  userPrincipalName: z.string().max(255).nullish(),
});
const googleAboutSchema = z.object({ user: z.object({ emailAddress: z.string().max(255).optional() }) });
const dropboxAccountSchema = z.object({ email: z.string().max(255).optional() });

async function readAccount(
  type: OAuthBackupTargetType,
  accessToken: string,
  fetchImpl: FetchLike,
): Promise<Omit<BackupOAuthAccount, "token">> {
  const get = async (url: string, method: "GET" | "POST" = "GET") => {
    const response = await fetchImpl(url, {
      method,
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new BackupOAuthError("account", `HTTP ${response.status} von ${new URL(url).host}`);
    }
    return readJson(response);
  };
  try {
    switch (type) {
      case "onedrive": {
        // rclone braucht Laufwerk und Typ; ohne sie lässt sich das Ziel nicht nutzen
        const drive = oneDriveSchema.safeParse(await get("https://graph.microsoft.com/v1.0/me/drive"));
        if (!drive.success) {
          throw new BackupOAuthError("account", "Das Konto hat kein OneDrive-Laufwerk.");
        }
        let account = drive.data.owner?.user?.displayName ?? "";
        const user = graphUserSchema.safeParse(
          await get("https://graph.microsoft.com/v1.0/me").catch(() => null),
        );
        if (user.success) {
          account = user.data.mail ?? user.data.userPrincipalName ?? account;
        }
        return { account, driveId: drive.data.id, driveType: drive.data.driveType };
      }
      case "gdrive": {
        const about = googleAboutSchema.safeParse(
          await get("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)"),
        );
        return { account: about.success ? (about.data.user.emailAddress ?? "") : "" };
      }
      case "dropbox": {
        const info = dropboxAccountSchema.safeParse(
          await get("https://api.dropboxapi.com/2/users/get_current_account", "POST"),
        );
        return { account: info.success ? (info.data.email ?? "") : "" };
      }
    }
  } catch (error) {
    if (type === "onedrive") {
      throw error instanceof BackupOAuthError
        ? error
        : new BackupOAuthError("account", error instanceof Error ? error.message : String(error));
    }
    // Das Konto ist nur eine Anzeige; ohne Leserecht dafür bleibt es leer.
    return { account: "" };
  }
}
