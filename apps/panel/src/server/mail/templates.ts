import "server-only";
import { getTranslations } from "next-intl/server";
import type { Locale } from "@gsp/shared";
import type { OutgoingMail } from "./mailer";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

interface LayoutInput {
  panelName: string;
  heading: string;
  paragraphs: string[];
  action?: { label: string; url: string };
  footer: string;
}

/** Schlichtes, in allen Mailprogrammen lesbares Layout mit Inline-Styles. */
function renderLayout(input: LayoutInput): { html: string; text: string } {
  const paragraphs = input.paragraphs
    .map(
      (paragraph) =>
        `<p style="margin:0 0 14px;font-size:14px;line-height:22px;color:#33363d">${escapeHtml(paragraph)}</p>`,
    )
    .join("");
  const action = input.action
    ? `<p style="margin:22px 0"><a href="${escapeHtml(input.action.url)}" style="display:inline-block;background:#e8843f;color:#16110d;text-decoration:none;font-weight:600;font-size:14px;padding:10px 18px;border-radius:7px">${escapeHtml(input.action.label)}</a></p>
<p style="margin:0 0 14px;font-size:12px;line-height:18px;color:#6b7080;word-break:break-all">${escapeHtml(input.action.url)}</p>`
    : "";
  const html = `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f4f4f6;font-family:Inter,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
<table role="presentation" width="100%" style="max-width:520px;background:#ffffff;border:1px solid #e4e4e9;border-radius:10px" cellspacing="0" cellpadding="0">
<tr><td style="padding:24px 28px 8px;font-size:13px;font-weight:600;color:#a84a1c">${escapeHtml(input.panelName)}</td></tr>
<tr><td style="padding:8px 28px 20px">
<h1 style="margin:0 0 16px;font-size:20px;line-height:28px;color:#16171b">${escapeHtml(input.heading)}</h1>
${paragraphs}${action}
</td></tr>
<tr><td style="padding:14px 28px;border-top:1px solid #ececf0;font-size:12px;line-height:18px;color:#6b7080">${escapeHtml(input.footer)}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [
    input.heading,
    "",
    ...input.paragraphs,
    ...(input.action ? ["", `${input.action.label}: ${input.action.url}`] : []),
    "",
    "—",
    input.footer,
  ].join("\n");
  return { html, text };
}

type MailKind = "verifyEmail" | "passwordReset" | "emailChange" | "invite" | "test";

export async function buildMail(
  kind: MailKind,
  options: { to: string; locale: Locale; panelName: string; url?: string; username?: string },
): Promise<OutgoingMail> {
  const t = await getTranslations({ locale: options.locale, namespace: `mail.${kind}` });
  const tc = await getTranslations({ locale: options.locale, namespace: "mail" });
  const values = { panel: options.panelName, username: options.username ?? "" };
  const { html, text } = renderLayout({
    panelName: options.panelName,
    heading: t("heading", values),
    paragraphs: [t("body", values), ...(kind === "test" ? [] : [t("hint", values)])],
    action: options.url ? { label: t("action"), url: options.url } : undefined,
    footer: tc("footer", values),
  });
  return { to: options.to, subject: t("subject", values), html, text };
}
