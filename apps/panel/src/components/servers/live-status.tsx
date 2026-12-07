"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { PlayIcon, RotateCwIcon, SkullIcon, SquareIcon } from "lucide-react";
import { formatBytes, type PowerAction } from "@gsp/shared";
import { powerServerAction } from "@/app/(app)/servers/actions";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { availablePowerActions, isTransitional, type ServerStateResponse } from "@/lib/server-state";
import { ServerStateBadge } from "./server-state-badge";

const FAST_POLL_MS = 2000;
const SLOW_POLL_MS = 6000;
/** Mit offener Konsolen-Verbindung kommen Statuswechsel sofort; die Abfrage gleicht nur den Panel-Status ab. */
const LIVE_POLL_MS = 30_000;
const STATUS_DEBOUNCE_MS = 150;

/** Verbindung zur Konsole: Statuswechsel lösen sofort eine Abfrage aus. */
export interface LiveSignal {
  connected: boolean;
  /** Ändert sich bei jedem Statuswechsel, den der Daemon meldet */
  statusKey: string;
}

/**
 * Status, Power-Knöpfe und (ohne live) letzte Konsolenausgabe eines Servers. Fragt den Zustand regelmäßig ab,
 * schneller während Übergängen, und pausiert, solange der Tab nicht sichtbar ist. Mit live zeigt die
 * Konsole die Ausgabe; die Abfrage läuft dann seltener und zusätzlich bei jedem gemeldeten Statuswechsel.
 */
export function LiveStatus({
  shortId,
  initial,
  permitted,
  live,
}: {
  shortId: string;
  initial: ServerStateResponse;
  /** Aktionen, für die der Nutzer das Recht hat */
  permitted: Record<PowerAction, boolean>;
  live?: LiveSignal;
}) {
  const t = useTranslations("servers");
  const tc = useTranslations("common");
  const locale = useLocale();
  const [data, setData] = useState(initial);
  const [pending, startTransition] = useTransition();
  const consoleRef = useRef<HTMLPreElement>(null);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch(`/api/servers/${shortId}/state`, { cache: "no-store" });
      if (response.ok) {
        setData((await response.json()) as ServerStateResponse);
      }
    } catch {
      // Netzwerkfehler: beim nächsten Durchlauf erneut versuchen
    }
  }, [shortId]);

  const transitional = isTransitional(data.state);
  const connected = live?.connected ?? false;
  const statusKey = live?.statusKey;
  useEffect(() => {
    if (statusKey === undefined) {
      return;
    }
    // Kurz warten: Statuswechsel kommen oft in schneller Folge (starting → running)
    const timer = setTimeout(() => void refresh(), STATUS_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [refresh, statusKey]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const schedule = () => {
      timer = setTimeout(
        () => {
          const next = document.visibilityState === "visible" ? refresh() : Promise.resolve();
          void next.then(() => {
            if (!stopped) {
              schedule();
            }
          });
        },
        connected ? LIVE_POLL_MS : transitional ? FAST_POLL_MS : SLOW_POLL_MS,
      );
    };
    schedule();
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh, transitional, connected]);

  const lines = live ? null : data.console;
  useEffect(() => {
    const element = consoleRef.current;
    if (element) {
      element.scrollTop = element.scrollHeight;
    }
  }, [lines]);

  const possible = availablePowerActions(data.state);
  const run = (action: PowerAction) => {
    startTransition(async () => {
      const result = await powerServerAction(shortId, action);
      if (result.status === "success") {
        toast.success(result.message ?? t(`power.sent.${action}`));
      } else if (result.status === "error" && result.message) {
        toast.error(result.message);
      }
      await refresh();
    });
  };
  const enabled = (action: PowerAction) => permitted[action] && possible[action] && !pending;

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <CardTitle>{t("live.title")}</CardTitle>
          <span aria-live="polite">
            <ServerStateBadge state={data.state} />
          </span>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t("power.label")}>
          {permitted.start ? (
            <Button size="sm" variant="primary" disabled={!enabled("start")} onClick={() => run("start")}>
              <PlayIcon />
              {t("power.start")}
            </Button>
          ) : null}
          {permitted.restart ? (
            <Button size="sm" disabled={!enabled("restart")} onClick={() => run("restart")}>
              <RotateCwIcon />
              {t("power.restart")}
            </Button>
          ) : null}
          {permitted.stop ? (
            <Button size="sm" disabled={!enabled("stop")} onClick={() => run("stop")}>
              <SquareIcon />
              {t("power.stop")}
            </Button>
          ) : null}
          {permitted.kill ? (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button size="sm" variant="danger" disabled={!enabled("kill")}>
                  <SkullIcon />
                  {t("power.kill")}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{t("power.killTitle")}</AlertDialogTitle>
                  <AlertDialogDescription>{t("power.killDescription")}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{tc("cancel")}</AlertDialogCancel>
                  <AlertDialogAction onClick={() => run("kill")}>{t("power.kill")}</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="grid gap-4">
        {data.state === "unreachable" ? (
          <Notice tone="warning">{data.failureMessage ?? t("live.unreachable")}</Notice>
        ) : null}
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-fg-muted">
          {data.crashes > 0 ? (
            <span className="text-warning">{t("live.crashes", { count: data.crashes })}</span>
          ) : null}
          {data.exitCode !== null ? <span>{t("live.exitCode", { code: data.exitCode })}</span> : null}
          {data.diskBytes !== null ? (
            <span>{t("live.disk", { size: formatBytes(data.diskBytes, locale) })}</span>
          ) : null}
        </div>
        {data.lastError ? (
          <Notice tone="negative" title={t("live.lastError")}>
            <span className="data text-xs break-words">{data.lastError}</span>
          </Notice>
        ) : null}
        {lines ? (
          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-3">
              <h3 className="text-sm font-medium text-fg">{t("live.console")}</h3>
              <span className="text-xs text-fg-faint">{t("live.consoleHint")}</span>
            </div>
            <pre
              ref={consoleRef}
              tabIndex={0}
              aria-label={t("live.console")}
              className="data max-h-72 overflow-auto rounded-md border border-line bg-sunken p-3 text-xs leading-relaxed whitespace-pre-wrap text-fg-muted"
            >
              {lines.length > 0 ? lines.join("\n") : t("live.consoleEmpty")}
            </pre>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
