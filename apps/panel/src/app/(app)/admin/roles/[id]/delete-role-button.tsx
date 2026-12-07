"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { deleteRoleAction } from "../actions";

export function DeleteRoleButton({ id, users, icon }: { id: string; users: number; icon: ReactNode }) {
  const t = useTranslations("admin.roles");
  const tc = useTranslations("common");
  return (
    <ConfirmAction
      action={deleteRoleAction}
      hidden={{ id }}
      title={t("delete")}
      description={t("deleteDescription", { count: users })}
      confirmLabel={t("delete")}
      cancelLabel={tc("cancel")}
      destructive
      trigger={
        <Button variant="danger">
          {icon}
          {t("delete")}
        </Button>
      }
    />
  );
}
