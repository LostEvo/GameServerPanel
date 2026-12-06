"use client";

import Link from "next/link";
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { ADMIN_PERMISSIONS, type AdminPermission } from "@gsp/shared";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { idleState } from "@/lib/action-state";
import { saveRoleAction } from "./actions";
import { ActionForm } from "@/components/form/action-form";

/** Rechte gruppiert nach Bereich (Teil vor dem Punkt). */
const PERMISSION_GROUPS = ADMIN_PERMISSIONS.reduce<Record<string, AdminPermission[]>>(
  (groups, permission) => {
    const group = permission.split(".")[0] ?? permission;
    (groups[group] ??= []).push(permission);
    return groups;
  },
  {},
);

export function RoleForm({
  role,
  grantable,
}: {
  role: { id: string; name: string; description: string; permissions: AdminPermission[] } | null;
  /** Rechte, die der aktuelle Admin vergeben darf. */
  grantable: AdminPermission[];
}) {
  const t = useTranslations("admin.roles");
  const tp = useTranslations("admin.permissions");
  const tc = useTranslations("common");
  const [state, action] = useActionState(saveRoleAction, idleState);
  const nameError = fieldError(state, "name");
  const descriptionError = fieldError(state, "description");
  const selected = new Set(role?.permissions ?? []);

  return (
    <ActionForm action={action} className="grid gap-5">
      {role ? <input type="hidden" name="id" value={role.id} /> : null}
      <Card>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <FormStatus state={state} className="sm:col-span-2" />
          <Field name="name" label={t("name")} error={nameError}>
            <Input {...fieldAria("name", nameError)} defaultValue={role?.name} maxLength={64} required />
          </Field>
          <Field
            name="description"
            label={t("descriptionLabel")}
            error={descriptionError}
            className="sm:col-span-2"
          >
            <Textarea
              {...fieldAria("description", descriptionError)}
              defaultValue={role?.description}
              maxLength={255}
              rows={2}
            />
          </Field>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("permissions")}</CardTitle>
            <CardDescription>{t("permissionsHint")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-5 md:grid-cols-2">
          {Object.entries(PERMISSION_GROUPS).map(([group, permissions]) => (
            <fieldset key={group} className="grid content-start gap-2.5">
              <legend className="mb-1.5 text-2xs font-semibold tracking-[0.06em] text-fg-faint uppercase">
                {tp(`groups.${group}` as Parameters<typeof tp>[0])}
              </legend>
              {permissions.map((permission) => {
                const id = `perm-${permission}`;
                const allowed = grantable.includes(permission);
                return (
                  <div key={permission} className="flex items-start gap-2.5">
                    {/* Nicht vergebbare, aber vorhandene Rechte bleiben erhalten (der Server prüft die Ausweitung). */}
                    {!allowed && selected.has(permission) ? (
                      <input type="hidden" name="permissions" value={permission} />
                    ) : null}
                    <Checkbox
                      id={id}
                      name="permissions"
                      value={permission}
                      defaultChecked={selected.has(permission)}
                      disabled={!allowed}
                      className="mt-0.5"
                    />
                    <Label htmlFor={id} className="grid gap-0.5 font-normal">
                      <span className="text-sm text-fg">
                        {tp(`items.${permission}.label` as Parameters<typeof tp>[0])}
                      </span>
                      <span className="text-xs text-fg-faint">
                        {tp(`items.${permission}.description` as Parameters<typeof tp>[0])}
                      </span>
                    </Label>
                  </div>
                );
              })}
            </fieldset>
          ))}
        </CardContent>
        <CardFooter>
          <Link href="/admin/roles" className={buttonVariants({ variant: "ghost" })}>
            {tc("cancel")}
          </Link>
          <SubmitButton>{role ? tc("save") : t("create")}</SubmitButton>
        </CardFooter>
      </Card>
    </ActionForm>
  );
}
