"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { REGISTRATION_MODES, SMTP_SECURITY, emailSchema, localeSchema, type SettingsKey } from "@gsp/shared";
import { encryptSecret } from "@gsp/shared/server";
import { formBoolean, formString, type ActionState } from "@/lib/action-state";
import { logActivity } from "@/server/activity";
import { requireAdminPermission } from "@/server/auth/guards";
import { env } from "@/server/env";
import { sendMail } from "@/server/mail/mailer";
import { buildMail } from "@/server/mail/templates";
import { getRequestMeta } from "@/server/request";
import { getSettings, updateSettings } from "@/server/settings";
import { parseInput } from "@/server/validation";

async function saved(section: SettingsKey, actorId: string): Promise<ActionState> {
  const meta = await getRequestMeta();
  await logActivity({ event: "admin:settings.updated", actorId, ip: meta.ip, properties: { section } });
  revalidatePath("/", "layout");
  const t = await getTranslations("admin.settings");
  return { status: "success", message: t("saved") };
}

const generalSchema = z.object({
  panelName: z.string().trim().min(1).max(64),
  logoUrl: z
    .union([z.literal(""), z.url({ protocol: /^https?$/ }).max(512)])
    .transform((value) => (value === "" ? null : value)),
  defaultLocale: localeSchema,
});

export async function saveGeneralSettingsAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const actor = await requireAdminPermission("settings.manage");
  const parsed = await parseInput(generalSchema, {
    panelName: formString(formData, "panelName"),
    logoUrl: formString(formData, "logoUrl").trim(),
    defaultLocale: formString(formData, "defaultLocale"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  await updateSettings("general", parsed.data);
  return saved("general", actor.user.id);
}

const authSchema = z.object({
  registrationMode: z.enum(REGISTRATION_MODES),
  requireEmailVerification: z.boolean(),
  enforceAdminTwoFactor: z.boolean(),
  discordLoginEnabled: z.boolean(),
});

export async function saveAuthSettingsAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("settings.manage");
  const t = await getTranslations("admin.settings.auth");
  const parsed = await parseInput(authSchema, {
    registrationMode: formString(formData, "registrationMode"),
    requireEmailVerification: formBoolean(formData, "requireEmailVerification"),
    enforceAdminTwoFactor: formBoolean(formData, "enforceAdminTwoFactor"),
    discordLoginEnabled: formBoolean(formData, "discordLoginEnabled"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  // Wer die 2FA-Pflicht einschaltet, ohne selbst 2FA zu nutzen, würde sich sofort aussperren.
  if (parsed.data.enforceAdminTwoFactor && actor.user.totpEnabledAt === null) {
    return { status: "error", fieldErrors: { enforceAdminTwoFactor: t("errors.ownTwoFactor") } };
  }
  await updateSettings("auth", parsed.data);
  return saved("auth", actor.user.id);
}

const mailSchema = z
  .object({
    enabled: z.boolean(),
    host: z.string().trim().max(191),
    port: z.coerce.number().int().min(1).max(65_535),
    security: z.enum(SMTP_SECURITY),
    username: z.string().trim().max(191),
    password: z.string().max(1024),
    clearPassword: z.boolean(),
    fromAddress: z.union([z.literal(""), emailSchema]),
    fromName: z.string().trim().max(64),
  })
  .refine((value) => !value.enabled || value.host.length > 0, {
    path: ["host"],
    error: "validation.requiredWhenEnabled",
  })
  .refine((value) => !value.enabled || value.fromAddress.length > 0, {
    path: ["fromAddress"],
    error: "validation.requiredWhenEnabled",
  });

export async function saveMailSettingsAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("settings.manage");
  const parsed = await parseInput(mailSchema, {
    enabled: formBoolean(formData, "enabled"),
    host: formString(formData, "host"),
    port: formString(formData, "port"),
    security: formString(formData, "security"),
    username: formString(formData, "username"),
    password: formString(formData, "password"),
    clearPassword: formBoolean(formData, "clearPassword"),
    fromAddress: formString(formData, "fromAddress"),
    fromName: formString(formData, "fromName"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const { password, clearPassword, ...rest } = parsed.data;
  const current = await getSettings("mail");
  // Leeres Passwortfeld behält das gespeicherte Passwort; es wird nie an den Browser zurückgegeben.
  const storedPassword = clearPassword
    ? ""
    : password
      ? encryptSecret(password, env().APP_KEY)
      : current.password;
  await updateSettings("mail", { ...rest, password: storedPassword });
  return saved("mail", actor.user.id);
}

export async function sendTestMailAction(_state: ActionState): Promise<ActionState> {
  const actor = await requireAdminPermission("settings.manage");
  const t = await getTranslations("admin.settings.mail");
  const general = await getSettings("general");
  const mail = await buildMail("test", {
    to: actor.user.email,
    locale: actor.user.locale === "en" ? "en" : "de",
    panelName: general.panelName,
    username: actor.user.username,
  });
  try {
    await sendMail(mail);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { status: "error", message: t("testFailed", { message: message.slice(0, 300) }) };
  }
  return { status: "success", message: t("testSent", { email: actor.user.email }) };
}
