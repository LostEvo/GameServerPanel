import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { MailPlusIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireAdminPermission } from "@/server/auth/guards";
import { isMailEnabled } from "@/server/mail/mailer";
import { listInvites } from "@/server/services/invites";
import { getAllSettings } from "@/server/settings";
import { CreateInviteForm } from "./create-invite-form";
import { RevokeInviteButton } from "./revoke-invite-button";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.invites");
  return { title: t("title") };
}

export default async function AdminInvitesPage() {
  await requireAdminPermission("users.manage");
  const [t, format, settings, invites] = await Promise.all([
    getTranslations("admin.invites"),
    getFormatter(),
    getAllSettings(),
    listInvites(),
  ]);
  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      {settings.auth.registrationMode !== "invite" ? (
        <Notice tone="info" title={t(`modeNotice.${settings.auth.registrationMode}`)} className="mb-5" />
      ) : null}
      <div className="grid gap-5">
        <CreateInviteForm mailEnabled={isMailEnabled(settings.mail)} />
        <Card>
          <CardHeader>
            <CardTitle>{t("listTitle")}</CardTitle>
          </CardHeader>
          {invites.length === 0 ? (
            <EmptyState icon={MailPlusIcon} title={t("empty")} />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("email")}</TableHead>
                  <TableHead>{t("status")}</TableHead>
                  <TableHead>{t("createdBy")}</TableHead>
                  <TableHead>{t("expires")}</TableHead>
                  <TableHead className="w-0">
                    <span className="sr-only">{t("revoke")}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invites.map((invite) => {
                  const state = invite.state;
                  return (
                    <TableRow key={invite.id}>
                      <TableCell className="text-fg">
                        {invite.email ?? <span className="text-fg-faint">{t("anyEmail")}</span>}
                      </TableCell>
                      <TableCell>
                        <Badge tone={state === "open" ? "positive" : state === "used" ? "info" : "neutral"}>
                          {t(`states.${state}`)}
                        </Badge>
                        {invite.usedBy ? (
                          <span className="ml-2 text-xs text-fg-faint">{invite.usedBy.username}</span>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-fg-muted">{invite.createdBy?.username ?? "–"}</TableCell>
                      <TableCell className="text-fg-muted">
                        {format.dateTime(invite.expiresAt, { dateStyle: "medium", timeStyle: "short" })}
                      </TableCell>
                      <TableCell className="text-right">
                        {state === "used" ? null : <RevokeInviteButton inviteId={invite.id} />}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}
