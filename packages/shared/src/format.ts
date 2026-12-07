const BYTE_UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"] as const;

/** Formatiert Bytes mit Binärpräfixen, z. B. 1536 → "1,5 KiB" (de) bzw. "1.5 KiB" (en). */
export function formatBytes(bytes: number | bigint, locale = "de", fractionDigits = 1): string {
  let value = typeof bytes === "bigint" ? Number(bytes) : bytes;
  if (!Number.isFinite(value) || value < 0) {
    return "–";
  }
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 ? 0 : fractionDigits;
  const formatted = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
  }).format(value);
  return `${formatted} ${BYTE_UNITS[unit] ?? "B"}`;
}

/** Ressourcenlimits werden in MiB gespeichert; 0 bedeutet unbegrenzt. */
export function formatMebibytes(mebibytes: number, locale = "de", unlimitedLabel = "∞"): string {
  if (mebibytes === 0) {
    return unlimitedLabel;
  }
  return formatBytes(mebibytes * 1024 * 1024, locale);
}

export function formatPercent(value: number, locale = "de", fractionDigits = 1): string {
  if (!Number.isFinite(value)) {
    return "–";
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: fractionDigits }).format(value)} %`;
}

/** Laufzeit in Sekunden als kompakter Text, z. B. 93784 → "1d 2h 3m". */
export function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) {
    return "–";
  }
  const seconds = Math.floor(totalSeconds);
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const rest = seconds % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0 && days === 0) parts.push(`${minutes}m`);
  if (parts.length === 0) parts.push(`${rest}s`);
  return parts.join(" ");
}

/** IPv6-Adressen werden in Adresszeilen in eckige Klammern gesetzt. */
export function formatAddress(ip: string, port: number): string {
  return ip.includes(":") ? `[${ip}]:${port}` : `${ip}:${port}`;
}
