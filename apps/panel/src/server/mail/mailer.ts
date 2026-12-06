import "server-only";
import nodemailer from "nodemailer";
import type { SettingsValue } from "@gsp/shared";
import { decryptSecret } from "@gsp/shared/server";
import { env } from "../env";
import { getSettings } from "../settings";

type MailSettings = SettingsValue<"mail">;

/** Versand ist möglich, wenn eingeschaltet und Host sowie Absender gesetzt sind. */
export function isMailEnabled(mail: MailSettings): boolean {
  return mail.enabled && mail.host.length > 0 && mail.fromAddress.length > 0;
}

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

function createTransport(mail: MailSettings) {
  return nodemailer.createTransport({
    host: mail.host,
    port: mail.port,
    secure: mail.security === "tls",
    requireTLS: mail.security === "starttls",
    ignoreTLS: mail.security === "none",
    auth: mail.username
      ? { user: mail.username, pass: mail.password ? decryptSecret(mail.password, env().APP_KEY) : "" }
      : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
}

/** Verschickt eine Mail mit den gespeicherten SMTP-Einstellungen. Wirft, wenn der Versand nicht eingerichtet ist. */
export async function sendMail(message: OutgoingMail, override?: MailSettings): Promise<void> {
  const mail = override ?? (await getSettings("mail"));
  if (!isMailEnabled(mail)) {
    throw new Error("E-Mail-Versand ist nicht eingerichtet.");
  }
  const transport = createTransport(mail);
  try {
    await transport.sendMail({
      from: mail.fromName ? { name: mail.fromName, address: mail.fromAddress } : mail.fromAddress,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
  } finally {
    transport.close();
  }
}

/** Wie sendMail, aber Fehler werden nur protokolliert (für Mails, deren Ausbleiben den Ablauf nicht blockieren darf). */
export async function trySendMail(message: OutgoingMail): Promise<boolean> {
  try {
    await sendMail(message);
    return true;
  } catch (error) {
    console.error("Mailversand fehlgeschlagen", message.subject, error);
    return false;
  }
}
