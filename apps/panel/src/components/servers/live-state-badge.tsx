"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import type { DisplayState, ServerStateResponse } from "@/lib/server-state";
import { ServerStateBadge } from "./server-state-badge";

/** Badge mit dem Live-Zustand für Listen; lädt nach dem Rendern und alle 15 s neu. */
export function LiveStateBadge({ shortId, fallback }: { shortId: string; fallback: DisplayState | null }) {
  const t = useTranslations("common");
  const [state, setState] = useState<DisplayState | null>(fallback);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const response = await fetch(`/api/servers/${shortId}/state`, { cache: "no-store" });
        if (response.ok && !stopped) {
          setState(((await response.json()) as ServerStateResponse).state);
        }
      } catch {
        // nächster Versuch im nächsten Intervall
      } finally {
        if (!stopped) {
          setLoaded(true);
        }
      }
    };
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        void load();
      }
    }, 15_000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [shortId]);

  if (state) {
    return <ServerStateBadge state={state} />;
  }
  return <Badge aria-busy={!loaded}>{t("unknown")}</Badge>;
}
