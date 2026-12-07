"use client";

import { Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { deleteSshKeyAction } from "../actions";

export function DeleteSshKeyButton({ keyId, name }: { keyId: string; name: string }) {
  const t = useTranslations("account.sshKeys");
  const tc = useTranslations("common");
  return (
    <ConfirmAction
      action={deleteSshKeyAction}
      hidden={{ keyId }}
      title={t("deleteTitle")}
      description={t("deleteDescription", { name })}
      confirmLabel={tc("delete")}
      cancelLabel={tc("cancel")}
      destructive
      trigger={
        <Button variant="ghost" size="sm" aria-label={t("deleteLabel", { name })}>
          <Trash2Icon />
          {tc("delete")}
        </Button>
      }
    />
  );
}
