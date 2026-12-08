import "server-only";
import type { ServerAccess } from "./auth/server-access";
import { db } from "./db";

/** Server, wie die API ihn liefert; Limits in MiB bzw. Prozent eines Kerns. */
export async function apiServerData(access: Pick<ServerAccess, "server" | "role" | "permissions">) {
  const server = await db().server.findUnique({
    where: { id: access.server.id },
    include: {
      allocation: { select: { ip: true, ipAlias: true, port: true } },
      egg: { select: { id: true, name: true } },
      node: { select: { id: true, name: true, fqdn: true } },
    },
  });
  if (!server) {
    return null;
  }
  return {
    shortId: server.shortId,
    uuid: server.uuid,
    name: server.name,
    description: server.description,
    status: server.status,
    role: access.role,
    permissions: access.permissions,
    node: server.node.name,
    egg: server.egg.name,
    address: { ip: server.allocation.ipAlias ?? server.allocation.ip, port: server.allocation.port },
    limits: {
      memory: server.memory,
      swap: server.swap,
      disk: server.disk,
      cpu: server.cpu,
      io: server.io,
    },
    createdAt: server.createdAt.toISOString(),
  };
}
