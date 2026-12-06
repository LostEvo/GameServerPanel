"use client";

import { XIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { revokeInviteAction } from "./actions";

export function RevokeInviteButton({ inviteId }: { inviteId: string }) {
  const t = useTranslations("admin.invites");
  const tc = useTranslations("common");
  return (
    <ConfirmAction
      action={revokeInviteAction}
      hidden={{ inviteId }}
      title={t("revoke")}
      description={t("revokeDescription")}
      confirmLabel={t("revoke")}
      cancelLabel={tc("cancel")}
      destructive
      trigger={
        <Button variant="ghost" size="sm">
          <XIcon />
          {t("revoke")}
        </Button>
      }
    />
  );
}
