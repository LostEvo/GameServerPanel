import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Trash2Icon } from "lucide-react";
import { ConfirmAction } from "@/components/form/confirm-action";
import { NotificationTargetForm } from "@/components/notifications/notification-target-form";
import { TestNotificationButton } from "@/components/notifications/test-button";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { getNotificationTarget } from "@/server/services/notifications";
import {
  deleteServerNotificationAction,
  saveServerNotificationAction,
  testServerNotificationAction,
} from "../actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("servers.notifications");
  return { title: t("title") };
}

export default async function ServerNotificationPage({
  params,
  searchParams,
}: {
  params: Promise<{ shortId: string; id: string }>;
  searchParams: Promise<{ created?: string }>;
}) {
  const [{ shortId, id }, query] = await Promise.all([params, searchParams]);
  const access = await requireServerAccess(shortId);
  const target = canServer(access, "notification.update")
    ? await getNotificationTarget({ kind: "server", serverId: access.server.id }, id)
    : null;
  if (!target) {
    notFound();
  }
  const [tn, tc] = await Promise.all([getTranslations("notifications"), getTranslations("common")]);
  const hidden = { shortId: access.server.shortId, id: target.id };
  return (
    <div className="grid gap-5">
      {query.created ? <Notice tone="positive">{tn("created")}</Notice> : null}
      {target.lastError ? (
        <Notice tone={target.enabled ? "negative" : "warning"}>
          {target.enabled
            ? tn("lastError", { error: target.lastError })
            : tn("disabledAfterError", { error: target.lastError })}
        </Notice>
      ) : null}
      <Card>
        <CardHeader>
          <div className="min-w-0 space-y-0.5">
            <CardTitle>{target.name}</CardTitle>
            <CardDescription className="data truncate">{target.webhook}</CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <TestNotificationButton
              action={testServerNotificationAction}
              hidden={hidden}
              label={tn("test")}
            />
            {canServer(access, "notification.delete") ? (
              <ConfirmAction
                action={deleteServerNotificationAction}
                hidden={hidden}
                destructive
                title={tn("deleteTitle")}
                description={tn("deleteDescription", { name: target.name })}
                confirmLabel={tc("delete")}
                cancelLabel={tc("cancel")}
                trigger={
                  <Button variant="secondary">
                    <Trash2Icon />
                    {tc("delete")}
                  </Button>
                }
              />
            ) : null}
          </div>
        </CardHeader>
      </Card>
      <NotificationTargetForm
        action={saveServerNotificationAction}
        scope="server"
        hidden={{ shortId: access.server.shortId }}
        values={{
          id: target.id,
          name: target.name,
          webhook: target.webhook,
          events: target.events,
          locale: target.locale,
          enabled: target.enabled,
        }}
      />
    </div>
  );
}
