"use client";

import { useFormatter, useNow, useTranslations } from "next-intl";
import {
  ArchiveIcon,
  CloudDownloadIcon,
  PackageOpenIcon,
  RotateCcwIcon,
  ServerIcon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { formatBytes, type DaemonFileJob } from "@gsp/shared";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { useFileError } from "./file-errors";
import type { UploadItem } from "./uploader";

const STATUS_CLASS = {
  queued: "text-fg-faint",
  uploading: "text-accent",
  running: "text-accent",
  done: "text-positive",
  completed: "text-positive",
  failed: "text-negative",
  canceled: "text-fg-faint",
} as const;

function percent(done: number, total: number): number {
  return total > 0 ? Math.round((done / total) * 100) : 100;
}

export function UploadPanel({
  items,
  locale,
  onCancel,
  onRetry,
  onClear,
}: {
  items: UploadItem[];
  locale: string;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
  onClear: () => void;
}) {
  const t = useTranslations("servers.files.uploads");
  const errorMessage = useFileError();
  if (items.length === 0) {
    return null;
  }
  const active = items.filter((item) => item.status === "queued" || item.status === "uploading").length;
  return (
    <Card>
      <CardHeader className="py-3">
        <CardTitle className="flex items-center gap-2 text-sm">
          <UploadIcon className="size-4 text-fg-faint" aria-hidden />
          {t("title", { active, total: items.length })}
        </CardTitle>
        {active < items.length ? (
          <Button variant="ghost" size="sm" onClick={onClear}>
            {t("clear")}
          </Button>
        ) : null}
      </CardHeader>
      <ul className="max-h-64 divide-y divide-line overflow-auto border-t border-line" aria-live="polite">
        {items.map((item) => (
          <li key={item.id} className="grid gap-1.5 px-4 py-2.5">
            <div className="flex items-center gap-2 text-sm">
              <span className="data min-w-0 flex-1 truncate text-fg" title={item.name}>
                {item.name}
              </span>
              <span className={cn("shrink-0 text-xs", STATUS_CLASS[item.status])}>
                {item.status === "failed" && item.error
                  ? errorMessage(item.error)
                  : t(`status.${item.status}`)}
              </span>
              <span className="data w-32 shrink-0 text-right text-xs text-fg-faint">
                {formatBytes(item.sent, locale)} / {formatBytes(item.size, locale)}
              </span>
              {item.status === "queued" || item.status === "uploading" ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => onCancel(item.id)}
                  aria-label={t("cancel", { name: item.name })}
                >
                  <XIcon />
                </Button>
              ) : item.status === "failed" || item.status === "canceled" ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => onRetry(item.id)}
                  aria-label={t("retry", { name: item.name })}
                >
                  <RotateCcwIcon />
                </Button>
              ) : (
                <span className="size-8 shrink-0" />
              )}
            </div>
            {item.status === "uploading" ? (
              <Progress
                value={percent(item.sent, item.size)}
                warnAt={101}
                dangerAt={101}
                aria-label={item.name}
              />
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}

const JOB_ICON = {
  compress: ArchiveIcon,
  decompress: PackageOpenIcon,
  pull: CloudDownloadIcon,
  sftp: ServerIcon,
} as const;

export function JobsPanel({
  jobs,
  locale,
  canCancel,
  onCancel,
}: {
  jobs: DaemonFileJob[];
  locale: string;
  canCancel: boolean;
  onCancel: (id: string) => void;
}) {
  const t = useTranslations("servers.files.jobs");
  const format = useFormatter();
  const now = useNow({ updateInterval: 30_000 });
  const errorMessage = useFileError();
  if (jobs.length === 0) {
    return null;
  }
  return (
    <Card>
      <CardHeader className="py-3">
        <CardTitle className="text-sm">{t("title")}</CardTitle>
      </CardHeader>
      <ul className="max-h-64 divide-y divide-line overflow-auto border-t border-line" aria-live="polite">
        {jobs.map((job) => {
          const Icon = JOB_ICON[job.kind];
          const bytes = job.kind === "pull" || job.kind === "sftp";
          const progress =
            job.total > 0
              ? `${bytes ? formatBytes(job.done, locale) : job.done} / ${bytes ? formatBytes(job.total, locale) : job.total}`
              : bytes
                ? formatBytes(job.done, locale)
                : String(job.done);
          return (
            <li key={job.id} className="grid gap-1.5 px-4 py-2.5">
              <div className="flex items-center gap-2 text-sm">
                <Icon className="size-4 shrink-0 text-fg-faint" aria-hidden />
                <span className="min-w-0 flex-1 truncate text-fg">
                  {t(`kind.${job.kind}`)}{" "}
                  <span className="data text-fg-muted" title={job.target || job.source}>
                    {job.target || job.source}
                  </span>
                </span>
                <span className={cn("shrink-0 text-xs", STATUS_CLASS[job.status])}>
                  {job.status === "failed"
                    ? errorMessage(job.errorCode ?? "unknown")
                    : t(`status.${job.status}`)}
                </span>
                <span className="data w-32 shrink-0 text-right text-xs text-fg-faint">
                  {job.status === "running"
                    ? progress
                    : format.relativeTime(
                        new Date(Math.min(Date.parse(job.finishedAt ?? job.startedAt), now.getTime())),
                        now,
                      )}
                </span>
                {job.status === "running" && canCancel ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => onCancel(job.id)}
                    aria-label={t("cancel")}
                  >
                    <XIcon />
                  </Button>
                ) : (
                  <span className="size-8 shrink-0" />
                )}
              </div>
              {job.status === "running" && job.total > 0 ? (
                <Progress
                  value={percent(job.done, job.total)}
                  warnAt={101}
                  dangerAt={101}
                  aria-label={t(`kind.${job.kind}`)}
                />
              ) : null}
              {job.skipped > 0 ? (
                <p className="text-xs text-warning">{t("skipped", { count: job.skipped })}</p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
