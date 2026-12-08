import { describe, expect, it } from "vitest";
import {
  buildDiscordMessage,
  discordWebhookEndpoint,
  escapeDiscordText,
  maskDiscordWebhook,
  notificationTargetInputSchema,
  parseDiscordWebhookUrl,
  parseNotificationEvents,
} from "./notifications";

const ID = "112233445566778899";

function defined<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error("Wert fehlt");
  }
  return value;
}
const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-AbCdEfGhIjKlMnOpQrStUvWxYz0123";

describe("Discord-Webhook-Adressen", () => {
  it("erkennt offizielle Adressen samt Varianten und Thread", () => {
    for (const host of ["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"]) {
      expect(parseDiscordWebhookUrl(`https://${host}/api/webhooks/${ID}/${TOKEN}`)).toEqual({
        id: ID,
        token: TOKEN,
        threadId: null,
      });
    }
    expect(parseDiscordWebhookUrl(`https://discord.com/api/v10/webhooks/${ID}/${TOKEN}`)?.id).toBe(ID);
    const thread = parseDiscordWebhookUrl(
      `https://discord.com/api/webhooks/${ID}/${TOKEN}?thread_id=998877665544332211`,
    );
    expect(thread?.threadId).toBe("998877665544332211");
    expect(discordWebhookEndpoint(defined(thread))).toBe(
      `https://discord.com/api/webhooks/${ID}/${TOKEN}?wait=true&thread_id=998877665544332211`,
    );
  });

  it("lehnt fremde Hosts, HTTP und Tricks ab", () => {
    for (const url of [
      `http://discord.com/api/webhooks/${ID}/${TOKEN}`,
      `https://discord.com.evil.example/api/webhooks/${ID}/${TOKEN}`,
      `https://evil.example/discord.com/api/webhooks/${ID}/${TOKEN}`,
      `https://user@discord.com/api/webhooks/${ID}/${TOKEN}`,
      `https://discord.com/api/webhooks/${ID}/${TOKEN}/github`,
      `https://discord.com/api/webhooks/${ID}/${TOKEN}?thread_id=1&x=2`,
      `https://discord.com/api/webhooks/123/${TOKEN}`,
      "",
    ]) {
      expect(parseDiscordWebhookUrl(url), url).toBeNull();
    }
  });

  it("zeigt den Token nicht an", () => {
    const masked = maskDiscordWebhook(
      defined(parseDiscordWebhookUrl(`https://discord.com/api/webhooks/${ID}/${TOKEN}`)),
    );
    expect(masked).toContain(ID);
    expect(masked).not.toContain(TOKEN);
  });
});

describe("Formular", () => {
  it("erlaubt Node-Ereignisse nur für globale Ziele und sortiert", () => {
    const base = {
      name: "Team",
      webhookUrl: `https://discord.com/api/webhooks/${ID}/${TOKEN}`,
      locale: "de",
      enabled: true,
    };
    const global = notificationTargetInputSchema({ scope: "global", requireUrl: true });
    expect(global.parse({ ...base, events: ["node.offline", "server.crashed"] }).events).toEqual([
      "server.crashed",
      "node.offline",
    ]);
    const server = notificationTargetInputSchema({ scope: "server", requireUrl: true });
    expect(server.safeParse({ ...base, events: ["node.offline"] }).success).toBe(false);
    expect(server.safeParse({ ...base, events: [] }).success).toBe(false);
    const edit = notificationTargetInputSchema({ scope: "server", requireUrl: false });
    expect(edit.parse({ ...base, webhookUrl: "", events: ["backup.failed"] }).webhookUrl).toBe("");
  });

  it("liest gespeicherte Ereignisse tolerant", () => {
    expect(parseNotificationEvents(["backup.failed", "unbekannt", 3])).toEqual(["backup.failed"]);
    expect(parseNotificationEvents(null)).toEqual([]);
  });
});

describe("Nachrichten", () => {
  const at = "2026-12-08T12:00:00.000Z";

  it("Absturz mit Neustart, Link und entschärftem Namen", () => {
    const message = buildDiscordMessage(
      "server.crashed",
      {
        server: { name: "@everyone *Survival*", shortId: "ab12cd34" },
        exitCode: 1,
        crashes: 2,
        restartIn: 30,
        at,
      },
      { locale: "de", appUrl: "https://panel.lostevo.de/" },
    );
    expect(message.allowed_mentions).toEqual({ parse: [] });
    const embed = defined(message.embeds[0]);
    expect(embed.title).toBe("Server abgestürzt");
    expect(embed.url).toBe("https://panel.lostevo.de/servers/ab12cd34");
    expect(embed.timestamp).toBe(at);
    expect(embed.fields).toEqual([
      { name: "Server", value: "@​everyone \\*Survival\\*", inline: true },
      { name: "Grund", value: "Exit-Code 1", inline: true },
      { name: "Abstürze in 10 Minuten", value: "2", inline: true },
      { name: "Neustart", value: "automatisch in 30 s", inline: true },
    ]);
  });

  it("OOM ohne Neustart auf Englisch", () => {
    const fields = defined(
      buildDiscordMessage(
        "server.crashed",
        { server: { name: "S", shortId: "x" }, oomKilled: true, exitCode: 137, crashes: 3, restartIn: 0, at },
        { locale: "en", appUrl: "https://p.example" },
      ).embeds[0],
    ).fields;
    expect(fields.map((field) => field.value)).toEqual([
      "S",
      "out of memory (OOM)",
      "3",
      "no automatic restart",
    ]);
  });

  it("Node wieder erreichbar mit Ausfallzeit, Fehlertexte, Test", () => {
    const online = defined(
      buildDiscordMessage(
        "node.online",
        { node: { name: "node1" }, downtime: 5400, at },
        { locale: "de", appUrl: "" },
      ).embeds[0],
    );
    expect(online.url).toBeUndefined();
    expect(online.fields).toContainEqual({ name: "Nicht erreichbar seit", value: "90 min", inline: true });

    const failed = buildDiscordMessage(
      "transfer.failed",
      { server: { name: "S", shortId: "x" }, fromNode: "A", toNode: "B", error: "Prüfsumme", at },
      { locale: "de", appUrl: "https://p.example", panelName: "LostEvo" },
    );
    expect(failed.username).toBe("LostEvo");
    expect(defined(failed.embeds[0]).fields.slice(-2)).toEqual([
      { name: "Von → nach", value: "A → B", inline: true },
      { name: "Fehler", value: "Prüfsumme" },
    ]);
    expect(
      defined(buildDiscordMessage("test", { at }, { locale: "en", appUrl: "" }).embeds[0]).description,
    ).toContain("works");
  });

  it("kürzt lange Texte", () => {
    expect(escapeDiscordText("x".repeat(300), 10)).toHaveLength(10);
  });
});
