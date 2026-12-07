"use client";

import { useActionState, useRef } from "react";
import { useTranslations } from "next-intl";
import { Field, fieldAria } from "@/components/form/field";
import { ActionForm } from "@/components/form/action-form";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { idleState, type ActionState } from "@/lib/action-state";
import { addSshKeyAction } from "../actions";

export function SshKeyForm() {
  const t = useTranslations("account.sshKeys");
  const formRef = useRef<HTMLFormElement>(null);
  const [state, action] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await addSshKeyAction(previous, formData);
    if (result.status === "success") {
      formRef.current?.reset();
    }
    return result;
  }, idleState);
  const nameError = fieldError(state, "name");
  const keyError = fieldError(state, "publicKey");
  return (
    <Card>
      <ActionForm action={action} ref={formRef}>
        <CardHeader>
          <CardTitle>{t("addTitle")}</CardTitle>
          <CardDescription>{t("addDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <FormStatus state={state} />
          <Field name="name" label={t("name")} error={nameError}>
            <Input
              {...fieldAria("name", nameError)}
              maxLength={64}
              placeholder={t("namePlaceholder")}
              required
            />
          </Field>
          <Field name="publicKey" label={t("publicKey")} hint={t("publicKeyHint")} error={keyError}>
            <Textarea
              {...fieldAria("publicKey", keyError, true)}
              rows={4}
              spellCheck={false}
              autoComplete="off"
              className="data text-xs break-all"
              placeholder="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA… name@pc"
              required
            />
          </Field>
        </CardContent>
        <CardFooter>
          <SubmitButton>{t("add")}</SubmitButton>
        </CardFooter>
      </ActionForm>
    </Card>
  );
}
