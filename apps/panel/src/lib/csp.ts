/**
 * Content-Security-Policy des Panels. Skripte laufen nur mit dem Nonce der jeweiligen Antwort ('strict-dynamic'
 * erlaubt die von Next nachgeladenen Chunks). Styles brauchen 'unsafe-inline', weil Radix, CodeMirror und xterm
 * Inline-Styles setzen; ohne ausführbare Skripte ist das kein Einfallstor.
 *
 * connect-src erlaubt https:/wss:, weil Browser Uploads und die Konsole direkt mit den Daemons der Nodes
 * verbinden, deren Adressen sich zur Laufzeit ändern. Ein Panel über HTTPS kann ohnehin keine
 * unverschlüsselten Daemons erreichen (Mixed Content); nur ein Panel über HTTP erlaubt auch http:/ws:.
 */
export interface CspOptions {
  nonce: string;
  /** next dev braucht eval für Fast Refresh */
  development: boolean;
  /** Panel läuft über HTTPS (APP_URL) */
  https: boolean;
}

export function buildContentSecurityPolicy({ nonce, development, https }: CspOptions): string {
  const directives: [string, ...string[]][] = [
    ["default-src", "'self'"],
    [
      "script-src",
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      ...(development ? ["'unsafe-eval'"] : []),
    ],
    ["style-src", "'self'", "'unsafe-inline'"],
    // Logo-Adresse aus den Einstellungen und Discord-Avatare
    ["img-src", "'self'", "data:", "blob:", "https:"],
    ["font-src", "'self'", "data:"],
    ["connect-src", "'self'", "https:", "wss:", ...(https ? [] : ["http:", "ws:"])],
    ["worker-src", "'self'", "blob:"],
    ["object-src", "'none'"],
    ["base-uri", "'self'"],
    // Discord-Login: das Formular leitet zu discord.com weiter
    ["form-action", "'self'", "https://discord.com"],
    ["frame-ancestors", "'none'"],
    ["manifest-src", "'self'"],
  ];
  if (https) {
    directives.push(["upgrade-insecure-requests"]);
  }
  return directives.map((parts) => parts.join(" ")).join("; ");
}

/** Zufälliger Nonce pro Antwort (128 Bit, Base64). */
export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

/** HSTS nur über HTTPS; ohne includeSubDomains, damit andere Dienste der Domain nicht betroffen sind. */
export const HSTS_VALUE = "max-age=31536000";
