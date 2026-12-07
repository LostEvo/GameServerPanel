import "server-only";
import { env } from "./env";

/**
 * Prüft beim Start die Umgebungsvariablen, statt erst bei der ersten Anfrage zu scheitern. In Produktion beendet
 * ein Fehler den Prozess, damit Docker bzw. systemd ihn sichtbar neu startet und das Log den Grund zeigt.
 */
export function checkStartup(): void {
  let config: ReturnType<typeof env>;
  try {
    config = env();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    if (process.env.NODE_ENV === "production") {
      process.exit(1);
    }
    return;
  }
  for (const warning of startupWarnings(config)) {
    console.warn(`Warnung: ${warning}`);
  }
}

/** Hinweise auf unsichere, aber lauffähige Einstellungen. */
export function startupWarnings(config: ReturnType<typeof env>): string[] {
  const warnings: string[] = [];
  if (config.NODE_ENV === "production" && !config.APP_URL.startsWith("https://")) {
    warnings.push(
      "APP_URL nutzt kein HTTPS. Cookies werden ohne Secure-Flag gesetzt und Daemons mit TLS sind im Browser nicht erreichbar.",
    );
  }
  if (config.NODE_ENV === "production" && /localhost|127\.0\.0\.1/.test(config.APP_URL)) {
    warnings.push(
      "APP_URL zeigt auf localhost. Links in Mails und die Daemon-Konfiguration funktionieren so nicht.",
    );
  }
  return warnings;
}
