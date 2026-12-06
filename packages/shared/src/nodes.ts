import { z } from "zod";

/** Ohne Lebenszeichen seit dieser Zeit gilt eine Node als offline (Worker fragt jede Minute). */
export const NODE_OFFLINE_AFTER_MS = 3 * 60 * 1000;

export type NodeState = "online" | "offline" | "never";

export function nodeState(lastSeenAt: Date | null, now: number): NodeState {
  if (!lastSeenAt) {
    return "never";
  }
  return now - lastSeenAt.getTime() <= NODE_OFFLINE_AFTER_MS ? "online" : "offline";
}

/** Hostname (RFC 1123) oder IP-Adresse, unter der der Daemon erreichbar ist. */
export const fqdnSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(191)
  .refine(
    (value) =>
      z.ipv4().safeParse(value).success ||
      z.ipv6().safeParse(value).success ||
      /^(?=.{1,191}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(
        value,
      ),
    { error: "validation.fqdn" },
  );

export const ipAddressSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine((value) => z.ipv4().safeParse(value).success || z.ipv6().safeParse(value).success, {
    error: "validation.ip",
  });

/** Kleinster vergebbarer Port; darunter liegen privilegierte Systemports. */
export const ALLOCATION_PORT_MIN = 1024;
export const ALLOCATION_PORT_MAX = 65_535;
/** Obergrenze pro Anfrage, damit niemand versehentlich zehntausende Einträge anlegt. */
export const ALLOCATION_MAX_PORTS_PER_REQUEST = 1000;

export type PortListResult =
  { ok: true; ports: number[] } | { ok: false; error: "format" | "range" | "too_many"; detail?: string };

/**
 * Liest eine Portliste wie "25565, 27015-27020 30000" (Komma, Leerzeichen oder Zeilenumbruch getrennt).
 * Ergebnis: sortierte, eindeutige Ports.
 */
export function parsePortList(input: string): PortListResult {
  const parts = input
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    return { ok: false, error: "format" };
  }
  const ports = new Set<number>();
  for (const part of parts) {
    const match = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(part);
    if (!match) {
      return { ok: false, error: "format", detail: part };
    }
    const start = Number(match[1]);
    const end = match[2] === undefined ? start : Number(match[2]);
    if (start > end || start < ALLOCATION_PORT_MIN || end > ALLOCATION_PORT_MAX) {
      return { ok: false, error: "range", detail: part };
    }
    if (end - start + 1 + ports.size > ALLOCATION_MAX_PORTS_PER_REQUEST) {
      return { ok: false, error: "too_many" };
    }
    for (let port = start; port <= end; port += 1) {
      ports.add(port);
    }
  }
  if (ports.size > ALLOCATION_MAX_PORTS_PER_REQUEST) {
    return { ok: false, error: "too_many" };
  }
  return { ok: true, ports: [...ports].sort((a, b) => a - b) };
}

/** Verfügbare Kapazität einer Node inklusive Überbuchung (Prozent), in MiB. */
export function nodeCapacity(totalMiB: number, overallocatePercent: number): number {
  return Math.floor(totalMiB * (1 + overallocatePercent / 100));
}
