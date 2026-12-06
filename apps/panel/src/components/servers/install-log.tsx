"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusDot } from "@/components/ui/status-dot";

interface InstallLogResponse {
  running: boolean;
  /** null: Node nicht erreichbar */
  lines: string[] | null;
}

/** Protokoll der Installation; aktualisiert sich alle 2 s, solange sie läuft. */
export function InstallLog({ shortId }: { shortId: string }) {
  const t = useTranslations("servers.installLog");
  const [data, setData] = useState<InstallLogResponse | null>(null);
  const preRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const load = async () => {
      let running = false;
      try {
        const response = await fetch(`/api/servers/${shortId}/install-log`, { cache: "no-store" });
        if (response.ok) {
          const body = (await response.json()) as InstallLogResponse;
          running = body.running;
          if (!stopped) {
            setData(body);
          }
        }
      } catch {
        // beim nächsten Durchlauf erneut versuchen
        running = true;
      }
      if (!stopped && running) {
        timer = setTimeout(() => void load(), 2000);
      }
    };
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [shortId]);

  const lines = data?.lines;
  useEffect(() => {
    const element = preRef.current;
    if (element) {
      element.scrollTop = element.scrollHeight;
    }
  }, [lines]);

  return (
    <Card>
      <CardHeader className="flex items-center justify-between gap-3">
        <CardTitle>{t("title")}</CardTitle>
        {data?.running ? (
          <Badge tone="info">
            <StatusDot tone="info" pulse />
            {t("running")}
          </Badge>
        ) : null}
      </CardHeader>
      <CardContent>
        {data && data.lines === null ? (
          <p className="text-sm text-fg-muted">{t("unavailable")}</p>
        ) : (
          <pre
            ref={preRef}
            tabIndex={0}
            aria-label={t("title")}
            className="data max-h-96 overflow-auto rounded-md border border-line bg-sunken p-3 text-xs leading-relaxed whitespace-pre-wrap text-fg-muted"
          >
            {lines && lines.length > 0 ? lines.join("\n") : t("empty")}
          </pre>
        )}
      </CardContent>
    </Card>
  );
}
