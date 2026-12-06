"use client";

import { useTranslations } from "next-intl";
import { UnlinkIcon } from "lucide-react";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { unlinkDiscordAction } from "../actions";

export function DiscordUnlink({ canUnlink }: { canUnlink: boolean }) {
  const t = useTranslations("account.discord");
  const tc = useTranslations("common");
  if (!canUnlink) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={0}>
            <Button variant="danger" size="sm" disabled>
              <UnlinkIcon />
              {t("unlink")}
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent>{t("errors.noPassword")}</TooltipContent>
      </Tooltip>
    );
  }
  return (
    <ConfirmAction
      action={unlinkDiscordAction}
      title={t("unlinkTitle")}
      description={t("unlinkDescription")}
      confirmLabel={t("unlink")}
      cancelLabel={tc("cancel")}
      destructive
      trigger={
        <Button variant="danger" size="sm">
          <UnlinkIcon />
          {t("unlink")}
        </Button>
      }
    />
  );
}
