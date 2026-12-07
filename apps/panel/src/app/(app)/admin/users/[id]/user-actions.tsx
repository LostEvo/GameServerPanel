"use client";

import { useActionState, useState } from "react";
import { KeyRoundIcon, LinkIcon, LogOutIcon, ShieldOffIcon, Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { ConfirmAction } from "@/components/form/confirm-action";
import { FormStatus } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CopyField } from "@/components/ui/copy-field";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { idleState, type ActionState } from "@/lib/action-state";
import {
  createResetLinkAction,
  deleteUserAction,
  resetTwoFactorAction,
  revokeUserSessionsAction,
} from "../actions";
import { ActionForm } from "@/components/form/action-form";

function ResetLinkDialog({ userId }: { userId: string }) {
  const t = useTranslations("admin.users");
  const tc = useTranslations("common");
  const [open, setOpen] = useState(false);
  const [state, action] = useActionState<ActionState<string>, FormData>(createResetLinkAction, idleState);
  const url = state.status === "success" ? state.data : undefined;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm" className="justify-start">
          <LinkIcon />
          {t("resetLink")}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc("close")}>
        <DialogHeader>
          <DialogTitle>{t("resetLink")}</DialogTitle>
          <DialogDescription>{t("resetLinkDescription")}</DialogDescription>
        </DialogHeader>
        {url ? (
          <CopyField value={url} label={t("resetLink")} />
        ) : (
          <ActionForm action={action} className="grid gap-4">
            <input type="hidden" name="userId" value={userId} />
            <FormStatus state={state} />
            <DialogFooter>
              <SubmitButton>{t("resetLinkCreate")}</SubmitButton>
            </DialogFooter>
          </ActionForm>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function UserActions({
  userId,
  isSelf,
  hasTwoFactor,
  hasServers,
}: {
  userId: string;
  isSelf: boolean;
  hasTwoFactor: boolean;
  hasServers: boolean;
}) {
  const t = useTranslations("admin.users");
  const tc = useTranslations("common");
  const hidden = { userId };
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("actions")}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-2">
        <ResetLinkDialog userId={userId} />
        {hasTwoFactor ? (
          <ConfirmAction
            action={resetTwoFactorAction}
            hidden={hidden}
            title={t("resetTwoFactor")}
            description={t("resetTwoFactorDescription")}
            confirmLabel={t("resetTwoFactor")}
            cancelLabel={tc("cancel")}
            destructive
            trigger={
              <Button variant="secondary" size="sm" className="justify-start">
                <ShieldOffIcon />
                {t("resetTwoFactor")}
              </Button>
            }
          />
        ) : null}
        <ConfirmAction
          action={revokeUserSessionsAction}
          hidden={hidden}
          title={t("revokeSessions")}
          description={isSelf ? t("revokeSessionsSelf") : t("revokeSessionsDescription")}
          confirmLabel={t("revokeSessions")}
          cancelLabel={tc("cancel")}
          trigger={
            <Button variant="secondary" size="sm" className="justify-start">
              <LogOutIcon />
              {t("revokeSessions")}
            </Button>
          }
        />
        {isSelf ? null : (
          <ConfirmAction
            action={deleteUserAction}
            hidden={hidden}
            title={t("delete")}
            description={hasServers ? t("deleteHasServers") : t("deleteDescription")}
            confirmLabel={t("delete")}
            cancelLabel={tc("cancel")}
            destructive
            trigger={
              <Button variant="danger" size="sm" className="justify-start" disabled={hasServers}>
                <Trash2Icon />
                {t("delete")}
              </Button>
            }
          />
        )}
        <p className="flex items-start gap-2 pt-1 text-xs text-fg-faint">
          <KeyRoundIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {t("actionsHint")}
        </p>
      </CardContent>
    </Card>
  );
}
