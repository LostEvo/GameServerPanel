import "server-only";
import type { Prisma } from "@gsp/db";
import {
  ACTIVITY_EVENTS,
  activityDetails,
  activityGroupPrefixes,
  activityValues,
  type ActivityEvent,
} from "@/lib/activity-events";
import { db } from "../db";

export const ACTIVITY_PAGE_SIZE = 50;
/** Höchstzahl der Nutzer, nach denen eine Admin-Suche filtert. */
const ACTOR_SEARCH_LIMIT = 100;

/** Welche Einträge eine Ansicht zeigt und ob IP-Adressen anderer Nutzer sichtbar sind. */
export type ActivityScope =
  | {
      view: "server";
      serverId: string;
      viewerId: string;
      /** Admins mit activity.read sehen auch Admin-Aktionen am Server und alle IP-Adressen. */
      admin: boolean;
    }
  | { view: "account"; userId: string }
  | { view: "admin" };

export interface ActivityQuery {
  page: number;
  /** Filtergruppe der Ansicht (siehe ACTIVITY_GROUPS) oder null für alle */
  group: string | null;
  /** Nur Admin: Nutzername, Anzeigename oder E-Mail des Auslösers */
  actor?: string;
  /** Nur Admin: Kurz-ID eines Servers */
  serverShortId?: string;
  /** Nur Admin: genaue IP-Adresse */
  ip?: string;
}

export interface ActivityEntry {
  id: string;
  event: ActivityEvent;
  createdAt: Date;
  ip: string | null;
  actor: { id: string; username: string; displayName: string | null } | null;
  server: { shortId: string; name: string } | null;
  /** Vom Daemon gemeldet (SFTP, Konsole, Up- und Downloads) */
  viaDaemon: boolean;
  /** Über einen API-Key ausgelöst: sein Präfix (gelöschte Keys erscheinen nicht mehr) */
  apiKey: string | null;
  values: Record<string, string | number>;
  details: { key: string; value: string }[];
}

export interface ActivityPage {
  items: ActivityEntry[];
  total: number;
  pageCount: number;
}

const KNOWN_EVENTS = new Set<string>(ACTIVITY_EVENTS);

function prefixFilter(prefixes: readonly string[]): Prisma.ActivityLogWhereInput {
  return { OR: prefixes.map((prefix) => ({ event: { startsWith: prefix } })) };
}

async function scopeWhere(
  scope: ActivityScope,
  query: ActivityQuery,
): Promise<Prisma.ActivityLogWhereInput | null> {
  const conditions: Prisma.ActivityLogWhereInput[] = [];
  if (scope.view === "server") {
    conditions.push({ serverId: scope.serverId });
    if (!scope.admin) {
      conditions.push({ event: { startsWith: "server:" } });
    }
  } else if (scope.view === "account") {
    conditions.push({ actorId: scope.userId }, prefixFilter(["auth:", "account:"]));
  } else {
    const actor = query.actor?.trim();
    if (actor) {
      const users = await db().user.findMany({
        where: {
          OR: [
            { email: { contains: actor } },
            { username: { contains: actor.toLowerCase() } },
            { displayName: { contains: actor } },
          ],
        },
        select: { id: true },
        take: ACTOR_SEARCH_LIMIT,
      });
      if (users.length === 0) {
        return null;
      }
      conditions.push({ actorId: { in: users.map((user) => user.id) } });
    }
    if (query.serverShortId) {
      const server = await db().server.findUnique({
        where: { shortId: query.serverShortId },
        select: { id: true },
      });
      if (!server) {
        return null;
      }
      conditions.push({ serverId: server.id });
    }
    if (query.ip) {
      conditions.push({ ip: query.ip });
    }
  }
  if (query.group) {
    conditions.push(prefixFilter(activityGroupPrefixes(scope.view, query.group)));
  }
  return { AND: conditions };
}

function propertyRecord(value: Prisma.JsonValue): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}

function stringProperty(properties: Record<string, unknown>, key: string): string | null {
  const value = properties[key];
  return typeof value === "string" && value !== "" ? value : null;
}

/** Nutzer- und Node-Namen für Einträge, die nur IDs speichern (z. B. „2FA von … zurückgesetzt“). */
async function resolveNames(rows: { properties: Prisma.JsonValue }[]) {
  const userIds = new Set<string>();
  const nodeIds = new Set<string>();
  for (const row of rows) {
    const properties = propertyRecord(row.properties);
    const userId = stringProperty(properties, "userId");
    const nodeId = stringProperty(properties, "nodeId");
    if (userId) {
      userIds.add(userId);
    }
    if (nodeId) {
      nodeIds.add(nodeId);
    }
  }
  const [users, nodes] = await Promise.all([
    userIds.size > 0
      ? db().user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, username: true } })
      : [],
    nodeIds.size > 0
      ? db().node.findMany({ where: { id: { in: [...nodeIds] } }, select: { id: true, name: true } })
      : [],
  ]);
  return {
    users: new Map(users.map((user) => [user.id, user.username])),
    nodes: new Map(nodes.map((node) => [node.id, node.name])),
  };
}

/** Eine Seite des Aktivitätsprotokolls, neueste zuerst. */
export async function listActivity(scope: ActivityScope, query: ActivityQuery): Promise<ActivityPage> {
  const where = await scopeWhere(scope, query);
  if (!where) {
    return { items: [], total: 0, pageCount: 1 };
  }
  const page = Math.max(1, query.page);
  const [total, rows] = await Promise.all([
    db().activityLog.count({ where }),
    db().activityLog.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * ACTIVITY_PAGE_SIZE,
      take: ACTIVITY_PAGE_SIZE,
      include: {
        actor: { select: { id: true, username: true, displayName: true } },
        server: { select: { shortId: true, name: true } },
        apiKey: { select: { prefix: true } },
      },
    }),
  ]);
  const names = await resolveNames(rows);
  const items = rows.flatMap((row): ActivityEntry[] => {
    // Einträge unbekannter Ereignisse (z. B. aus einer neueren Version) überspringen
    if (!KNOWN_EVENTS.has(row.event)) {
      return [];
    }
    const event = row.event as ActivityEvent;
    const properties = propertyRecord(row.properties);
    const userId = stringProperty(properties, "userId");
    const nodeId = stringProperty(properties, "nodeId");
    const extra: Record<string, string> = {};
    if (userId) {
      extra.user = names.users.get(userId) ?? userId;
    }
    if (nodeId) {
      extra.node = names.nodes.get(nodeId) ?? nodeId;
    }
    const ipVisible =
      scope.view !== "server" || scope.admin || (row.actorId !== null && row.actorId === scope.viewerId);
    return [
      {
        id: row.id.toString(),
        event,
        createdAt: row.createdAt,
        ip: ipVisible ? row.ip : null,
        actor: row.actor,
        server: row.server,
        viaDaemon: row.nodeId !== null,
        apiKey: row.apiKey?.prefix ?? null,
        values: activityValues(event, properties, extra),
        details: activityDetails(properties),
      },
    ];
  });
  return { items, total, pageCount: Math.max(1, Math.ceil(total / ACTIVITY_PAGE_SIZE)) };
}
