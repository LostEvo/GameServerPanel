import "server-only";
import type { z } from "zod";
import { getTranslations } from "next-intl/server";
import type { ActionState } from "@/lib/action-state";

/**
 * Übersetzt Zod-Fehler in Feldmeldungen (erste Meldung je Feld).
 * Eigene Meldungen aus `refine` mit Schlüssel "validation.*" werden übersetzt, sonst nach Fehlercode.
 */
export async function zodFieldErrors(error: z.ZodError): Promise<Record<string, string>> {
  const t = await getTranslations("validation");
  const result: Record<string, string> = {};
  for (const issue of error.issues) {
    const field = issue.path.map(String).join(".") || "_form";
    if (result[field]) {
      continue;
    }
    if (issue.message.startsWith("validation.")) {
      result[field] = t(issue.message.slice("validation.".length) as Parameters<typeof t>[0]);
      continue;
    }
    switch (issue.code) {
      case "too_small":
        result[field] =
          issue.origin === "string" && Number(issue.minimum) <= 1
            ? t("required")
            : issue.origin === "string"
              ? t("tooShort", { min: Number(issue.minimum) })
              : t("tooSmall", { min: Number(issue.minimum) });
        break;
      case "too_big":
        result[field] =
          issue.origin === "string"
            ? t("tooLong", { max: Number(issue.maximum) })
            : t("tooBig", { max: Number(issue.maximum) });
        break;
      case "invalid_format":
        result[field] =
          issue.format === "email" ? t("email") : issue.format === "url" ? t("url") : t("format");
        break;
      case "invalid_type":
        result[field] = t("required");
        break;
      default:
        result[field] = t("invalid");
    }
  }
  return result;
}

/** Validiert Eingaben; bei Fehlern direkt ein fertiger ActionState. */
export async function parseInput<T extends z.ZodType>(
  schema: T,
  input: unknown,
): Promise<{ ok: true; data: z.output<T> } | { ok: false; state: ActionState<never> }> {
  const result = schema.safeParse(input);
  if (result.success) {
    return { ok: true, data: result.data };
  }
  return { ok: false, state: { status: "error", fieldErrors: await zodFieldErrors(result.error) } };
}
