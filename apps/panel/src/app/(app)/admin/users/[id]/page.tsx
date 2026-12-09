import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ChevronRightIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DescriptionList } from "@/components/ui/description-list";
import { PageHeader } from "@/components/ui/page-header";
import {
  ACTIVITY_EVENTS,
  activityMessageKey,
  activityValues,
  type ActivityEvent,
} from "@/lib/activity-events";
import { summarizeUserAgent } from "@/lib/user-agent";
import { hasAdminPermission, requireAdminPermission } from "@/server/auth/guards";
import { listRoles } from "@/server/services/admin-roles";
import { getUserDetail } from "@/server/services/admin-users";
import { EditUserForm } from "./edit-user-form";
import { UserActions } from "./user-actions";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const user = await getUserDetail(id);
  const t = await getTranslations("admin.users");
  return { title: user ? (user.displayName ?? user.username) : t("title") };
}

export default async function AdminUserPage({ params }: { params: Promise<{ id: string }> }) {
  const current = await requireAdminPermission("users.read");
  const { id } = await params;
  const [t, tc, tActivity, format, user, roles] = await Promise.all([
    getTranslations("admin.users"),
    getTranslations("common"),
    getTranslations("activity"),
    getFormatter(),
    getUserDetail(id),
    listRoles(),
  ]);
  if (!user) {
    notFound();
  }
  const name = user.displayName ?? user.username;
  // Wie im Aktivitätsprotokoll: Text zum Ereignis, unbekannte Ereignisse als Rohwert
  type ActivityKey = Parameters<typeof tActivity>[0];
  const activityText = (event: string, properties: unknown): string => {
    if (!(ACTIVITY_EVENTS as readonly string[]).includes(event)) {
      return event;
    }
    const key = `events.${activityMessageKey(event as ActivityEvent)}` as ActivityKey;
    const values =
      properties !== null && typeof properties === "object" && !Array.isArray(properties)
        ? (properties as Record<string, unknown>)
        : {};
    return tActivity.has(key) ? tActivity(key, activityValues(event as ActivityEvent, values)) : event;
  };
  const isSelf = user.id === current.user.id;
  // Nicht-Root-Admins dürfen keine Admins bearbeiten (gleiche Regel wie im Service).
  const targetIsAdmin = user.rootAdmin || user.adminRoleId !== null;
  const canManage =
    hasAdminPermission(current, "users.manage") && (current.user.rootAdmin || !targetIsAdmin || isSelf);
  const discord = user.accounts.find((account) => account.provider === "discord");

  return (
    <>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {name}
            {user.rootAdmin ? <Badge tone="accent">{t("rootAdmin")}</Badge> : null}
            {user.adminRole ? <Badge tone="info">{user.adminRole.name}</Badge> : null}
            {user.suspended ? <Badge tone="negative">{t("suspended")}</Badge> : null}
          </span>
        }
        description={user.email}
        breadcrumbs={
          <>
            <Link href="/admin/users" className="hover:text-fg">
              {t("title")}
            </Link>
            <ChevronRightIcon className="size-3.5" aria-hidden />
            <span className="text-fg-muted">{name}</span>
          </>
        }
      />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="grid content-start gap-5">
          <EditUserForm
            user={{
              id: user.id,
              email: user.email,
              username: user.username,
              displayName: user.displayName ?? "",
              suspended: user.suspended,
              rootAdmin: user.rootAdmin,
              adminRoleId: user.adminRoleId,
              emailVerified: user.emailVerifiedAt !== null,
            }}
            roles={roles.map((role) => ({ id: role.id, name: role.name }))}
            canManage={canManage}
            canGrantAdmin={current.user.rootAdmin}
          />
          <Card>
            <CardHeader>
              <CardTitle>{t("sessionsTitle")}</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2.5">
              {user.sessions.length === 0 ? (
                <p className="text-sm text-fg-faint">{t("noSessions")}</p>
              ) : (
                user.sessions.map((session) => {
                  const agent = summarizeUserAgent(session.userAgent);
                  return (
                    <div
                      key={session.id}
                      className="flex flex-wrap items-center justify-between gap-2 text-sm"
                    >
                      <span className="text-fg">
                        {[agent.browser, agent.os].filter(Boolean).join(" · ") || tc("unknown")}
                        <span className="data ml-2 text-fg-faint">{session.ip ?? "–"}</span>
                      </span>
                      <span className="text-fg-muted">{format.relativeTime(session.lastActiveAt)}</span>
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>{t("activityTitle")}</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2">
              {user.activities.length === 0 ? (
                <p className="text-sm text-fg-faint">{t("noActivity")}</p>
              ) : (
                user.activities.map((entry) => (
                  <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span className="text-fg-muted">{activityText(entry.event, entry.properties)}</span>
                    <span className="text-fg-faint">
                      {format.dateTime(entry.createdAt, { dateStyle: "short", timeStyle: "short" })}
                      {entry.ip ? <span className="data ml-2">{entry.ip}</span> : null}
                    </span>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
        <div className="grid content-start gap-5">
          <Card>
            <CardHeader>
              <CardTitle>{t("overview")}</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <DescriptionList
                items={[
                  { key: "id", label: "ID", value: <span className="data">{user.id}</span> },
                  {
                    key: "created",
                    label: t("createdAt"),
                    value: format.dateTime(user.createdAt, { dateStyle: "medium" }),
                  },
                  {
                    key: "lastLogin",
                    label: t("columns.lastLogin"),
                    value: user.lastLoginAt ? format.relativeTime(user.lastLoginAt) : t("never"),
                  },
                  {
                    key: "password",
                    label: t("password"),
                    value: user.passwordHash ? tc("yes") : tc("no"),
                  },
                  {
                    key: "2fa",
                    label: "2FA",
                    value: user.totpEnabledAt ? (
                      <Badge tone="positive">{t("twoFactorOn")}</Badge>
                    ) : (
                      <Badge>{t("twoFactorOff")}</Badge>
                    ),
                  },
                  {
                    key: "discord",
                    label: "Discord",
                    value: discord ? (discord.providerUsername ?? t("linked")) : t("notLinked"),
                  },
                  {
                    key: "servers",
                    label: t("columns.servers"),
                    value: <span className="data">{user._count.servers}</span>,
                  },
                  {
                    key: "subuser",
                    label: t("subuserOf"),
                    value: <span className="data">{user._count.subuserOf}</span>,
                  },
                ]}
              />
            </CardContent>
          </Card>
          {canManage ? (
            <UserActions
              userId={user.id}
              isSelf={isSelf}
              hasTwoFactor={user.totpEnabledAt !== null}
              hasServers={user._count.servers > 0}
            />
          ) : null}
        </div>
      </div>
    </>
  );
}
