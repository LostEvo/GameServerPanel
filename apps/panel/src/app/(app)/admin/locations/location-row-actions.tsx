"use client";

import { PencilIcon, Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { deleteLocationAction } from "./actions";
import { LocationDialog } from "./location-dialog";

export function LocationRowActions({
  location,
  nodes,
}: {
  location: { id: string; short: string; description: string };
  nodes: number;
}) {
  const t = useTranslations("admin.locations");
  const tc = useTranslations("common");
  return (
    <div className="flex justify-end gap-1">
      <LocationDialog
        location={location}
        trigger={
          <Button variant="ghost" size="icon-sm" aria-label={t("editNamed", { name: location.short })}>
            <PencilIcon />
          </Button>
        }
      />
      <ConfirmAction
        action={deleteLocationAction}
        hidden={{ id: location.id }}
        title={t("delete")}
        description={
          nodes > 0 ? t("deleteHasNodes", { count: nodes }) : t("deleteDescription", { name: location.short })
        }
        confirmLabel={t("delete")}
        cancelLabel={tc("cancel")}
        destructive
        trigger={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("deleteNamed", { name: location.short })}
            disabled={nodes > 0}
          >
            <Trash2Icon />
          </Button>
        }
      />
    </div>
  );
}
