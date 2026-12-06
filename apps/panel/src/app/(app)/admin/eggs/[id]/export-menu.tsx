"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { ChevronDownIcon, DownloadIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { exportEggAction } from "../actions";

/** Lädt das Egg als JSON-Datei im gewählten Format herunter. */
export function ExportMenu({ eggId }: { eggId: string }) {
  const t = useTranslations("admin.eggs.export");
  const [pending, startTransition] = useTransition();
  const download = (format: "pterodactyl" | "pelican") => {
    startTransition(async () => {
      const result = await exportEggAction(eggId, format);
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      const url = URL.createObjectURL(new Blob([result.content], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = result.filename;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    });
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button disabled={pending}>
          <DownloadIcon />
          {t("button")}
          <ChevronDownIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          onSelect={() => {
            download("pterodactyl");
          }}
        >
          {t("pterodactyl")}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            download("pelican");
          }}
        >
          {t("pelican")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
