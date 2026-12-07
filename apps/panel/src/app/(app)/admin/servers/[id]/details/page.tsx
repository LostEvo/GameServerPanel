import { notFound } from "next/navigation";
import { requireAdminPermission } from "@/server/auth/guards";
import { getServerDetail } from "@/server/services/servers";
import { DetailsForm } from "./details-form";

export default async function AdminServerDetailsPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPermission("servers.manage");
  const { id } = await params;
  const server = await getServerDetail(id);
  if (!server) {
    notFound();
  }
  return (
    <DetailsForm
      values={{
        id: server.id,
        name: server.name,
        description: server.description ?? "",
        externalId: server.externalId ?? "",
        owner: server.owner.username,
      }}
    />
  );
}
