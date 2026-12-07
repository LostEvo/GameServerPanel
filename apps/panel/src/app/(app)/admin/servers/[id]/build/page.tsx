import { notFound } from "next/navigation";
import { requireAdminPermission } from "@/server/auth/guards";
import { db } from "@/server/db";
import { getServerDetail } from "@/server/services/servers";
import { BuildForm } from "./build-form";

export default async function AdminServerBuildPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPermission("servers.manage");
  const { id } = await params;
  const server = await getServerDetail(id);
  if (!server) {
    notFound();
  }
  // Eigene und freie Allocations der Node
  const allocations = await db().allocation.findMany({
    where: { nodeId: server.nodeId, OR: [{ serverId: null }, { serverId: server.id }] },
    orderBy: [{ ip: "asc" }, { port: "asc" }],
    select: { id: true, ip: true, ipAlias: true, port: true },
    take: 2000,
  });
  return (
    <BuildForm
      id={server.id}
      allocations={allocations}
      primaryId={server.allocationId}
      assignedIds={server.allocations.map((allocation) => allocation.id)}
      limits={{
        memory: server.memory,
        swap: server.swap,
        disk: server.disk,
        io: server.io,
        cpu: server.cpu,
        threads: server.threads,
        oomKiller: server.oomKiller,
        databaseLimit: server.databaseLimit,
        allocationLimit: server.allocationLimit,
        backupLimit: server.backupLimit,
        crashRestartEnabled: server.crashRestartEnabled,
        crashRestartMax: server.crashRestartMax,
      }}
    />
  );
}
