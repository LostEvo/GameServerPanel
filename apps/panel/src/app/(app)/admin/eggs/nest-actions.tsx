"use client";

import { PencilIcon, Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { deleteNestAction } from "./actions";
import { NestDialog, type NestValues } from "./nest-dialog";

export function NestActions({ nest, eggs }: { nest: NestValues; eggs: number }) {
  const t = useTranslations("admin.nests");
  const tc = useTranslations("common");
  return (
    <div className="flex gap-1">
      <NestDialog
        nest={nest}
        defaultAuthor={nest.author}
        trigger={
          <Button variant="ghost" size="icon-sm" aria-label={t("editNamed", { name: nest.name })}>
            <PencilIcon />
          </Button>
        }
      />
      <ConfirmAction
        action={deleteNestAction}
        hidden={{ id: nest.id }}
        title={t("deleteNamed", { name: nest.name })}
        description={
          eggs > 0 ? t("deleteHasEggs", { count: eggs }) : t("deleteDescription", { name: nest.name })
        }
        confirmLabel={t("delete")}
        cancelLabel={tc("cancel")}
        destructive
        trigger={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("deleteNamed", { name: nest.name })}
            disabled={eggs > 0}
          >
            <Trash2Icon />
          </Button>
        }
      />
    </div>
  );
}
