"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { emailSchema, isValidApiScope, localeSchema, passwordSchema, usernameSchema } from "@gsp/shared";
import { isValidIpEntry } from "@gsp/shared/server";
import { formString, formStrings, type ActionState } from "@/lib/action-state";
import { requireUser } from "@/server/auth/guards";
import {
  beginTotpSetup,
  changeEmail,
  changePassword,
  confirmTotpSetup,
  disableTotp,
  regenerateRecoveryCodes,
  revokeOtherSessions,
  revokeSession,
  unlinkDiscord,
  updateProfile,
  type TotpSetup,
} from "@/server/services/account";
import { API_KEYS_PER_USER, createApiKey, deleteApiKey } from "@/server/services/api-keys";
import { addSshKey, deleteSshKey, SSH_KEYS_PER_USER } from "@/server/services/ssh-keys";
import { parseInput } from "@/server/validation";

const profileSchema = z.object({
  displayName: z
    .string()
    .trim()
    .max(64)
    .transform((value) => (value.length > 0 ? value : null)),
  username: usernameSchema,
  locale: localeSchema,
});

export async function updateProfileAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await requireUser();
  const t = await getTranslations("account.profile");
  const parsed = await parseInput(profileSchema, {
    displayName: formString(formData, "displayName"),
    username: formString(formData, "username"),
    locale: formString(formData, "locale"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await updateProfile(current, parsed.data);
  if (result === "username_taken") {
    return { status: "error", fieldErrors: { username: t("errors.usernameTaken") } };
  }
  revalidatePath("/", "layout");
  return { status: "success", message: t("saved") };
}

export async function changeEmailAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await requireUser();
  const t = await getTranslations("account.email");
  const parsed = await parseInput(z.object({ email: emailSchema, password: z.string().max(256) }), {
    email: formString(formData, "email"),
    password: formString(formData, "password"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await changeEmail(current, parsed.data);
  switch (result) {
    case "changed":
      revalidatePath("/", "layout");
      return { status: "success", message: t("changed") };
    case "confirmation_sent":
      return { status: "success", message: t("confirmationSent", { email: parsed.data.email }) };
    case "unchanged":
      return { status: "success", message: t("unchanged") };
    case "wrong_password":
      return { status: "error", fieldErrors: { password: t("errors.wrongPassword") } };
    case "taken":
      return { status: "error", fieldErrors: { email: t("errors.taken") } };
  }
}

const passwordChangeSchema = z
  .object({ currentPassword: z.string().max(256), newPassword: passwordSchema, passwordConfirm: z.string() })
  .refine((value) => value.newPassword === value.passwordConfirm, {
    path: ["passwordConfirm"],
    error: "validation.passwordMismatch",
  });

export async function changePasswordAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await requireUser({ allowMissingTwoFactor: true });
  const t = await getTranslations("account.password");
  const parsed = await parseInput(passwordChangeSchema, {
    currentPassword: formString(formData, "currentPassword"),
    newPassword: formString(formData, "newPassword"),
    passwordConfirm: formString(formData, "passwordConfirm"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await changePassword(current, parsed.data);
  if (result === "wrong_password") {
    return { status: "error", fieldErrors: { currentPassword: t("errors.wrongPassword") } };
  }
  revalidatePath("/account", "layout");
  return { status: "success", message: t("changed") };
}

export async function beginTotpSetupAction(): Promise<TotpSetup> {
  const current = await requireUser({ allowMissingTwoFactor: true });
  return beginTotpSetup(current);
}

export async function confirmTotpSetupAction(
  _state: ActionState<string[]>,
  formData: FormData,
): Promise<ActionState<string[]>> {
  const current = await requireUser({ allowMissingTwoFactor: true });
  const t = await getTranslations("account.twoFactor");
  const code = formString(formData, "code").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(code)) {
    return { status: "error", fieldErrors: { code: t("errors.invalid") } };
  }
  const result = await confirmTotpSetup(current, code);
  switch (result.status) {
    case "ok":
      // Kein revalidatePath: Die Seite würde sonst neu rendern, bevor die Recovery-Codes angezeigt wurden.
      // Der Client aktualisiert nach "Codes gesichert" selbst.
      return { status: "success", message: t("enabled"), data: result.recoveryCodes };
    case "invalid":
      return { status: "error", fieldErrors: { code: t("errors.invalid") } };
    case "expired":
      return { status: "error", message: t("errors.expired") };
  }
}

export async function disableTotpAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await requireUser();
  const t = await getTranslations("account.twoFactor");
  const result = await disableTotp(current, formString(formData, "code").replace(/\s+/g, ""));
  switch (result) {
    case "ok":
      revalidatePath("/account/security");
      return { status: "success", message: t("disabled") };
    case "required":
      return { status: "error", message: t("errors.required") };
    case "invalid_code":
      return { status: "error", message: t("errors.invalid") };
  }
}

export async function regenerateRecoveryCodesAction(
  _state: ActionState<string[]>,
  formData: FormData,
): Promise<ActionState<string[]>> {
  const current = await requireUser();
  const t = await getTranslations("account.twoFactor");
  const result = await regenerateRecoveryCodes(current, formString(formData, "code").replace(/\s+/g, ""));
  if (result.status === "invalid_code") {
    return { status: "error", message: t("errors.invalid") };
  }
  // Aktualisierung erst nach dem Schließen des Dialogs (siehe confirmTotpSetupAction).
  return { status: "success", message: t("regenerated"), data: result.recoveryCodes };
}

export async function unlinkDiscordAction(_state: ActionState): Promise<ActionState> {
  const current = await requireUser({ allowMissingTwoFactor: true });
  const t = await getTranslations("account.discord");
  const result = await unlinkDiscord(current);
  switch (result) {
    case "ok":
      revalidatePath("/account/security");
      return { status: "success", message: t("unlinked") };
    case "no_password":
      return { status: "error", message: t("errors.noPassword") };
    case "not_linked":
      return { status: "error", message: t("errors.notLinked") };
  }
}

export async function revokeSessionAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await requireUser();
  const t = await getTranslations("account.sessions");
  const sessionId = formString(formData, "sessionId");
  if (sessionId === current.session.id) {
    return { status: "error", message: t("errors.current") };
  }
  const revoked = await revokeSession(current, sessionId);
  revalidatePath("/account/sessions");
  return revoked
    ? { status: "success", message: t("revoked") }
    : { status: "error", message: t("errors.notFound") };
}

export async function revokeOtherSessionsAction(_state: ActionState): Promise<ActionState> {
  const current = await requireUser();
  const t = await getTranslations("account.sessions");
  const count = await revokeOtherSessions(current);
  revalidatePath("/account/sessions");
  return { status: "success", message: t("revokedOthers", { count }) };
}

const sshKeySchema = z.object({
  name: z.string().trim().min(1).max(64),
  publicKey: z.string().trim().min(1).max(16_384),
});

export async function addSshKeyAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await requireUser();
  const t = await getTranslations("account.sshKeys");
  const parsed = await parseInput(sshKeySchema, {
    name: formString(formData, "name"),
    publicKey: formString(formData, "publicKey"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await addSshKey(current, parsed.data.name, parsed.data.publicKey);
  if (result.status === "error") {
    if (result.error === "limit") {
      return { status: "error", message: t("errors.limit", { max: SSH_KEYS_PER_USER }) };
    }
    return { status: "error", fieldErrors: { publicKey: t(`errors.${result.error}`) } };
  }
  revalidatePath("/account/ssh-keys");
  return { status: "success", message: t("addedMessage") };
}

export async function deleteSshKeyAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await requireUser();
  const t = await getTranslations("account.sshKeys");
  const deleted = await deleteSshKey(current, formString(formData, "keyId"));
  revalidatePath("/account/ssh-keys");
  return deleted
    ? { status: "success", message: t("deleted") }
    : { status: "error", message: t("errors.notFound") };
}

const API_KEY_EXPIRY_DAYS = { never: null, days30: 30, days90: 90, days365: 365 } as const;

const apiKeySchema = z.object({
  name: z.string().trim().min(1).max(64),
  scopes: z.array(z.string()).min(1, { error: "validation.scopesRequired" }),
  allowedIps: z
    .string()
    .max(2000)
    .transform((value) =>
      Array.from(
        new Set(
          value
            .split(/[\s,]+/)
            .map((entry) => entry.trim())
            .filter((entry) => entry !== ""),
        ),
      ),
    )
    .refine((list) => list.length <= 20 && list.every(isValidIpEntry), { error: "validation.ipList" }),
  expiry: z.enum(Object.keys(API_KEY_EXPIRY_DAYS) as [keyof typeof API_KEY_EXPIRY_DAYS]),
});

/** Legt einen API-Key an; der Klartext kommt einmalig in data zurück. */
export async function createApiKeyAction(
  _state: ActionState<{ token: string }>,
  formData: FormData,
): Promise<ActionState<{ token: string }>> {
  const current = await requireUser();
  const t = await getTranslations("account.apiKeys");
  const parsed = await parseInput(apiKeySchema, {
    name: formString(formData, "name"),
    scopes: formStrings(formData, "scopes").filter(isValidApiScope),
    allowedIps: formString(formData, "allowedIps"),
    expiry: formString(formData, "expiry") || "never",
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const days = API_KEY_EXPIRY_DAYS[parsed.data.expiry];
  const result = await createApiKey(current, {
    name: parsed.data.name,
    scopes: parsed.data.scopes,
    allowedIps: parsed.data.allowedIps,
    expiresAt: days === null ? null : new Date(Date.now() + days * 24 * 60 * 60 * 1000),
  });
  if (result.status === "error") {
    return {
      status: "error",
      message:
        result.error === "limit" ? t("errors.limit", { max: API_KEYS_PER_USER }) : t("errors.invalidScopes"),
    };
  }
  revalidatePath("/account/api-keys");
  return { status: "success", message: t("created"), data: { token: result.token } };
}

export async function deleteApiKeyAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await requireUser();
  const t = await getTranslations("account.apiKeys");
  const deleted = await deleteApiKey(current, formString(formData, "keyId"));
  revalidatePath("/account/api-keys");
  return deleted
    ? { status: "success", message: t("deleted") }
    : { status: "error", message: t("errors.notFound") };
}
