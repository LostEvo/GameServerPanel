"use client";

import { useActionState, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { KeyRoundIcon, LoaderCircleIcon, RefreshCwIcon, ShieldCheckIcon, ShieldOffIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { ConfirmAction } from "@/components/form/confirm-action";
import { SubmitButton } from "@/components/form/submit-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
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
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { idleState, type ActionState } from "@/lib/action-state";
import type { TotpSetup } from "@/server/services/account";
import {
  beginTotpSetupAction,
  confirmTotpSetupAction,
  disableTotpAction,
  regenerateRecoveryCodesAction,
} from "../actions";
import { RecoveryCodes } from "./recovery-codes";
import { ActionForm } from "@/components/form/action-form";

function CodeInput({ error, autoFocus = false }: { error?: string; autoFocus?: boolean }) {
  const t = useTranslations("account.twoFactor");
  return (
    <Field name="code" label={t("codeLabel")} error={error}>
      <Input
        {...fieldAria("code", error)}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9 ]{6,7}"
        maxLength={7}
        className="data max-w-40 tracking-[0.2em]"
        autoFocus={autoFocus}
        required
      />
    </Field>
  );
}

/** Einrichtung: QR-Code anzeigen, Code bestätigen, danach die Recovery-Codes einmalig zeigen. */
function SetupFlow({
  setup,
  onCancel,
  onDone,
}: {
  setup: TotpSetup;
  onCancel: () => void;
  onDone: () => void;
}) {
  const t = useTranslations("account.twoFactor");
  const tc = useTranslations("common");
  const [state, action] = useActionState<ActionState<string[]>, FormData>(confirmTotpSetupAction, idleState);

  if (state.status === "success" && state.data) {
    return (
      <>
        <CardContent className="grid gap-4">
          <Notice tone="positive" title={t("enabled")}>
            {t("recoveryDescription")}
          </Notice>
          <RecoveryCodes codes={state.data} />
        </CardContent>
        <CardFooter>
          <Button variant="primary" onClick={onDone}>
            {t("recoveryDone")}
          </Button>
        </CardFooter>
      </>
    );
  }

  return (
    <ActionForm action={action}>
      <CardContent className="grid gap-5 md:grid-cols-[auto_1fr]">
        <div
          className="size-44 overflow-hidden rounded-md bg-white p-1 [&_svg]:size-full"
          role="img"
          aria-label={t("qrLabel")}
          // Das SVG erzeugt die qrcode-Bibliothek serverseitig aus der otpauth-URI; es enthält keine Nutzereingaben.
          dangerouslySetInnerHTML={{ __html: setup.qrSvg }}
        />
        <div className="grid content-start gap-4">
          <p className="text-sm text-fg-muted">{t("setupDescription")}</p>
          <div className="space-y-1.5">
            <p className="text-sm font-medium text-fg">{t("secretLabel")}</p>
            <CopyField value={setup.secret} label={t("secretLabel")} />
          </div>
          <FormStatus state={state} />
          <CodeInput error={fieldError(state, "code")} autoFocus />
        </div>
      </CardContent>
      <CardFooter>
        <Button variant="ghost" onClick={onCancel}>
          {tc("cancel")}
        </Button>
        <SubmitButton>{t("confirm")}</SubmitButton>
      </CardFooter>
    </ActionForm>
  );
}

function RegenerateDialog() {
  const t = useTranslations("account.twoFactor");
  const tc = useTranslations("common");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [state, action] = useActionState<ActionState<string[]>, FormData>(
    regenerateRecoveryCodesAction,
    idleState,
  );
  const codes = state.status === "success" ? state.data : undefined;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next && codes) {
          router.refresh();
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm">
          <RefreshCwIcon />
          {t("regenerate")}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc("close")}>
        <DialogHeader>
          <DialogTitle>{t("regenerate")}</DialogTitle>
          <DialogDescription>
            {codes ? t("recoveryDescription") : t("regenerateDescription")}
          </DialogDescription>
        </DialogHeader>
        {codes ? (
          <>
            <RecoveryCodes codes={codes} />
            <DialogFooter>
              <Button
                variant="primary"
                onClick={() => {
                  setOpen(false);
                  router.refresh();
                }}
              >
                {t("recoveryDone")}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <ActionForm action={action} className="grid gap-4">
            <FormStatus state={state} />
            <CodeInput autoFocus />
            <DialogFooter>
              <SubmitButton>{t("regenerate")}</SubmitButton>
            </DialogFooter>
          </ActionForm>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function TwoFactorCard({
  enabled,
  enabledSince,
  remainingCodes,
  canDisable,
}: {
  enabled: boolean;
  enabledSince: string | null;
  remainingCodes: number;
  canDisable: boolean;
}) {
  const t = useTranslations("account.twoFactor");
  const tc = useTranslations("common");
  const router = useRouter();
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <Card>
      <CardHeader>
        <div className="space-y-0.5">
          <CardTitle className="flex items-center gap-2">
            {t("title")}
            <Badge tone={enabled ? "positive" : "neutral"}>{enabled ? t("statusOn") : t("statusOff")}</Badge>
          </CardTitle>
          <CardDescription>{t("description")}</CardDescription>
        </div>
      </CardHeader>
      {setup ? (
        // Bleibt sichtbar, bis die Recovery-Codes bestätigt sind – auch wenn 2FA serverseitig schon aktiv ist.
        <SetupFlow
          setup={setup}
          onCancel={() => {
            setSetup(null);
          }}
          onDone={() => {
            setSetup(null);
            router.refresh();
          }}
        />
      ) : enabled ? (
        <>
          <CardContent className="grid gap-2 text-sm text-fg-muted">
            {enabledSince ? <p>{t("enabledSince", { date: enabledSince })}</p> : null}
            <p className="flex items-center gap-2">
              <KeyRoundIcon className="size-4 text-fg-faint" aria-hidden />
              {t("recoveryRemaining", { count: remainingCodes })}
            </p>
            {remainingCodes <= 3 ? <Notice tone="warning" title={t("recoveryLow")} className="mt-2" /> : null}
          </CardContent>
          <CardFooter>
            <RegenerateDialog />
            {canDisable ? (
              <ConfirmAction
                action={disableTotpAction}
                title={t("disable")}
                description={t("disableDescription")}
                confirmLabel={t("disable")}
                cancelLabel={tc("cancel")}
                destructive
                trigger={
                  <Button variant="danger" size="sm">
                    <ShieldOffIcon />
                    {t("disable")}
                  </Button>
                }
              >
                <CodeInput />
              </ConfirmAction>
            ) : null}
          </CardFooter>
        </>
      ) : (
        <CardFooter className="justify-start">
          <Button
            variant="primary"
            disabled={pending}
            onClick={() => {
              startTransition(async () => {
                setSetup(await beginTotpSetupAction());
              });
            }}
          >
            {pending ? <LoaderCircleIcon className="animate-spin" /> : <ShieldCheckIcon />}
            {t("setup")}
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}
