"use client";

import { LogOutIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { revokeOtherSessionsAction, revokeSessionAction } from "../actions";

export function RevokeSessionButton({ sessionId }: { sessionId: string }) {
  const t = useTranslations("account.sessions");
  const tc = useTranslations("common");
  return (
    <ConfirmAction
      action={revokeSessionAction}
      hidden={{ sessionId }}
      title={t("revokeTitle")}
      description={t("revokeDescription")}
      confirmLabel={t("revoke")}
      cancelLabel={tc("cancel")}
      destructive
      trigger={
        <Button variant="ghost" size="sm">
          <LogOutIcon />
          {t("revoke")}
        </Button>
      }
    />
  );
}

export function RevokeOthersButton() {
  const t = useTranslations("account.sessions");
  const tc = useTranslations("common");
  return (
    <ConfirmAction
      action={revokeOtherSessionsAction}
      title={t("revokeOthers")}
      description={t("revokeOthersDescription")}
      confirmLabel={t("revokeOthers")}
      cancelLabel={tc("cancel")}
      destructive
      trigger={
        <Button variant="danger" size="sm">
          <LogOutIcon />
          {t("revokeOthers")}
        </Button>
      }
    />
  );
}
