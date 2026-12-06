"use client";

import { PencilIcon, Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { deleteEggVariableAction } from "../../actions";
import { VariableDialog, type VariableValues } from "./variable-dialog";

export function VariableActions({ eggId, variable }: { eggId: string; variable: VariableValues }) {
  const t = useTranslations("admin.eggs.variables");
  const tc = useTranslations("common");
  return (
    <div className="flex justify-end gap-1">
      <VariableDialog
        eggId={eggId}
        variable={variable}
        trigger={
          <Button variant="ghost" size="icon-sm" aria-label={t("editNamed", { name: variable.name })}>
            <PencilIcon />
          </Button>
        }
      />
      <ConfirmAction
        action={deleteEggVariableAction}
        hidden={{ eggId, variableId: variable.id }}
        title={t("deleteNamed", { name: variable.name })}
        description={t("deleteDescription", { env: variable.envName })}
        confirmLabel={t("delete")}
        cancelLabel={tc("cancel")}
        destructive
        trigger={
          <Button variant="ghost" size="icon-sm" aria-label={t("deleteNamed", { name: variable.name })}>
            <Trash2Icon />
          </Button>
        }
      />
    </div>
  );
}
