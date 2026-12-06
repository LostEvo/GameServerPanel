import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { LockIcon, LockOpenIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireAdminPermission } from "@/server/auth/guards";
import { db } from "@/server/db";
import { deleteServerAction, reinstallServerAction, setSuspendedAction } from "../../actions";
import { DeleteFields } from "./delete-fields";

function ManageCard({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <div className="space-y-0.5">
          <CardTitle>{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </div>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

export default async function AdminServerManagePage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPermission("servers.manage");
  const { id } = await params;
  const [t, tc, server] = await Promise.all([
    getTranslations("admin.servers.manage"),
    getTranslations("common"),
    db().server.findUnique({ where: { id }, select: { id: true, name: true, status: true } }),
  ]);
  if (!server) {
    notFound();
  }
  const suspended = server.status === "suspended";
  return (
    <div className="grid gap-5">
      <ManageCard title={t("reinstall")} description={t("reinstallDescription")}>
        <ConfirmAction
          action={reinstallServerAction}
          hidden={{ id: server.id }}
          trigger={
            <Button disabled={server.status === "installing"}>
              <RefreshCwIcon />
              {t("reinstall")}
            </Button>
          }
          title={t("reinstallConfirm")}
          description={t("reinstallDescription")}
          confirmLabel={t("reinstall")}
          cancelLabel={tc("cancel")}
        />
      </ManageCard>
      <ManageCard
        title={suspended ? t("unsuspend") : t("suspend")}
        description={suspended ? t("unsuspendDescription") : t("suspendDescription")}
      >
        {suspended ? (
          <ConfirmAction
            action={setSuspendedAction}
            hidden={{ id: server.id, suspended: "false" }}
            trigger={
              <Button>
                <LockOpenIcon />
                {t("unsuspend")}
              </Button>
            }
            title={t("unsuspend")}
            description={t("unsuspendDescription")}
            confirmLabel={t("unsuspend")}
            cancelLabel={tc("cancel")}
          />
        ) : (
          <ConfirmAction
            action={setSuspendedAction}
            hidden={{ id: server.id, suspended: "true" }}
            trigger={
              <Button variant="danger" disabled={server.status === "installing"}>
                <LockIcon />
                {t("suspend")}
              </Button>
            }
            title={t("suspendConfirm")}
            description={t("suspendDescription")}
            confirmLabel={t("suspend")}
            cancelLabel={tc("cancel")}
            destructive
          />
        )}
      </ManageCard>
      <ManageCard title={t("delete")} description={t("deleteDescription")}>
        <ConfirmAction
          action={deleteServerAction}
          hidden={{ id: server.id }}
          trigger={
            <Button variant="danger">
              <Trash2Icon />
              {t("delete")}
            </Button>
          }
          title={t("deleteConfirm")}
          description={t("deleteConfirmDescription", { name: server.name })}
          confirmLabel={t("delete")}
          cancelLabel={tc("cancel")}
          destructive
        >
          <DeleteFields />
        </ConfirmAction>
      </ManageCard>
    </div>
  );
}
