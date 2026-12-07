"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";

/** Übersetzt Fehlercodes von Panel und Daemon; unbekannte Codes ergeben eine allgemeine Meldung. */
export function useFileError(): (code: string) => string {
  const t = useTranslations("servers.files.errors");
  return useCallback(
    (code: string) =>
      t.has(code as Parameters<typeof t.has>[0])
        ? t(code as Parameters<typeof t>[0])
        : t("unknown", { code }),
    [t],
  );
}
