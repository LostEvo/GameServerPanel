import { discordWebhookEndpoint, parseDiscordWebhookUrl, type DiscordWebhookPayload } from "../notifications";

export type DiscordSendResult =
  | { ok: true }
  /** Später erneut versuchen (Rate-Limit, Netzwerk, Fehler bei Discord) */
  | { ok: false; retry: true; retryAfterMs: number | null; message: string }
  /** Erneut senden hilft nicht; `gone`: der Webhook existiert nicht mehr oder ist ungültig */
  | { ok: false; retry: false; gone: boolean; message: string };

export interface DiscordSendOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const MAX_RETRY_AFTER_MS = 15 * 60 * 1000;

/**
 * Schickt eine Nachricht an einen Discord-Webhook. Nur offizielle Discord-Adressen werden angesprochen,
 * Weiterleitungen nicht verfolgt. Der Token taucht in keiner Fehlermeldung auf.
 */
export async function sendDiscordWebhook(
  webhookUrl: string,
  payload: DiscordWebhookPayload,
  options: DiscordSendOptions = {},
): Promise<DiscordSendResult> {
  const webhook = parseDiscordWebhookUrl(webhookUrl);
  if (!webhook) {
    return { ok: false, retry: false, gone: true, message: "Keine gültige Discord-Webhook-Adresse." };
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(discordWebhookEndpoint(webhook), {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "GameServerPanel (notifications)" },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    });
  } catch (error) {
    const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      ok: false,
      retry: true,
      retryAfterMs: null,
      message: timeout ? "Discord hat nicht rechtzeitig geantwortet." : "Discord ist nicht erreichbar.",
    };
  }
  if (response.ok) {
    await response.body?.cancel();
    return { ok: true };
  }
  const body = await readJson(response);
  if (response.status === 429) {
    const seconds =
      typeof body?.retry_after === "number" ? body.retry_after : Number(response.headers.get("retry-after"));
    const retryAfterMs =
      Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, MAX_RETRY_AFTER_MS) : null;
    return {
      ok: false,
      retry: true,
      retryAfterMs,
      message: "Discord begrenzt gerade die Nachrichten (HTTP 429).",
    };
  }
  if (response.status >= 500) {
    return {
      ok: false,
      retry: true,
      retryAfterMs: null,
      message: `Fehler bei Discord (HTTP ${response.status}).`,
    };
  }
  const detail = typeof body?.message === "string" ? `: ${body.message.slice(0, 200)}` : "";
  const gone = response.status === 401 || response.status === 403 || response.status === 404;
  return {
    ok: false,
    retry: false,
    gone,
    message: gone
      ? `Discord kennt diesen Webhook nicht mehr (HTTP ${response.status})${detail}.`
      : `Discord hat die Nachricht abgelehnt (HTTP ${response.status})${detail}.`,
  };
}

async function readJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const text = (await response.text()).slice(0, 10_000);
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
