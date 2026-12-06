export interface UserAgentSummary {
  browser: string | null;
  os: string | null;
}

const BROWSERS: [RegExp, string][] = [
  [/Edg(?:e|A|iOS)?\/[\d.]+/, "Edge"],
  [/OPR\/[\d.]+|Opera/, "Opera"],
  [/Vivaldi\/[\d.]+/, "Vivaldi"],
  [/SamsungBrowser\/[\d.]+/, "Samsung Internet"],
  [/Firefox\/[\d.]+|FxiOS\/[\d.]+/, "Firefox"],
  [/Chrome\/[\d.]+|CriOS\/[\d.]+|Chromium\/[\d.]+/, "Chrome"],
  [/Version\/[\d.]+.*Safari\/[\d.]+/, "Safari"],
  [/curl\/[\d.]+/, "curl"],
];

const SYSTEMS: [RegExp, string][] = [
  [/Windows NT/, "Windows"],
  [/iPhone|iPad|iPod/, "iOS"],
  [/Android/, "Android"],
  [/CrOS/, "ChromeOS"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/Linux/, "Linux"],
];

/** Grobe, für die Sessionliste ausreichende Erkennung von Browser und Betriebssystem. */
export function summarizeUserAgent(userAgent: string | null): UserAgentSummary {
  if (!userAgent) {
    return { browser: null, os: null };
  }
  const browser = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1] ?? null;
  const os = SYSTEMS.find(([pattern]) => pattern.test(userAgent))?.[1] ?? null;
  return { browser, os };
}
