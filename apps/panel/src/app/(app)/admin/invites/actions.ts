"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { emailSchema } from "@gsp/shared";
import { formString, type ActionState } from "@/lib/action-state";
import { logActivity } from "@/server/activity";
import { requireAdminPermission } from "@/server/auth/guards";
import { isMailEnabled, trySendMail } from "@/server/mail/mailer";
import { buildMail } from "@/server/mail/templates";
import { getRequestMeta } from "@/server/request";
import { createInvite, inviteUrl, revokeInvite } from "@/server/services/invites";
import { getAllSettings } from "@/server/settings";
import { parseInput } from "@/server/validation";

const INVITE_VALIDITY_DAYS = [1, 3, 7, 14, 30] as const;

const inviteSchema = z.object({
  email: z.union([z.literal(""), emailSchema]).transform((value) => (value === "" ? null : value)),
  validDays: z.coerce
    .number()
    .int()
    .refine((value) => (INVITE_VALIDITY_DAYS as readonly number[]).includes(value)),
  sendMail: z.boolean(),
});

export interface CreatedInvite {
  url: string;
  mailed: boolean;
}

export async function createInviteAction(
  _state: ActionState<CreatedInvite>,
  formData: FormData,
): Promise<ActionState<CreatedInvite>> {
  const actor = await requireAdminPermission("users.manage");
  const t = await getTranslations("admin.invites");
  const parsed = await parseInput(inviteSchema, {
    email: formString(formData, "email"),
    validDays: formString(formData, "validDays"),
    sendMail: formString(formData, "sendMail") === "on",
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const { invite, code } = await createInvite({
    createdById: actor.user.id,
    email: parsed.data.email,
    validDays: parsed.data.validDays,
  });
  const url = inviteUrl(code);
  let mailed = false;
  const settings = await getAllSettings();
  if (parsed.data.email && parsed.data.sendMail && isMailEnabled(settings.mail)) {
    const mail = await buildMail("invite", {
      to: parsed.data.email,
      locale: settings.general.defaultLocale,
      panelName: settings.general.panelName,
      username: actor.user.displayName ?? actor.user.username,
      url,
    });
    mailed = await trySendMail(mail);
  }
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:invite.created",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { inviteId: invite.id, email: parsed.data.email ?? "", mailed },
  });
  revalidatePath("/admin/invites");
  return { status: "success", message: mailed ? t("createdMailed") : t("created"), data: { url, mailed } };
}

export async function revokeInviteAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("users.manage");
  const t = await getTranslations("admin.invites");
  const inviteId = formString(formData, "inviteId");
  const revoked = await revokeInvite(inviteId);
  if (!revoked) {
    return { status: "error", message: t("errors.revokeFailed") };
  }
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:invite.revoked",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { inviteId },
  });
  revalidatePath("/admin/invites");
  return { status: "success", message: t("revoked") };
}
