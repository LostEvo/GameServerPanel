import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Trash2Icon } from "lucide-react";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { requireAdminPermission } from "@/server/auth/guards";
import { listLocations } from "@/server/services/locations";
import { getNode } from "@/server/services/nodes";
import { deleteNodeAction } from "../../actions";
import { NodeForm } from "../../node-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.nodes.tabs");
  return { title: t("settings") };
}

export default async function NodeSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPermission("nodes.manage");
  const { id } = await params;
  const [node, locations, t, tc] = await Promise.all([
    getNode(id),
    listLocations(),
    getTranslations("admin.nodes"),
    getTranslations("common"),
  ]);
  if (!node) {
    notFound();
  }
  const hasServers = node._count.servers > 0;
  return (
    <div className="grid gap-5">
      <NodeForm
        values={{
          id: node.id,
          name: node.name,
          description: node.description ?? "",
          locationId: node.locationId,
          public: node.public,
          fqdn: node.fqdn,
          scheme: node.scheme === "http" ? "http" : "https",
          behindProxy: node.behindProxy,
          daemonPort: node.daemonPort,
          sftpPort: node.sftpPort,
          memory: node.memory,
          memoryOverallocate: node.memoryOverallocate,
          disk: node.disk,
          diskOverallocate: node.diskOverallocate,
          uploadSizeMb: node.uploadSizeMb,
          maintenance: node.maintenance,
        }}
        locations={locations.map((location) => ({ id: location.id, short: location.short }))}
      />
      <Card className="border-negative/30">
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("deleteTitle")}</CardTitle>
            <CardDescription>
              {hasServers ? t("deleteHasServers", { count: node._count.servers }) : t("deleteDescription")}
            </CardDescription>
          </div>
        </CardHeader>
        <CardFooter className="justify-start">
          <ConfirmAction
            action={deleteNodeAction}
            hidden={{ id: node.id }}
            title={t("deleteNamed", { name: node.name })}
            description={t("deleteConfirm")}
            confirmLabel={t("delete")}
            cancelLabel={tc("cancel")}
            destructive
            trigger={
              <Button variant="danger" size="sm" disabled={hasServers}>
                <Trash2Icon />
                {t("delete")}
              </Button>
            }
          />
        </CardFooter>
      </Card>
    </div>
  );
}
