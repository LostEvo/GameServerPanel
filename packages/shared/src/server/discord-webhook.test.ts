import { describe, expect, it, vi } from "vitest";
import { buildDiscordMessage } from "../notifications";
import { sendDiscordWebhook } from "./discord-webhook";

const URL_OK = "https://discordapp.com/api/webhooks/112233445566778899/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
const payload = buildDiscordMessage("test", { at: "2026-12-08T12:00:00.000Z" }, { locale: "de", appUrl: "" });

function respond(status: number, body: unknown = null, headers: Record<string, string> = {}) {
  return vi.fn<typeof fetch>(() =>
    Promise.resolve(new Response(body === null ? null : JSON.stringify(body), { status, headers })),
  );
}

describe("sendDiscordWebhook", () => {
  it("schickt an die kanonische Adresse ohne Weiterleitungen", async () => {
    const fetchImpl = respond(200, { id: "1" });
    expect(await sendDiscordWebhook(URL_OK, payload, { fetchImpl })).toEqual({ ok: true });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe(
      "https://discord.com/api/webhooks/112233445566778899/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789?wait=true",
    );
    expect(init?.redirect).toBe("error");
    expect(JSON.parse(init?.body as string)).toMatchObject({ allowed_mentions: { parse: [] } });
  });

  it("verweigert fremde Adressen ohne Anfrage", async () => {
    const fetchImpl = respond(200);
    const result = await sendDiscordWebhook("https://example.com/api/webhooks/1/2", payload, { fetchImpl });
    expect(result).toMatchObject({ ok: false, retry: false, gone: true });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("unterscheidet Rate-Limit, Serverfehler, gelöschte Webhooks und Ablehnung", async () => {
    expect(
      await sendDiscordWebhook(URL_OK, payload, { fetchImpl: respond(429, { retry_after: 2.5 }) }),
    ).toMatchObject({
      ok: false,
      retry: true,
      retryAfterMs: 2500,
    });
    expect(
      await sendDiscordWebhook(URL_OK, payload, { fetchImpl: respond(429, null, { "retry-after": "7" }) }),
    ).toMatchObject({ retry: true, retryAfterMs: 7000 });
    expect(await sendDiscordWebhook(URL_OK, payload, { fetchImpl: respond(502) })).toMatchObject({
      retry: true,
      retryAfterMs: null,
    });
    const gone = await sendDiscordWebhook(URL_OK, payload, {
      fetchImpl: respond(404, { message: "Unknown Webhook", code: 10015 }),
    });
    expect(gone).toMatchObject({ ok: false, retry: false, gone: true });
    expect(gone.ok ? "" : gone.message).toContain("Unknown Webhook");
    expect(gone.ok ? "" : gone.message).not.toContain("AbCdEf");
    expect(
      await sendDiscordWebhook(URL_OK, payload, { fetchImpl: respond(400, { message: "bad" }) }),
    ).toMatchObject({
      retry: false,
      gone: false,
    });
  });

  it("Netzwerkfehler sind wiederholbar", async () => {
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.reject(new TypeError("fetch failed")));
    expect(await sendDiscordWebhook(URL_OK, payload, { fetchImpl })).toMatchObject({
      ok: false,
      retry: true,
      message: "Discord ist nicht erreichbar.",
    });
  });
});
