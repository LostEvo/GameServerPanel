"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { KeyRoundIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { databaseConnectionString } from "@gsp/shared";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { CopyField } from "@/components/ui/copy-field";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { idleState } from "@/lib/action-state";
import { deleteDatabaseAction, revealDatabasePasswordAction, rotateDatabasePasswordAction } from "./actions";

export interface DatabaseRowInfo {
  id: string;
  database: string;
  username: string;
  address: string;
  port: number;
}

export function DatabaseRowActions({
  shortId,
  database,
  permissions,
}: {
  shortId: string;
  database: DatabaseRowInfo;
  permissions: { viewPassword: boolean; update: boolean; delete: boolean };
}) {
  const t = useTranslations("servers.databases");
  const tc = useTranslations("common");
  const [pending, startTransition] = useTransition();
  const [password, setPassword] = useState<string | null>(null);

  const reveal = () => {
    const data = new FormData();
    data.set("shortId", shortId);
    data.set("id", database.id);
    startTransition(async () => {
      const result = await revealDatabasePasswordAction(idleState, data);
      if (result.status === "success" && result.data) {
        setPassword(result.data.password);
      } else if (result.status === "error") {
        toast.error(result.message);
      }
    });
  };

  const fields = password
    ? [
        { label: t("details.host"), value: `${database.address}:${database.port}` },
        { label: t("details.database"), value: database.database },
        { label: t("details.username"), value: database.username },
        { label: t("details.password"), value: password },
        {
          label: t("details.url"),
          value: databaseConnectionString({
            host: database.address,
            port: database.port,
            username: database.username,
            password,
            database: database.database,
          }),
        },
      ]
    : [];

  return (
    <div className="flex justify-end gap-1">
      {permissions.viewPassword ? (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("showCredentials")}
          title={t("showCredentials")}
          onClick={reveal}
          disabled={pending}
        >
          <KeyRoundIcon />
        </Button>
      ) : null}
      <Dialog
        open={password !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPassword(null);
          }
        }}
      >
        <DialogContent closeLabel={tc("close")}>
          <DialogHeader>
            <DialogTitle>{t("credentialsTitle")}</DialogTitle>
            <DialogDescription>{t("credentialsDescription")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            {fields.map((field) => (
              <div key={field.label} className="grid gap-1.5">
                <Label>{field.label}</Label>
                <CopyField value={field.value} label={field.label} />
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
      {permissions.update ? (
        <ConfirmAction
          action={rotateDatabasePasswordAction}
          hidden={{ shortId, id: database.id }}
          title={t("rotateTitle")}
          description={t("rotateDescription", { name: database.database })}
          confirmLabel={t("rotate")}
          cancelLabel={tc("cancel")}
          trigger={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("rotate")}
              title={t("rotate")}
              disabled={pending}
            >
              <RefreshCwIcon />
            </Button>
          }
        />
      ) : null}
      {permissions.delete ? (
        <ConfirmAction
          action={deleteDatabaseAction}
          hidden={{ shortId, id: database.id }}
          destructive
          title={t("deleteTitle")}
          description={t("deleteDescription", { name: database.database })}
          confirmLabel={tc("delete")}
          cancelLabel={tc("cancel")}
          trigger={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={tc("delete")}
              title={tc("delete")}
              disabled={pending}
            >
              <Trash2Icon />
            </Button>
          }
        />
      ) : null}
    </div>
  );
}
