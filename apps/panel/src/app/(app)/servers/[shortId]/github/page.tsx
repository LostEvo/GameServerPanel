import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { GitBranchIcon, PlusIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { listGitRepos } from "@/server/services/git-repos";
import { GitRepoActions } from "./git-repo-actions";
import { GitRepoDialog } from "./git-repo-dialog";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("servers.github");
  return { title: t("title") };
}

export default async function ServerGitHubPage({ params }: { params: Promise<{ shortId: string }> }) {
  const { shortId } = await params;
  const access = await requireServerAccess(shortId);
  if (!canServer(access, "github.read")) {
    notFound();
  }
  const [t, format, overview] = await Promise.all([
    getTranslations("servers.github"),
    getFormatter(),
    listGitRepos(access),
  ]);
  const permissions = {
    update: canServer(access, "github.update"),
    delete: canServer(access, "github.delete"),
  };
  const used = overview.repos.length;
  const canCreate = canServer(access, "github.create");

  return (
    <div className="grid gap-5">
      {overview.daemonOutdated ? <Notice tone="warning">{t("daemonOutdated")}</Notice> : null}
      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("title")}</CardTitle>
            <CardDescription>{t("description", { used, limit: overview.limit })}</CardDescription>
          </div>
          {canCreate ? (
            <GitRepoDialog
              shortId={access.server.shortId}
              trigger={
                <Button
                  variant="primary"
                  size="sm"
                  disabled={used >= overview.limit || overview.daemonOutdated}
                >
                  <PlusIcon />
                  {t("new")}
                </Button>
              }
            />
          ) : null}
        </CardHeader>
        {used === 0 ? (
          <EmptyState icon={GitBranchIcon} title={t("emptyTitle")} description={t("emptyDescription")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.repository")}</TableHead>
                <TableHead>{t("columns.path")}</TableHead>
                <TableHead>{t("columns.state")}</TableHead>
                <TableHead className="w-0">
                  <span className="sr-only">{t("columns.actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview.repos.map((repo) => (
                <TableRow key={repo.id}>
                  <TableCell>
                    <a
                      href={`https://github.com/${repo.repository}${repo.branch ? `/tree/${repo.branch}` : ""}`}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="data block text-sm text-fg hover:text-accent"
                    >
                      {repo.repository}
                    </a>
                    <span className="flex flex-wrap items-center gap-1.5 text-xs text-fg-faint">
                      <span className="data">{repo.branch || t("defaultBranch")}</span>
                      {repo.hasToken ? <Badge>{t("private")}</Badge> : null}
                      {repo.clean ? <Badge tone="info">{t("mirror")}</Badge> : null}
                    </span>
                  </TableCell>
                  <TableCell className="data text-sm text-fg-muted">
                    {repo.source ? (
                      <span className="block text-xs text-fg-faint">
                        {t("fromSource", { source: `/${repo.source}` })}
                      </span>
                    ) : null}
                    /{repo.path}
                  </TableCell>
                  <TableCell>
                    {repo.lastError ? (
                      <Badge tone="negative">{t("state.failed")}</Badge>
                    ) : repo.lastCommit ? (
                      <Badge tone="positive">{t("state.synced")}</Badge>
                    ) : (
                      <Badge>{t("state.pending")}</Badge>
                    )}
                    {repo.lastCommit ? (
                      <span className="data mt-1 block text-xs text-fg-muted">
                        {t("commit", { commit: repo.lastCommit.slice(0, 7) })}
                      </span>
                    ) : null}
                    {repo.lastSyncedAt ? (
                      <span className="block text-xs text-fg-faint">
                        {format.dateTime(repo.lastSyncedAt, { dateStyle: "medium", timeStyle: "short" })}
                      </span>
                    ) : null}
                    {repo.lastError ? (
                      <span className="mt-1 block max-w-sm text-xs break-words text-negative">
                        {repo.lastError}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <GitRepoActions
                      shortId={access.server.shortId}
                      repo={{
                        id: repo.id,
                        repository: repo.repository,
                        branch: repo.branch,
                        path: repo.path,
                        source: repo.source,
                        hasToken: repo.hasToken,
                        clean: repo.clean,
                      }}
                      permissions={permissions}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
      <Notice>{t("howItWorks")}</Notice>
    </div>
  );
}
