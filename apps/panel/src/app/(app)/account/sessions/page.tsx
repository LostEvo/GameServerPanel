import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { MonitorSmartphoneIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { summarizeUserAgent } from "@/lib/user-agent";
import { requireUser } from "@/server/auth/guards";
import { listSessions } from "@/server/services/account";
import { RevokeOthersButton, RevokeSessionButton } from "./session-buttons";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("account");
  return { title: t("tabs.sessions") };
}

export default async function AccountSessionsPage() {
  const current = await requireUser();
  const [t, tc, format, sessions] = await Promise.all([
    getTranslations("account.sessions"),
    getTranslations("common"),
    getFormatter(),
    listSessions(current.user.id),
  ]);
  const others = sessions.filter((session) => session.id !== current.session.id).length;

  return (
    <Card>
      <CardHeader>
        <div className="space-y-0.5">
          <CardTitle>{t("title")}</CardTitle>
          <CardDescription>{t("description")}</CardDescription>
        </div>
        {others > 0 ? <RevokeOthersButton /> : null}
      </CardHeader>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("device")}</TableHead>
            <TableHead>{t("ip")}</TableHead>
            <TableHead>{t("lastActive")}</TableHead>
            <TableHead>{t("created")}</TableHead>
            <TableHead className="w-0">
              <span className="sr-only">{tc("actions")}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sessions.map((session) => {
            const agent = summarizeUserAgent(session.userAgent);
            const isCurrent = session.id === current.session.id;
            return (
              <TableRow key={session.id}>
                <TableCell>
                  <div className="flex items-center gap-2.5">
                    <MonitorSmartphoneIcon className="size-4 shrink-0 text-fg-faint" aria-hidden />
                    <span className="text-fg">
                      {agent.browser && agent.os
                        ? t("deviceLabel", { browser: agent.browser, os: agent.os })
                        : (agent.browser ?? agent.os ?? tc("unknown"))}
                    </span>
                    {isCurrent ? <Badge tone="accent">{t("current")}</Badge> : null}
                    {session.mfaPending ? <Badge tone="warning">{t("pending")}</Badge> : null}
                  </div>
                </TableCell>
                <TableCell className="data text-fg-muted">{session.ip ?? "–"}</TableCell>
                <TableCell className="text-fg-muted">{format.relativeTime(session.lastActiveAt)}</TableCell>
                <TableCell className="text-fg-muted">
                  {format.dateTime(session.createdAt, { dateStyle: "medium", timeStyle: "short" })}
                </TableCell>
                <TableCell className="text-right">
                  {isCurrent ? null : <RevokeSessionButton sessionId={session.id} />}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </Card>
  );
}
