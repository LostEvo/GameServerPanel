import { notFound } from "next/navigation";
import { requireAdminPermission } from "@/server/auth/guards";
import { effectiveVariables, eggImages, getServerDetail } from "@/server/services/servers";
import { StartupForm } from "./startup-form";

export default async function AdminServerStartupPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPermission("servers.manage");
  const { id } = await params;
  const server = await getServerDetail(id);
  if (!server) {
    notFound();
  }
  return (
    <StartupForm
      id={server.id}
      startup={server.startup}
      image={server.image}
      images={eggImages(server.egg.dockerImages)}
      variables={effectiveVariables(server).map((variable) => ({
        envName: variable.envName,
        name: variable.name,
        description: variable.description,
        rules: variable.rules,
        value: variable.value,
        editable: true,
      }))}
    />
  );
}
