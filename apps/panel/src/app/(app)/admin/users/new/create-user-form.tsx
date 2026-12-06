"use client";

import Link from "next/link";
import type { Route } from "next";
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { PASSWORD_MIN_LENGTH } from "@gsp/shared";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { CopyField } from "@/components/ui/copy-field";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { idleState, type ActionState } from "@/lib/action-state";
import { createUserAction } from "../actions";
import { RoleFields, type RoleOption } from "../role-fields";
import { ActionForm } from "@/components/form/action-form";

type CreateState = ActionState<{ userId: string; setupUrl: string | null }>;

export function CreateUserForm({ roles, canGrantAdmin }: { roles: RoleOption[]; canGrantAdmin: boolean }) {
  const t = useTranslations("admin.users");
  const [state, action] = useActionState<CreateState, FormData>(createUserAction, idleState);

  if (state.status === "success" && state.data?.setupUrl) {
    return (
      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("created")}</CardTitle>
            <CardDescription>{t("setupLinkDescription")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-3">
          <CopyField value={state.data.setupUrl} label={t("setupLink")} />
          <Notice tone="info" title={t("linkOnce")} />
        </CardContent>
        <CardFooter>
          <Link
            href={`/admin/users/${state.data.userId}` as Route}
            className={buttonVariants({ variant: "primary" })}
          >
            {t("openUser")}
          </Link>
        </CardFooter>
      </Card>
    );
  }

  const err = (name: string) => fieldError(state, name);
  return (
    <Card>
      <ActionForm action={action}>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <FormStatus state={state} className="sm:col-span-2" />
          <Field name="email" label={t("fields.email")} error={err("email")}>
            <Input {...fieldAria("email", err("email"))} type="email" autoComplete="off" required />
          </Field>
          <Field
            name="username"
            label={t("fields.username")}
            hint={t("fields.usernameHint")}
            error={err("username")}
          >
            <Input {...fieldAria("username", err("username"), true)} autoComplete="off" required />
          </Field>
          <Field name="displayName" label={t("fields.displayName")} error={err("displayName")}>
            <Input {...fieldAria("displayName", err("displayName"))} maxLength={64} />
          </Field>
          <Field
            name="password"
            label={t("fields.password")}
            hint={t("fields.passwordHint", { min: PASSWORD_MIN_LENGTH })}
            error={err("password")}
          >
            <Input
              {...fieldAria("password", err("password"), true)}
              type="password"
              autoComplete="new-password"
            />
          </Field>
          <RoleFields roles={roles} editable={canGrantAdmin} defaultRootAdmin={false} defaultRoleId={null} />
        </CardContent>
        <CardFooter>
          <Link href="/admin/users" className={buttonVariants({ variant: "ghost" })}>
            {t("cancel")}
          </Link>
          <SubmitButton>{t("create")}</SubmitButton>
        </CardFooter>
      </ActionForm>
    </Card>
  );
}
