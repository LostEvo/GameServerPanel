import "server-only";
import { getTranslations } from "next-intl/server";
import { notificationTargetInputSchema } from "@gsp/shared";
import { formBoolean, formString, formStrings, type ActionState } from "@/lib/action-state";
import type { NotificationResult } from "./services/notifications";
import { parseInput } from "./validation";

/** Liest das Formular eines Discord-Ziels (gemeinsam für Admin- und Server-Ziele). */
export async function readNotificationForm(formData: FormData, scope: "global" | "server", editing: boolean) {
  return parseInput(notificationTargetInputSchema({ scope, requireUrl: !editing }), {
    name: formString(formData, "name"),
    webhookUrl: formString(formData, "webhookUrl"),
    events: formStrings(formData, "events"),
    locale: formString(formData, "locale"),
    enabled: formBoolean(formData, "enabled"),
  });
}

export async function notificationErrorState(
  result: Exclude<NotificationResult<unknown>, { status: "ok" }> | { status: "forbidden" },
): Promise<ActionState> {
  const t = await getTranslations("notifications.errors");
  if (result.status === "forbidden") {
    return { status: "error", message: t("forbidden") };
  }
  if (result.error === "webhook_required") {
    return { status: "error", fieldErrors: { webhookUrl: t("webhook_required") } };
  }
  return { status: "error", message: t(result.error) };
}
