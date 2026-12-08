import { z } from "zod";

/**
 * Panel-Einstellungen. Jeder Abschnitt ist eine Zeile in der Tabelle `Setting` (key = Abschnitt, value = JSON).
 * Fehlende oder veraltete Werte werden beim Lesen mit den Standardwerten aufgefüllt.
 */
export const SUPPORTED_LOCALES = ["de", "en"] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "de";

export const localeSchema = z.enum(SUPPORTED_LOCALES);

export const generalSettingsSchema = z.object({
  panelName: z.string().trim().min(1).max(64).default("GameServerPanel"),
  logoUrl: z.url().max(512).nullable().default(null),
  defaultLocale: localeSchema.default(DEFAULT_LOCALE),
});

export const REGISTRATION_MODES = ["closed", "invite", "open"] as const;
export type RegistrationMode = (typeof REGISTRATION_MODES)[number];

export const authSettingsSchema = z.object({
  registrationMode: z.enum(REGISTRATION_MODES).default("closed"),
  requireEmailVerification: z.boolean().default(false),
  enforceAdminTwoFactor: z.boolean().default(false),
  discordLoginEnabled: z.boolean().default(true),
});

export const SMTP_SECURITY = ["starttls", "tls", "none"] as const;

export const mailSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  host: z.string().trim().max(191).default(""),
  port: z.number().int().min(1).max(65_535).default(587),
  security: z.enum(SMTP_SECURITY).default("starttls"),
  username: z.string().max(191).default(""),
  /** verschlüsselt (APP_KEY) */
  password: z.string().max(4096).default(""),
  fromAddress: z.string().max(191).default(""),
  fromName: z.string().max(64).default(""),
});

export const serverDefaultsSettingsSchema = z.object({
  logRetentionDays: z.number().int().min(1).max(365).default(14),
  crashRestartEnabled: z.boolean().default(true),
  crashRestartMax: z.number().int().min(0).max(20).default(3),
  activityRetentionDays: z.number().int().min(7).max(3650).default(90),
});

export const billingSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  currency: z.string().length(3).default("EUR"),
});

export const updateSettingsSchema = z.object({
  /** Nodes holen sich nach einem Panel-Update automatisch die passende Daemon-Version */
  autoUpdateDaemons: z.boolean().default(true),
});

export const SETTINGS_SCHEMAS = {
  general: generalSettingsSchema,
  auth: authSettingsSchema,
  mail: mailSettingsSchema,
  serverDefaults: serverDefaultsSettingsSchema,
  billing: billingSettingsSchema,
  updates: updateSettingsSchema,
} as const;

export type SettingsKey = keyof typeof SETTINGS_SCHEMAS;
export type SettingsValue<K extends SettingsKey> = z.output<(typeof SETTINGS_SCHEMAS)[K]>;
export type AllSettings = { [K in SettingsKey]: SettingsValue<K> };

export const SETTINGS_KEYS = Object.keys(SETTINGS_SCHEMAS) as SettingsKey[];

/** Liest einen gespeicherten Wert; ungültige oder fehlende Felder fallen auf den Standard zurück. */
export function parseSettings<K extends SettingsKey>(key: K, stored: unknown): SettingsValue<K> {
  const schema = SETTINGS_SCHEMAS[key];
  const base = typeof stored === "object" && stored !== null ? stored : {};
  const result = schema.safeParse(base);
  if (result.success) {
    return result.data as SettingsValue<K>;
  }
  // Einzelne ungültige Felder verwerfen, gültige behalten.
  const cleaned: Record<string, unknown> = {};
  const invalid = new Set(result.error.issues.map((issue) => String(issue.path[0])));
  for (const [field, value] of Object.entries(base)) {
    if (!invalid.has(field)) {
      cleaned[field] = value;
    }
  }
  return schema.parse(cleaned) as SettingsValue<K>;
}

export function defaultSettings<K extends SettingsKey>(key: K): SettingsValue<K> {
  return SETTINGS_SCHEMAS[key].parse({}) as SettingsValue<K>;
}
