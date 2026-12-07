import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { DownloadIcon, FileTextIcon, SearchIcon } from "lucide-react";
import { formatBytes, LOG_DATE_PATTERN, LOG_QUERY_MAX_LENGTH } from "@gsp/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { parseLogLine, splitMatches, type LogLineKind } from "@/lib/log-lines";
import { cn } from "@/lib/utils";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { daemonFailureMessage } from "@/server/server-messages";
import { listConsoleLogs, readConsoleLog } from "@/server/services/console";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("servers.logs");
  return { title: t("title") };
}

const KIND_CLASS: Record<LogLineKind, string> = {
  system: "text-accent",
  install: "text-fg-faint",
  command: "text-fg-muted",
  output: "text-fg",
};

export default async function ServerLogsPage({
  params,
  searchParams,
}: {
  params: Promise<{ shortId: string }>;
  searchParams: Promise<{ date?: string; q?: string; system?: string }>;
}) {
  const [{ shortId }, query] = await Promise.all([params, searchParams]);
  const access = await requireServerAccess(shortId);
  if (!canServer(access, "logs.read")) {
    notFound();
  }
  const [t, locale, list] = await Promise.all([
    getTranslations("servers.logs"),
    getLocale(),
    listConsoleLogs(access.server.id),
  ]);
  if (!list) {
    notFound();
  }
  if (!list.ok) {
    return <Notice tone="warning">{await daemonFailureMessage(list.failure)}</Notice>;
  }
  const files = list.data.files;
  if (files.length === 0) {
    return (
      <Card>
        <EmptyState icon={FileTextIcon} title={t("empty")} description={t("emptyDescription")} />
      </Card>
    );
  }

  const date = files.find((file) => file.date === query.date)?.date ?? files[0]?.date ?? "";
  const text = (query.q ?? "").trim().slice(0, LOG_QUERY_MAX_LENGTH);
  const systemOnly = query.system === "1";
  const page = LOG_DATE_PATTERN.test(date)
    ? await readConsoleLog(access.server.id, date, { text, systemOnly })
    : null;
  const fullDate = new Intl.DateTimeFormat(locale, { dateStyle: "full", timeZone: "UTC" });
  const shortDate = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  });
  // Die Tage sind Kalendertage der Node; als UTC-Mitternacht formatiert verschiebt sich das Datum nicht.
  const label = (value: string) => fullDate.format(new Date(`${value}T00:00:00Z`));
  const option = (value: string) => shortDate.format(new Date(`${value}T00:00:00Z`));
  const canDownload = canServer(access, "logs.download");

  return (
    <div className="grid gap-5">
      <Card>
        <CardContent className="pt-5">
          <form className="flex flex-wrap items-end gap-3" role="search">
            <div className="grid gap-1.5">
              <Label htmlFor="log-date">{t("date")}</Label>
              <Select name="date" defaultValue={date}>
                <SelectTrigger id="log-date" className="w-64">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {files.map((file) => (
                    <SelectItem key={file.date} value={file.date}>
                      {option(file.date)} · {formatBytes(file.size, locale)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid min-w-56 flex-1 gap-1.5">
              <Label htmlFor="log-query">{t("search")}</Label>
              <div className="relative">
                <SearchIcon
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-faint"
                  aria-hidden
                />
                <Input
                  id="log-query"
                  name="q"
                  type="search"
                  defaultValue={text}
                  maxLength={LOG_QUERY_MAX_LENGTH}
                  placeholder={t("searchPlaceholder")}
                  className="pl-9"
                />
              </div>
            </div>
            <div className="flex h-9 items-center gap-2">
              <Checkbox id="log-system" name="system" value="1" defaultChecked={systemOnly} />
              <Label htmlFor="log-system" className="font-normal">
                {t("systemOnly")}
              </Label>
            </div>
            <Button type="submit" variant="primary">
              {t("show")}
            </Button>
          </form>
        </CardContent>
      </Card>

      {page && !page.ok ? <Notice tone="warning">{await daemonFailureMessage(page.failure)}</Notice> : null}
      {page?.ok ? (
        <Card>
          <CardHeader className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <CardTitle>{label(page.data.date)}</CardTitle>
              <p className="text-sm text-fg-faint" role="status">
                {page.data.truncated
                  ? t("matchesTruncated", { count: page.data.matches, shown: page.data.lines.length })
                  : t("matches", { count: page.data.matches })}
              </p>
            </div>
            {canDownload ? (
              <Button asChild size="sm">
                <a href={`/api/servers/${access.server.shortId}/logs/${page.data.date}/download`} download>
                  <DownloadIcon />
                  {t("download")}
                </a>
              </Button>
            ) : null}
          </CardHeader>
          <CardContent>
            {page.data.lines.length === 0 ? (
              <p className="py-6 text-center text-sm text-fg-muted">{t("noMatches")}</p>
            ) : (
              <pre
                tabIndex={0}
                aria-label={t("content")}
                className="data max-h-[36rem] overflow-auto rounded-md border border-line bg-sunken p-3 text-xs leading-relaxed whitespace-pre-wrap"
              >
                {page.data.lines.map((raw, index) => {
                  const line = parseLogLine(raw);
                  return (
                    <span key={index} className="block">
                      {line.time ? <span className="mr-3 text-fg-faint select-none">{line.time}</span> : null}
                      <span className={cn(KIND_CLASS[line.kind])}>
                        {splitMatches(line.text, text).map((part, partIndex) =>
                          part.match ? (
                            <mark key={partIndex} className="rounded-[2px] bg-accent-fill/60 text-fg">
                              {part.text}
                            </mark>
                          ) : (
                            part.text
                          ),
                        )}
                      </span>
                    </span>
                  );
                })}
              </pre>
            )}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
