"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { idleState } from "@/lib/action-state";
import { updateUserAction } from "../actions";
import { RoleFields, type RoleOption } from "../role-fields";
import { ActionForm } from "@/components/form/action-form";

export interface EditableUser {
  id: string;
  email: string;
  username: string;
  displayName: string;
  suspended: boolean;
  rootAdmin: boolean;
  adminRoleId: string | null;
  emailVerified: boolean;
}

export function EditUserForm({
  user,
  roles,
  canManage,
  canGrantAdmin,
}: {
  user: EditableUser;
  roles: RoleOption[];
  canManage: boolean;
  canGrantAdmin: boolean;
}) {
  const t = useTranslations("admin.users");
  const tc = useTranslations("common");
  const [state, action] = useActionState(updateUserAction, idleState);
  const err = (name: string) => fieldError(state, name);

  return (
    <Card>
      <ActionForm action={action}>
        <input type="hidden" name="userId" value={user.id} />
        <CardHeader>
          <CardTitle>{t("details")}</CardTitle>
        </CardHeader>
        <fieldset disabled={!canManage}>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <FormStatus state={state} className="sm:col-span-2" />
            <Field name="email" label={t("fields.email")} error={err("email")}>
              <Input {...fieldAria("email", err("email"))} type="email" defaultValue={user.email} required />
            </Field>
            <Field name="username" label={t("fields.username")} error={err("username")}>
              <Input {...fieldAria("username", err("username"))} defaultValue={user.username} required />
            </Field>
            <Field name="displayName" label={t("fields.displayName")} error={err("displayName")}>
              <Input
                {...fieldAria("displayName", err("displayName"))}
                defaultValue={user.displayName}
                maxLength={64}
              />
            </Field>
            <div className="grid content-end gap-3 pb-1">
              <div className="flex items-center gap-2.5">
                <Checkbox id="emailVerified" name="emailVerified" defaultChecked={user.emailVerified} />
                <Label htmlFor="emailVerified">{t("fields.emailVerified")}</Label>
              </div>
              <div className="flex items-center gap-2.5">
                <Checkbox id="suspended" name="suspended" defaultChecked={user.suspended} />
                <Label htmlFor="suspended">{t("fields.suspended")}</Label>
              </div>
            </div>
            <RoleFields
              roles={roles}
              editable={canManage && canGrantAdmin}
              defaultRootAdmin={user.rootAdmin}
              defaultRoleId={user.adminRoleId}
            />
          </CardContent>
        </fieldset>
        {canManage ? (
          <CardFooter>
            <SubmitButton>{tc("save")}</SubmitButton>
          </CardFooter>
        ) : null}
      </ActionForm>
    </Card>
  );
}
