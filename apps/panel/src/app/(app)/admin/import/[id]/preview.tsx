"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { CircleAlertIcon, LoaderCircleIcon, TriangleAlertIcon } from "lucide-react";
import type { ImportChoices, PlanIssue, PlanWarning } from "@gsp/shared";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Notice } from "@/components/ui/notice";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { StatTile } from "@/components/ui/stat-tile";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ImportPanel, ImportPreview } from "@/server/services/pelican-import";
import { applyImportAction, discardImportAction, saveImportChoicesAction } from "../actions";
import { withPanelValues } from "../panel-label";

const NONE = "none";
const IMPORT = "import";

function eggValue(choice: ImportChoices["eggs"][string] | undefined): string {
  if (!choice) {
    return NONE;
  }
  return choice.mode === "import" ? IMPORT : `existing:${choice.eggId}`;
}

function parseEggValue(value: string): ImportChoices["eggs"][string] {
  if (value === IMPORT) {
    return { mode: "import" };
  }
  if (value.startsWith("existing:")) {
    return { mode: "existing", eggId: value.slice("existing:".length) };
  }
  return null;
}

function IssueList({
  errors,
  warnings,
  panel,
}: {
  errors: PlanIssue[];
  warnings: PlanWarning[];
  panel: ImportPanel;
}) {
  const t = withPanelValues(useTranslations("admin.import"), panel);
  if (errors.length === 0 && warnings.length === 0) {
    return <span className="text-fg-faint">–</span>;
  }
  return (
    <ul className="space-y-1 text-xs">
      {errors.map((issue, index) => (
        <li key={`e${index}`} className="flex gap-1.5 text-negative">
          <CircleAlertIcon className="mt-px size-3.5 shrink-0" aria-hidden />
          <span>
            {t(`issues.${issue.code}`, {
              ip: "ip" in issue ? issue.ip : "",
              port: "port" in issue ? issue.port : 0,
              image: "image" in issue ? issue.image : "",
              detail: "detail" in issue ? issue.detail : "",
            })}
          </span>
        </li>
      ))}
      {warnings.map((warning, index) => (
        <li key={`w${index}`} className="flex gap-1.5 text-warning">
          <TriangleAlertIcon className="mt-px size-3.5 shrink-0" aria-hidden />
          <span>
            {t(`warnings.${warning.code}`, {
              env: "env" in warning ? warning.env : "",
              value: "value" in warning ? warning.value : "",
              userId: "userId" in warning ? warning.userId : 0,
              user: "user" in warning ? warning.user : "",
              permissions: "permissions" in warning ? warning.permissions.join(", ") : "",
            })}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Vorschau eines Laufs: Zuordnungen wählen, Ergebnis prüfen, übernehmen oder verwerfen. */
export function ImportPreviewView({ preview }: { preview: ImportPreview }) {
  const t = withPanelValues(useTranslations("admin.import"), preview.panel);
  const tc = useTranslations("common");
  const [choices, setChoices] = useState<ImportChoices>(preview.choices);
  const [saving, startSaving] = useTransition();
  const { plan } = preview;
  const users = new Map(preview.pelicanUsers.map((user) => [user.id, user]));
  const pelicanNodes = new Map(preview.pelicanNodes.map((node) => [node.id, node]));
  const eggs = new Map(plan.eggs.map((egg) => [egg.pelicanId, egg]));
  const selected = plan.servers.filter((server) => server.include);
  const blocked = selected.filter((server) => server.errors.length > 0).length;

  function update(next: ImportChoices) {
    setChoices(next);
    startSaving(async () => {
      const result = await saveImportChoicesAction(preview.id, next);
      if (result.status === "error" && result.message) {
        toast.error(result.message);
      }
    });
  }

  const allSelected =
    plan.servers.length > 0 && plan.servers.every((server) => choices.servers[String(server.pelicanId)]);

  return (
    <div className="grid gap-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label={t("preview.servers")}
          value={preview.counts.servers}
          sub={t("preview.selected", { count: selected.length })}
        />
        <StatTile
          label={t("preview.users")}
          value={preview.counts.users}
          sub={t("preview.needed", { count: plan.users.length })}
        />
        <StatTile label={t("preview.eggs")} value={preview.counts.eggs} />
        <StatTile
          label={t("preview.passwords")}
          value={preview.passwordHashes}
          sub={
            preview.invalidPasswordLines > 0
              ? t("preview.invalidLines", { count: preview.invalidPasswordLines })
              : undefined
          }
        />
      </div>

      <Notice tone="warning" title={t("preview.stopFirst")}>
        {t("preview.stopFirstBody")}
      </Notice>

      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("preview.nodesTitle")}</CardTitle>
            <CardDescription>{t("preview.nodesDescription")}</CardDescription>
          </div>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("preview.pelicanNode")}</TableHead>
              <TableHead>{t("preview.targetNode")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {preview.pelicanNodes.map((node) => (
              <TableRow key={node.id}>
                <TableCell>
                  <p className="font-medium text-fg">{node.name}</p>
                  <p className="data text-xs text-fg-faint">{node.fqdn}</p>
                </TableCell>
                <TableCell className="w-80">
                  <Select
                    value={choices.nodes[String(node.id)] ?? NONE}
                    onValueChange={(value) => {
                      update({
                        ...choices,
                        nodes: { ...choices.nodes, [String(node.id)]: value === NONE ? null : value },
                      });
                    }}
                  >
                    <SelectTrigger aria-label={t("preview.targetNodeFor", { name: node.name })}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>{t("preview.noNode")}</SelectItem>
                      {preview.options.nodes.map((option) => (
                        <SelectItem key={option.id} value={option.id}>
                          {option.name} ({option.fqdn})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>

      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("preview.eggsTitle")}</CardTitle>
            <CardDescription>{t("preview.eggsDescription")}</CardDescription>
          </div>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("preview.pelicanEgg")}</TableHead>
              <TableHead>{t("preview.usedBy")}</TableHead>
              <TableHead>{t("preview.targetEgg")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {plan.eggs.map((egg) => (
              <TableRow key={egg.pelicanId}>
                <TableCell>
                  <p className="font-medium text-fg">{egg.name}</p>
                  <p className="data text-xs text-fg-faint">{egg.uuid}</p>
                  {egg.exportError ? (
                    <p className="text-xs text-warning">
                      {t("preview.exportError", { detail: egg.exportError })}
                    </p>
                  ) : null}
                </TableCell>
                <TableCell className="data text-fg-muted">{egg.usedBy}</TableCell>
                <TableCell className="w-80">
                  <Select
                    value={eggValue(choices.eggs[String(egg.pelicanId)])}
                    onValueChange={(value) => {
                      update({
                        ...choices,
                        eggs: { ...choices.eggs, [String(egg.pelicanId)]: parseEggValue(value) },
                      });
                    }}
                  >
                    <SelectTrigger aria-label={t("preview.targetEggFor", { name: egg.name })}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>{t("preview.noEgg")}</SelectItem>
                      <SelectItem value={IMPORT} disabled={egg.exportError !== null}>
                        {t("preview.importEgg")}
                      </SelectItem>
                      {preview.options.eggs.map((option) => (
                        <SelectItem key={option.id} value={`existing:${option.id}`}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>

      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("preview.serversTitle")}</CardTitle>
            <CardDescription>{t("preview.serversDescription")}</CardDescription>
          </div>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-0">
                <Checkbox
                  checked={allSelected}
                  aria-label={t("preview.selectAll")}
                  onCheckedChange={(checked) => {
                    const servers = Object.fromEntries(
                      plan.servers.map((server) => [String(server.pelicanId), checked === true]),
                    );
                    update({ ...choices, servers });
                  }}
                />
              </TableHead>
              <TableHead>{t("preview.server")}</TableHead>
              <TableHead>{t("preview.owner")}</TableHead>
              <TableHead>{t("preview.placement")}</TableHead>
              <TableHead>{t("preview.ports")}</TableHead>
              <TableHead>{t("preview.check")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {plan.servers.map((server) => {
              const owner = users.get(server.ownerPelicanId);
              const egg = eggs.get(server.pelicanEggId);
              return (
                <TableRow key={server.pelicanId}>
                  <TableCell className="align-top">
                    <Checkbox
                      checked={choices.servers[String(server.pelicanId)] ?? false}
                      aria-label={t("preview.include", { name: server.name })}
                      onCheckedChange={(checked) => {
                        update({
                          ...choices,
                          servers: { ...choices.servers, [String(server.pelicanId)]: checked === true },
                        });
                      }}
                    />
                  </TableCell>
                  <TableCell className="align-top">
                    <p className="font-medium text-fg">{server.name}</p>
                    <p className="data text-xs text-fg-faint">{server.uuid}</p>
                    <p className="text-xs text-fg-faint">
                      {t("preview.limits", {
                        memory: server.limits.memory,
                        disk: server.limits.disk,
                        cpu: server.limits.cpu,
                      })}
                    </p>
                  </TableCell>
                  <TableCell className="align-top text-fg-muted">{owner?.email ?? "–"}</TableCell>
                  <TableCell className="align-top text-fg-muted">
                    <p>{pelicanNodes.get(server.pelicanNodeId)?.name ?? "–"}</p>
                    <p className="text-xs text-fg-faint">{egg?.name ?? "–"}</p>
                  </TableCell>
                  <TableCell className="data align-top text-xs text-fg-muted">
                    {server.allocations.map((allocation) => (
                      <p key={`${allocation.ip}:${allocation.port}`}>
                        {allocation.ip}:{allocation.port}
                        {allocation.primary ? <span className="ml-1 text-fg-faint">*</span> : null}
                      </p>
                    ))}
                  </TableCell>
                  <TableCell className="align-top">
                    {server.include ? (
                      <IssueList errors={server.errors} warnings={server.warnings} panel={preview.panel} />
                    ) : (
                      <span className="text-xs text-fg-faint">{t("preview.skipped")}</span>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Card>

      {plan.users.length > 0 ? (
        <Card>
          <CardHeader>
            <div className="space-y-0.5">
              <CardTitle>{t("preview.usersTitle")}</CardTitle>
              <CardDescription>{t("preview.usersDescription")}</CardDescription>
            </div>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("preview.email")}</TableHead>
                <TableHead>{t("preview.username")}</TableHead>
                <TableHead>{t("preview.userState")}</TableHead>
                <TableHead>{t("preview.password")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {plan.users.map((user) => (
                <TableRow key={user.pelicanId}>
                  <TableCell className="text-fg">
                    {user.email}
                    {user.pelicanRootAdmin ? (
                      <Badge tone="warning" className="ml-2">
                        {t("preview.rootAdmin")}
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell className="data text-fg-muted">{user.username}</TableCell>
                  <TableCell>
                    <Badge tone={user.existingUserId ? "info" : "accent"}>
                      {user.existingUserId ? t("preview.userExisting") : t("preview.userNew")}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-fg-muted">
                    {user.existingUserId
                      ? t("preview.passwordKept")
                      : user.hasPasswordHash
                        ? t("preview.passwordImported")
                        : t("preview.passwordReset")}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      ) : null}

      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-4 py-4">
          <div className="flex items-center gap-2 text-sm">
            {saving ? <LoaderCircleIcon className="size-4 animate-spin text-fg-faint" aria-hidden /> : null}
            {plan.ready ? (
              <span className="text-positive">{t("preview.ready", { count: selected.length })}</span>
            ) : selected.length === 0 ? (
              <span className="text-fg-muted">{t("preview.nothingSelected")}</span>
            ) : (
              <span className="text-negative">{t("preview.blocked", { count: blocked })}</span>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <ConfirmAction
              action={discardImportAction}
              hidden={{ runId: preview.id }}
              title={t("preview.discard")}
              description={t("preview.discardDescription")}
              confirmLabel={t("preview.discard")}
              cancelLabel={tc("cancel")}
              destructive
              trigger={<Button variant="ghost">{t("preview.discard")}</Button>}
            />
            <ConfirmAction
              action={applyImportAction}
              hidden={{ runId: preview.id }}
              title={t("preview.apply")}
              description={t("preview.applyDescription", {
                count: selected.length,
                users: plan.users.length,
              })}
              confirmLabel={t("preview.apply")}
              cancelLabel={tc("cancel")}
              trigger={
                <Button variant="primary" disabled={!plan.ready || saving}>
                  {t("preview.apply")}
                </Button>
              }
            />
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
