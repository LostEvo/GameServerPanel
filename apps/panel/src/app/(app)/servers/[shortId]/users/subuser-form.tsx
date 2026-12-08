"use client";

import Link from "next/link";
import type { Route } from "next";
import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import {
  SERVER_PERMISSION_GROUP_NAMES,
  SERVER_PERMISSION_GROUPS,
  SERVER_PERMISSION_IMPLIES,
  type ServerPermission,
  type ServerPermissionGroup,
} from "@gsp/shared";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { idleState } from "@/lib/action-state";
import { permissionMessageKey } from "@/lib/server-permissions";
import { addSubuserAction, updateSubuserAction } from "./actions";

function groupPermissions(group: ServerPermissionGroup): ServerPermission[] {
  return SERVER_PERMISSION_GROUPS[group].map((action) => `${group}.${action}` as ServerPermission);
}

/** Ergänzt beim Anhaken die nötigen Leserechte, damit die Auswahl dem entspricht, was gespeichert wird. */
function withImplied(selected: Set<ServerPermission>, permission: ServerPermission): void {
  selected.add(permission);
  for (const implied of SERVER_PERMISSION_IMPLIES[permission] ?? []) {
    if (!selected.has(implied)) {
      withImplied(selected, implied);
    }
  }
}

export function SubuserForm({
  shortId,
  subuser,
  grantable,
}: {
  shortId: string;
  /** null: neuen Sub-User anlegen */
  subuser: { id: string; permissions: ServerPermission[] } | null;
  /** Rechte, die der aktuelle Nutzer vergeben darf */
  grantable: ServerPermission[];
}) {
  const t = useTranslations("servers.users");
  const tc = useTranslations("common");
  const [state, action] = useActionState(subuser ? updateSubuserAction : addSubuserAction, idleState);
  const [selected, setSelected] = useState<Set<ServerPermission>>(() => new Set(subuser?.permissions ?? []));
  const allowed = new Set(grantable);
  const emailError = fieldError(state, "email");

  function toggle(permission: ServerPermission, checked: boolean) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) {
        withImplied(next, permission);
      } else {
        next.delete(permission);
      }
      return next;
    });
  }

  function toggleGroup(group: ServerPermissionGroup, checked: boolean) {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const permission of groupPermissions(group).filter((entry) => allowed.has(entry))) {
        if (checked) {
          withImplied(next, permission);
        } else {
          next.delete(permission);
        }
      }
      return next;
    });
  }

  return (
    <ActionForm action={action} className="grid gap-5">
      <input type="hidden" name="shortId" value={shortId} />
      {subuser ? <input type="hidden" name="id" value={subuser.id} /> : null}
      {Array.from(selected).map((permission) => (
        <input key={permission} type="hidden" name="permissions" value={permission} />
      ))}
      {subuser ? (
        <FormStatus state={state} />
      ) : (
        <Card>
          <CardHeader>
            <div className="space-y-0.5">
              <CardTitle>{t("addTitle")}</CardTitle>
              <CardDescription>{t("addDescription")}</CardDescription>
            </div>
          </CardHeader>
          <CardContent className="grid gap-4">
            <FormStatus state={state} />
            <Field name="email" label={t("email")} error={emailError}>
              <Input
                {...fieldAria("email", emailError)}
                type="email"
                autoComplete="off"
                maxLength={191}
                required
              />
            </Field>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("permissions")}</CardTitle>
            <CardDescription>{t("permissionsHint")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
          {SERVER_PERMISSION_GROUP_NAMES.map((group) => {
            const permissions = groupPermissions(group);
            const usable = permissions.filter((permission) => allowed.has(permission));
            const checkedCount = usable.filter((permission) => selected.has(permission)).length;
            const groupId = `group-${group}`;
            return (
              <fieldset
                key={group}
                aria-labelledby={`${groupId}-label`}
                className="grid content-start gap-2.5"
              >
                <div className="mb-1 flex items-start gap-2.5">
                  <Checkbox
                    id={groupId}
                    checked={
                      usable.length > 0 && checkedCount === usable.length
                        ? true
                        : checkedCount > 0
                          ? "indeterminate"
                          : false
                    }
                    disabled={usable.length === 0}
                    onCheckedChange={(value) => toggleGroup(group, value === true)}
                    aria-label={t("selectGroup", { group: t(`groups.${group}.label`) })}
                    className="mt-0.5"
                  />
                  <Label htmlFor={groupId} className="grid gap-0.5">
                    <span
                      id={`${groupId}-label`}
                      className="text-2xs font-semibold tracking-[0.06em] text-fg-faint uppercase"
                    >
                      {t(`groups.${group}.label`)}
                    </span>
                    <span className="text-xs font-normal text-fg-faint">
                      {t(`groups.${group}.description`)}
                    </span>
                  </Label>
                </div>
                {permissions.map((permission) => {
                  const id = `perm-${permission}`;
                  return (
                    <div key={permission} className="flex items-start gap-2.5 pl-6.5">
                      <Checkbox
                        id={id}
                        checked={selected.has(permission)}
                        disabled={!allowed.has(permission)}
                        onCheckedChange={(value) => toggle(permission, value === true)}
                        className="mt-0.5"
                      />
                      <Label htmlFor={id} className="text-sm font-normal text-fg">
                        {t(`items.${permissionMessageKey(permission)}` as Parameters<typeof t>[0])}
                      </Label>
                    </div>
                  );
                })}
              </fieldset>
            );
          })}
        </CardContent>
        <CardFooter>
          <Link href={`/servers/${shortId}/users` as Route} className={buttonVariants({ variant: "ghost" })}>
            {tc("cancel")}
          </Link>
          <SubmitButton variant="primary">{subuser ? tc("save") : t("add")}</SubmitButton>
        </CardFooter>
      </Card>
    </ActionForm>
  );
}
