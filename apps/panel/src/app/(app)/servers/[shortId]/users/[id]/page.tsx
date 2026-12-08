import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { LogOutIcon, Trash2Icon } from "lucide-react";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { getSubuser } from "@/server/services/subusers";
import { removeSubuserAction } from "../actions";
import { SubuserForm } from "../subuser-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("servers.users");
  return { title: t("editTitle") };
}

export default async function SubuserPage({ params }: { params: Promise<{ shortId: string; id: string }> }) {
  const { shortId, id } = await params;
  const access = await requireServerAccess(shortId);
  const subuser =
    canServer(access, "user.read") || access.role === "subuser"
      ? await getSubuser(access.server.id, id)
      : null;
  if (!subuser) {
    notFound();
  }
  const self = subuser.userId === access.current.user.id;
  const canUpdate = canServer(access, "user.update") && !self;
  const canRemove = canServer(access, "user.delete") || self;
  if (!canUpdate && !canRemove && !canServer(access, "user.read")) {
    notFound();
  }
  const [t, tc] = await Promise.all([getTranslations("servers.users"), getTranslations("common")]);
  return (
    <div className="grid gap-5">
      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{subuser.username}</CardTitle>
            <CardDescription>{subuser.email}</CardDescription>
          </div>
        </CardHeader>
        {canRemove ? (
          <CardContent>
            <ConfirmAction
              action={removeSubuserAction}
              hidden={{ shortId: access.server.shortId, id: subuser.id }}
              title={self ? t("leaveTitle") : t("removeTitle")}
              description={self ? t("leaveDescription") : t("removeDescription", { name: subuser.username })}
              confirmLabel={self ? t("leave") : t("remove")}
              cancelLabel={tc("cancel")}
              destructive
              trigger={
                <Button variant="danger" size="sm">
                  {self ? <LogOutIcon /> : <Trash2Icon />}
                  {self ? t("leave") : t("remove")}
                </Button>
              }
            />
          </CardContent>
        ) : null}
      </Card>
      {canUpdate ? (
        <SubuserForm
          shortId={access.server.shortId}
          subuser={{ id: subuser.id, permissions: subuser.permissions }}
          grantable={access.permissions}
        />
      ) : (
        <PermissionSummary permissions={subuser.permissions} />
      )}
    </div>
  );
}

async function PermissionSummary({ permissions }: { permissions: string[] }) {
  const t = await getTranslations("servers.users");
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("permissions")}</CardTitle>
      </CardHeader>
      <CardContent>
        {permissions.length === 0 ? (
          <p className="text-sm text-fg-muted">{t("noPermissions")}</p>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {permissions.map((permission) => (
              <li
                key={permission}
                className="data rounded-sm border border-line bg-sunken px-1.5 py-0.5 text-xs text-fg-muted"
              >
                {permission}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
