import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Trash2Icon, UploadIcon } from "lucide-react";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { hasAdminPermission, requireAdminPermission } from "@/server/auth/guards";
import { getEgg, listNestOptions } from "@/server/services/eggs";
import { deleteEggAction } from "../actions";
import { ImportEggDialog } from "../import-dialog";
import { EggGeneralForm } from "./general-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.eggs.tabs");
  return { title: t("general") };
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

export default async function EggGeneralPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ imported?: string }>;
}) {
  const current = await requireAdminPermission("eggs.read");
  const [{ id }, { imported }] = await Promise.all([params, searchParams]);
  const [egg, nests, t, tc] = await Promise.all([
    getEgg(id),
    listNestOptions(),
    getTranslations("admin.eggs"),
    getTranslations("common"),
  ]);
  if (!egg) {
    notFound();
  }
  const canManage = hasAdminPermission(current, "eggs.manage");
  const inUse = egg._count.servers + egg._count.plans;
  return (
    <div className="grid gap-5">
      {imported ? <Notice tone="positive">{t("import.created")}</Notice> : null}
      <EggGeneralForm
        readOnly={!canManage}
        nests={nests}
        values={{
          id: egg.id,
          nestId: egg.nestId,
          name: egg.name,
          author: egg.author,
          description: egg.description ?? "",
          features: stringList(egg.features),
          fileDenylist: stringList(egg.fileDenylist),
          forceOutgoingIp: egg.forceOutgoingIp,
          updateUrl: egg.updateUrl ?? "",
        }}
      />
      {canManage ? (
        <>
          <Card>
            <CardHeader>
              <div className="space-y-0.5">
                <CardTitle>{t("import.updateTitle")}</CardTitle>
                <CardDescription>{t("import.updateDescription")}</CardDescription>
              </div>
            </CardHeader>
            <CardFooter className="justify-start">
              <ImportEggDialog
                nests={nests}
                target={{ id: egg.id, name: egg.name }}
                trigger={
                  <Button size="sm">
                    <UploadIcon />
                    {t("import.openUpdate")}
                  </Button>
                }
              />
            </CardFooter>
          </Card>
          <Card className="border-negative/30">
            <CardHeader>
              <div className="space-y-0.5">
                <CardTitle>{t("deleteTitle")}</CardTitle>
                <CardDescription>
                  {egg._count.servers > 0
                    ? t("deleteHasServers", { count: egg._count.servers })
                    : egg._count.plans > 0
                      ? t("deleteHasPlans", { count: egg._count.plans })
                      : t("deleteDescription")}
                </CardDescription>
              </div>
            </CardHeader>
            <CardFooter className="justify-start">
              <ConfirmAction
                action={deleteEggAction}
                hidden={{ id: egg.id }}
                title={t("deleteNamed", { name: egg.name })}
                description={t("deleteConfirm")}
                confirmLabel={t("delete")}
                cancelLabel={tc("cancel")}
                destructive
                trigger={
                  <Button variant="danger" size="sm" disabled={inUse > 0}>
                    <Trash2Icon />
                    {t("delete")}
                  </Button>
                }
              />
            </CardFooter>
          </Card>
        </>
      ) : null}
    </div>
  );
}
