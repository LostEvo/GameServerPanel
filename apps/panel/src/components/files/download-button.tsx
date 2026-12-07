"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { DownloadIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { baseName, FileClient } from "./file-client";
import { useFileError } from "./file-errors";

/** Lädt eine Datei über einen Einmal-Link direkt vom Daemon herunter. */
export function DownloadButton({ shortId, path }: { shortId: string; path: string }) {
  const t = useTranslations("servers.files.actions");
  const errorMessage = useFileError();
  const client = useMemo(() => new FileClient(shortId), [shortId]);
  const [pending, setPending] = useState(false);
  return (
    <Button
      variant="primary"
      className="justify-self-start"
      disabled={pending}
      onClick={() => {
        setPending(true);
        void client.downloadToken(path).then((result) => {
          setPending(false);
          if (!result.ok) {
            toast.error(errorMessage(result.code));
            return;
          }
          startDownload(result.data, baseName(path));
        });
      }}
    >
      <DownloadIcon />
      {t("download")}
    </Button>
  );
}

/** Startet den Download im Browser, ohne die Seite zu verlassen. */
export function startDownload(token: { url: string; serverUuid: string; token: string }, name: string): void {
  const link = document.createElement("a");
  link.href = `${token.url}/api/servers/${token.serverUuid}/download?token=${encodeURIComponent(token.token)}`;
  link.rel = "noopener";
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
}
