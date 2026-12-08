"use client";

import { useActionState, useTransition, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { DownloadIcon, RefreshCwIcon } from "lucide-react";
import { ActionForm } from "@/components/form/action-form";
import { ConfirmAction } from "@/components/form/confirm-action";
import { SubmitButton } from "@/components/form/submit-button";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { idleState, type ActionState } from "@/lib/action-state";
import {
  checkPanelUpdateAction,
  runPanelUpdateAction,
  setAutoUpdateAction,
  updateAllNodesAction,
  updateNodeAction,
} from "./actions";

function notify(result: ActionState): ActionState {
  if (result.status === "success" && result.message) {
    toast.success(result.message);
  } else if (result.status === "error" && result.message) {
    toast.error(result.message);
  }
  return result;
}

/** Knopf ohne Rückfrage, der eine Action ausführt und das Ergebnis als Toast zeigt. */
function ActionButton({
  action,
  hidden,
  children,
  disabled,
  label,
}: {
  action: (state: ActionState, formData: FormData) => Promise<ActionState>;
  hidden?: Record<string, string>;
  children: ReactNode;
  disabled?: boolean;
  label?: string;
}) {
  const [, formAction] = useActionState(
    async (previous: ActionState, formData: FormData) => notify(await action(previous, formData)),
    idleState,
  );
  return (
    <ActionForm action={formAction}>
      {hidden
        ? Object.entries(hidden).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))
        : null}
      <SubmitButton variant="secondary" size="sm" disabled={disabled} aria-label={label}>
        {children}
      </SubmitButton>
    </ActionForm>
  );
}

export function PanelUpdateButtons({
  canUpdate,
  busy,
  latest,
}: {
  canUpdate: boolean;
  busy: boolean;
  latest: string | null;
}) {
  const t = useTranslations("admin.updates");
  const tc = useTranslations("common");
  return (
    <div className="flex flex-wrap gap-2">
      <ActionButton action={checkPanelUpdateAction} disabled={busy}>
        <RefreshCwIcon />
        {t("check")}
      </ActionButton>
      <ConfirmAction
        action={runPanelUpdateAction}
        title={t("updateTitle")}
        description={latest ? t("updateDescriptionVersion", { version: latest }) : t("updateDescription")}
        confirmLabel={t("updateNow")}
        cancelLabel={tc("cancel")}
        trigger={
          <Button variant="primary" size="sm" disabled={!canUpdate || busy}>
            <DownloadIcon />
            {t("updateNow")}
          </Button>
        }
      />
    </div>
  );
}

export function NodeUpdateButton({
  nodeId,
  name,
  disabled,
}: {
  nodeId: string;
  name: string;
  disabled: boolean;
}) {
  const t = useTranslations("admin.updates");
  return (
    <ActionButton
      action={updateNodeAction}
      hidden={{ nodeId }}
      disabled={disabled}
      label={t("updateNodeLabel", { name })}
    >
      <DownloadIcon />
      {t("updateNode")}
    </ActionButton>
  );
}

export function UpdateAllNodesButton({ count }: { count: number }) {
  const t = useTranslations("admin.updates");
  const tc = useTranslations("common");
  return (
    <ConfirmAction
      action={updateAllNodesAction}
      title={t("updateAllTitle")}
      description={t("updateAllDescription", { count })}
      confirmLabel={t("updateAll")}
      cancelLabel={tc("cancel")}
      trigger={
        <Button variant="secondary" size="sm" disabled={count === 0}>
          <DownloadIcon />
          {t("updateAll")}
        </Button>
      }
    />
  );
}

export function AutoUpdateSwitch({ enabled }: { enabled: boolean }) {
  const t = useTranslations("admin.updates");
  const [pending, startTransition] = useTransition();
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="space-y-0.5">
        <Label htmlFor="auto-update-daemons">{t("auto")}</Label>
        <p className="text-xs text-fg-faint">{t("autoDescription")}</p>
      </div>
      <Switch
        id="auto-update-daemons"
        checked={enabled}
        disabled={pending}
        onCheckedChange={(checked) => {
          const formData = new FormData();
          formData.set("enabled", checked ? "on" : "");
          startTransition(async () => {
            notify(await setAutoUpdateAction(idleState, formData));
          });
        }}
      />
    </div>
  );
}
