import { z } from "zod";
import { SUPPORTED_LOCALES, type Locale } from "./settings";

/**
 * Ereignisse, die als Discord-Nachricht verschickt werden können. Server-Ereignisse gehen an Ziele des
 * Servers und an globale Ziele, Node-Ereignisse nur an globale Ziele.
 */
export const SERVER_NOTIFICATION_EVENTS = [
  "server.crashed",
  "server.install_failed",
  "backup.completed",
  "backup.failed",
  "backup.restore_failed",
  "transfer.completed",
  "transfer.failed",
] as const;
export const NODE_NOTIFICATION_EVENTS = ["node.offline", "node.online"] as const;
export const NOTIFICATION_EVENTS = [...SERVER_NOTIFICATION_EVENTS, ...NODE_NOTIFICATION_EVENTS] as const;

export type ServerNotificationEvent = (typeof SERVER_NOTIFICATION_EVENTS)[number];
export type NodeNotificationEvent = (typeof NODE_NOTIFICATION_EVENTS)[number];
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

/** Vorauswahl für neue Ziele: alles, was Handeln erfordert. */
export const DEFAULT_NOTIFICATION_EVENTS: readonly NotificationEvent[] = [
  "server.crashed",
  "server.install_failed",
  "backup.failed",
  "backup.restore_failed",
  "transfer.failed",
  "node.offline",
  "node.online",
];

const notificationEventSet: ReadonlySet<string> = new Set(NOTIFICATION_EVENTS);

export function isNotificationEvent(value: string): value is NotificationEvent {
  return notificationEventSet.has(value);
}

export function isServerNotificationEvent(value: string): value is ServerNotificationEvent {
  return (SERVER_NOTIFICATION_EVENTS as readonly string[]).includes(value);
}

/** Liest die gespeicherte Ereignisliste eines Ziels; Unbekanntes wird ignoriert. */
export function parseNotificationEvents(value: unknown): NotificationEvent[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return NOTIFICATION_EVENTS.filter((event) => value.includes(event));
}

/** Offizielle Webhook-Adressen von Discord, optional mit Thread. Andere Hosts sind nicht erlaubt. */
const DISCORD_WEBHOOK_PATTERN =
  /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api(?:\/v\d{1,2})?\/webhooks\/(\d{17,20})\/([A-Za-z0-9_-]{20,100})(?:\?thread_id=(\d{17,20}))?$/;

export interface DiscordWebhook {
  id: string;
  token: string;
  threadId: string | null;
}

export function parseDiscordWebhookUrl(value: string): DiscordWebhook | null {
  const match = DISCORD_WEBHOOK_PATTERN.exec(value.trim());
  const [, id, token, threadId] = match ?? [];
  if (!id || !token) {
    return null;
  }
  return { id, token, threadId: threadId ?? null };
}

/** Kanonische Adresse zum Versenden: immer discord.com, `wait=true` liefert Fehler sofort zurück. */
export function discordWebhookEndpoint(webhook: DiscordWebhook): string {
  const query = new URLSearchParams({ wait: "true" });
  if (webhook.threadId) {
    query.set("thread_id", webhook.threadId);
  }
  return `https://discord.com/api/webhooks/${webhook.id}/${webhook.token}?${query.toString()}`;
}

/** Anzeige ohne Token, z. B. „discord.com/…/webhooks/1234567890…“ */
export function maskDiscordWebhook(webhook: DiscordWebhook): string {
  return `discord.com/api/webhooks/${webhook.id}/••••••${webhook.threadId ? ` (Thread ${webhook.threadId})` : ""}`;
}

export const NOTIFICATION_NAME_MAX = 64;
/** Höchstzahl an Zielen pro Server und an globalen Zielen */
export const NOTIFICATION_TARGETS_PER_SERVER = 5;
export const NOTIFICATION_TARGETS_GLOBAL = 25;

export const discordWebhookUrlSchema = z
  .string()
  .trim()
  .max(300)
  .refine((value) => parseDiscordWebhookUrl(value) !== null, { error: "validation.discordWebhook" });

/** Formular für ein Ziel. Beim Bearbeiten bleibt eine leere Adresse die bisherige. */
export function notificationTargetInputSchema(options: { scope: "global" | "server"; requireUrl: boolean }) {
  const events = options.scope === "global" ? NOTIFICATION_EVENTS : SERVER_NOTIFICATION_EVENTS;
  return z.object({
    name: z.string().trim().min(1).max(NOTIFICATION_NAME_MAX),
    webhookUrl: options.requireUrl
      ? discordWebhookUrlSchema
      : z.union([z.literal(""), discordWebhookUrlSchema]),
    events: z
      .array(z.enum(events as readonly [string, ...string[]]))
      .min(1, { error: "validation.eventsRequired" })
      .transform((list) => NOTIFICATION_EVENTS.filter((event) => list.includes(event))),
    locale: z.enum(SUPPORTED_LOCALES),
    enabled: z.boolean(),
  });
}
export type NotificationTargetInput = z.infer<ReturnType<typeof notificationTargetInputSchema>>;

/** Daten einer Benachrichtigung, beim Auslösen festgehalten (Namen können sich später ändern). */
export const notificationDataSchema = z.object({
  server: z.object({ name: z.string().max(200), shortId: z.string().max(16) }).optional(),
  node: z.object({ name: z.string().max(200) }).optional(),
  exitCode: z.number().int().optional(),
  oomKilled: z.boolean().optional(),
  crashes: z.number().int().min(0).optional(),
  /** Sekunden bis zum automatischen Neustart; 0 = kein Neustart */
  restartIn: z.number().int().min(0).optional(),
  reinstall: z.boolean().optional(),
  backup: z.string().max(200).optional(),
  fromNode: z.string().max(200).optional(),
  toNode: z.string().max(200).optional(),
  error: z.string().max(1000).optional(),
  /** Sekunden, die eine Node nicht erreichbar war */
  downtime: z.number().int().min(0).optional(),
  at: z.iso.datetime({ offset: true }),
});
export type NotificationData = z.infer<typeof notificationDataSchema>;

const COLORS = {
  danger: 0xef4444,
  warning: 0xf59e0b,
  success: 0x22c55e,
  accent: 0x6d28d9,
} as const;

const EVENT_COLORS: Record<NotificationEvent | "test", number> = {
  "server.crashed": COLORS.danger,
  "server.install_failed": COLORS.danger,
  "backup.completed": COLORS.success,
  "backup.failed": COLORS.danger,
  "backup.restore_failed": COLORS.danger,
  "transfer.completed": COLORS.success,
  "transfer.failed": COLORS.danger,
  "node.offline": COLORS.warning,
  "node.online": COLORS.success,
  test: COLORS.accent,
};

interface Texts {
  titles: Record<NotificationEvent | "test", string>;
  testDescription: string;
  server: string;
  node: string;
  reason: string;
  exitCode: (code: number) => string;
  oom: string;
  crashes: string;
  restart: string;
  restartIn: (seconds: number) => string;
  noRestart: string;
  installKind: string;
  install: string;
  reinstall: string;
  backup: string;
  route: string;
  error: string;
  downtime: string;
}

function formatDuration(seconds: number, locale: Locale): string {
  const minutes = Math.round(seconds / 60);
  if (seconds < 60) {
    return locale === "de" ? `${seconds} s` : `${seconds}s`;
  }
  if (minutes < 120) {
    return `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

const TEXTS: Record<Locale, Texts> = {
  de: {
    titles: {
      "server.crashed": "Server abgestürzt",
      "server.install_failed": "Installation fehlgeschlagen",
      "backup.completed": "Backup erstellt",
      "backup.failed": "Backup fehlgeschlagen",
      "backup.restore_failed": "Wiederherstellung fehlgeschlagen",
      "transfer.completed": "Transfer abgeschlossen",
      "transfer.failed": "Transfer fehlgeschlagen",
      "node.offline": "Node nicht erreichbar",
      "node.online": "Node wieder erreichbar",
      test: "Testnachricht",
    },
    testDescription: "Dieser Webhook ist im GameServerPanel eingerichtet und funktioniert.",
    server: "Server",
    node: "Node",
    reason: "Grund",
    exitCode: (code) => `Exit-Code ${code}`,
    oom: "Arbeitsspeicher voll (OOM)",
    crashes: "Abstürze in 10 Minuten",
    restart: "Neustart",
    restartIn: (seconds) => `automatisch in ${formatDuration(seconds, "de")}`,
    noRestart: "kein automatischer Neustart",
    installKind: "Art",
    install: "Installation",
    reinstall: "Neuinstallation",
    backup: "Backup",
    route: "Von → nach",
    error: "Fehler",
    downtime: "Nicht erreichbar seit",
  },
  en: {
    titles: {
      "server.crashed": "Server crashed",
      "server.install_failed": "Installation failed",
      "backup.completed": "Backup created",
      "backup.failed": "Backup failed",
      "backup.restore_failed": "Restore failed",
      "transfer.completed": "Transfer completed",
      "transfer.failed": "Transfer failed",
      "node.offline": "Node unreachable",
      "node.online": "Node reachable again",
      test: "Test message",
    },
    testDescription: "This webhook is set up in GameServerPanel and works.",
    server: "Server",
    node: "Node",
    reason: "Reason",
    exitCode: (code) => `exit code ${code}`,
    oom: "out of memory (OOM)",
    crashes: "Crashes in 10 minutes",
    restart: "Restart",
    restartIn: (seconds) => `automatically in ${formatDuration(seconds, "en")}`,
    noRestart: "no automatic restart",
    installKind: "Type",
    install: "installation",
    reinstall: "reinstallation",
    backup: "Backup",
    route: "From → to",
    error: "Error",
    downtime: "Unreachable for",
  },
};

export interface DiscordEmbedField {
  name: string;
  value: string;
  inline?: boolean;
}

export interface DiscordWebhookPayload {
  username: string;
  allowed_mentions: { parse: never[] };
  embeds: {
    title: string;
    description?: string;
    url?: string;
    color: number;
    fields: DiscordEmbedField[];
    timestamp: string;
    footer: { text: string };
  }[];
}

/** Entschärft Markdown und Erwähnungen in Namen, die Nutzer frei wählen. */
export function escapeDiscordText(value: string, max = 256): string {
  const escaped = value.replace(/([\\`*_~|>#[\]()-])/g, "\\$1").replace(/@/g, "@\u200b");
  return escaped.length > max ? `${escaped.slice(0, max - 1)}…` : escaped;
}

export interface DiscordMessageOptions {
  locale: Locale;
  /** Basis-Adresse des Panels für den Link auf den Server, z. B. https://panel.lostevo.de */
  appUrl: string;
  /** Name des Panels in Absender und Fußzeile */
  panelName?: string;
}

/** Baut die Discord-Nachricht (ein Embed) für ein Ereignis. */
export function buildDiscordMessage(
  event: NotificationEvent | "test",
  data: NotificationData,
  options: DiscordMessageOptions,
): DiscordWebhookPayload {
  const texts = TEXTS[options.locale];
  const fields: DiscordEmbedField[] = [];
  if (data.server) {
    fields.push({ name: texts.server, value: escapeDiscordText(data.server.name, 200), inline: true });
  }
  if (data.node) {
    fields.push({ name: texts.node, value: escapeDiscordText(data.node.name, 200), inline: true });
  }
  let description: string | undefined;
  switch (event) {
    case "server.crashed": {
      const reason = data.oomKilled ? texts.oom : texts.exitCode(data.exitCode ?? 0);
      fields.push({ name: texts.reason, value: reason, inline: true });
      if (data.crashes !== undefined) {
        fields.push({ name: texts.crashes, value: String(data.crashes), inline: true });
      }
      fields.push({
        name: texts.restart,
        value: data.restartIn ? texts.restartIn(data.restartIn) : texts.noRestart,
        inline: true,
      });
      break;
    }
    case "server.install_failed":
      fields.push({
        name: texts.installKind,
        value: data.reinstall ? texts.reinstall : texts.install,
        inline: true,
      });
      break;
    case "backup.completed":
    case "backup.failed":
    case "backup.restore_failed":
      if (data.backup) {
        fields.push({ name: texts.backup, value: escapeDiscordText(data.backup, 200), inline: true });
      }
      break;
    case "transfer.completed":
    case "transfer.failed":
      if (data.fromNode && data.toNode) {
        fields.push({
          name: texts.route,
          value: `${escapeDiscordText(data.fromNode, 100)} → ${escapeDiscordText(data.toNode, 100)}`,
          inline: true,
        });
      }
      break;
    case "node.online":
      if (data.downtime !== undefined) {
        fields.push({
          name: texts.downtime,
          value: formatDuration(data.downtime, options.locale),
          inline: true,
        });
      }
      break;
    case "node.offline":
      break;
    case "test":
      description = texts.testDescription;
      break;
  }
  if (data.error) {
    fields.push({ name: texts.error, value: escapeDiscordText(data.error, 1000) });
  }
  const base = options.appUrl.replace(/\/+$/, "");
  const panelName = options.panelName?.trim() || "GameServerPanel";
  return {
    username: panelName.slice(0, 80),
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: texts.titles[event],
        ...(description ? { description } : {}),
        ...(data.server && /^https?:\/\//.test(base)
          ? { url: `${base}/servers/${data.server.shortId}` }
          : {}),
        color: EVENT_COLORS[event],
        fields,
        timestamp: data.at,
        footer: { text: panelName.slice(0, 200) },
      },
    ],
  };
}
