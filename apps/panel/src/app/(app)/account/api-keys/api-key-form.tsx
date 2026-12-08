"use client";

import { useActionState, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import {
  SERVER_PERMISSION_GROUP_NAMES,
  SERVER_PERMISSION_GROUPS,
  type AdminPermission,
  type ServerPermission,
  type ServerPermissionGroup,
} from "@gsp/shared";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { CopyField } from "@/components/ui/copy-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { idleState, type ActionState } from "@/lib/action-state";
import { permissionMessageKey } from "@/lib/server-permissions";
import { createApiKeyAction } from "../actions";

/** Konto-Scopes, die die API heute auswertet */
const ACCOUNT_SCOPE_CHOICES = ["account.read", "servers.list"] as const;
const EXPIRY_CHOICES = ["never", "days30", "days90", "days365"] as const;

interface ScopeSection {
  id: string;
  label: string;
  description?: string;
  scopes: { scope: string; label: string }[];
}

function ScopeFieldset({
  section,
  selected,
  onChange,
  selectAllLabel,
}: {
  section: ScopeSection;
  selected: Set<string>;
  onChange: (scopes: string[], checked: boolean) => void;
  selectAllLabel: string;
}) {
  const checkedCount = section.scopes.filter((entry) => selected.has(entry.scope)).length;
  const groupId = `scope-group-${section.id}`;
  return (
    <fieldset aria-labelledby={`${groupId}-label`} className="grid content-start gap-2.5">
      <div className="mb-1 flex items-start gap-2.5">
        <Checkbox
          id={groupId}
          checked={checkedCount === section.scopes.length ? true : checkedCount > 0 ? "indeterminate" : false}
          onCheckedChange={(value) =>
            onChange(
              section.scopes.map((entry) => entry.scope),
              value === true,
            )
          }
          aria-label={selectAllLabel}
          className="mt-0.5"
        />
        <Label htmlFor={groupId} className="grid gap-0.5">
          <span
            id={`${groupId}-label`}
            className="text-2xs font-semibold tracking-[0.06em] text-fg-faint uppercase"
          >
            {section.label}
          </span>
          {section.description ? (
            <span className="text-xs font-normal text-fg-faint">{section.description}</span>
          ) : null}
        </Label>
      </div>
      {section.scopes.map((entry) => {
        const id = `scope-${entry.scope}`;
        return (
          <div key={entry.scope} className="flex items-start gap-2.5 pl-6.5">
            <Checkbox
              id={id}
              checked={selected.has(entry.scope)}
              onCheckedChange={(value) => onChange([entry.scope], value === true)}
              className="mt-0.5"
            />
            <Label htmlFor={id} className="text-sm font-normal text-fg">
              {entry.label}
            </Label>
          </div>
        );
      })}
    </fieldset>
  );
}

export function ApiKeyForm({ adminPermissions }: { adminPermissions: AdminPermission[] }) {
  const t = useTranslations("account.apiKeys");
  const tu = useTranslations("servers.users");
  const tp = useTranslations("admin.permissions");
  const formRef = useRef<HTMLFormElement>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(ACCOUNT_SCOPE_CHOICES));
  const [state, action] = useActionState(
    async (previous: ActionState<{ token: string }>, formData: FormData) => {
      const result = await createApiKeyAction(previous, formData);
      if (result.status === "success") {
        formRef.current?.reset();
        setSelected(new Set(ACCOUNT_SCOPE_CHOICES));
      }
      return result;
    },
    idleState as ActionState<{ token: string }>,
  );
  const nameError = fieldError(state, "name");
  const scopesError = fieldError(state, "scopes");
  const ipsError = fieldError(state, "allowedIps");
  const token = state.status === "success" ? state.data?.token : undefined;

  const sections: ScopeSection[] = [
    {
      id: "account",
      label: t("scopeGroups.account"),
      scopes: ACCOUNT_SCOPE_CHOICES.map((scope) => ({
        scope,
        label: t(`accountScopes.${scope.replace(".", "_")}` as Parameters<typeof t>[0]),
      })),
    },
    ...SERVER_PERMISSION_GROUP_NAMES.map((group: ServerPermissionGroup) => ({
      id: group,
      label: tu(`groups.${group}.label`),
      description: tu(`groups.${group}.description`),
      scopes: SERVER_PERMISSION_GROUPS[group].map((actionName) => {
        const permission = `${group}.${actionName}` as ServerPermission;
        return {
          scope: permission,
          label: tu(`items.${permissionMessageKey(permission)}` as Parameters<typeof tu>[0]),
        };
      }),
    })),
    ...(adminPermissions.length > 0
      ? [
          {
            id: "admin",
            label: t("scopeGroups.admin"),
            description: t("scopeGroups.adminDescription"),
            scopes: adminPermissions.map((permission) => ({
              scope: `admin.${permission}`,
              label: tp(`items.${permission}.label` as Parameters<typeof tp>[0]),
            })),
          },
        ]
      : []),
  ];

  function change(scopes: string[], checked: boolean) {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const scope of scopes) {
        if (checked) {
          next.add(scope);
        } else {
          next.delete(scope);
        }
      }
      return next;
    });
  }

  return (
    <Card>
      <ActionForm action={action} ref={formRef}>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("createTitle")}</CardTitle>
            <CardDescription>{t("createDescription")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-5">
          {token ? (
            <Notice tone="positive" title={t("tokenTitle")}>
              <p className="mb-2">{t("tokenHint")}</p>
              <CopyField value={token} label={t("tokenLabel")} />
            </Notice>
          ) : (
            <FormStatus state={state} />
          )}
          {Array.from(selected).map((scope) => (
            <input key={scope} type="hidden" name="scopes" value={scope} />
          ))}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field name="name" label={t("name")} error={nameError}>
              <Input
                {...fieldAria("name", nameError)}
                maxLength={64}
                placeholder={t("namePlaceholder")}
                required
              />
            </Field>
            <Field name="expiry" label={t("expiry")}>
              <Select name="expiry" defaultValue="never">
                <SelectTrigger id="expiry">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EXPIRY_CHOICES.map((choice) => (
                    <SelectItem key={choice} value={choice}>
                      {t(`expiryOptions.${choice}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field
              name="allowedIps"
              label={t("allowedIps")}
              hint={t("allowedIpsHint")}
              error={ipsError}
              className="sm:col-span-2"
            >
              <Textarea
                {...fieldAria("allowedIps", ipsError, true)}
                rows={2}
                spellCheck={false}
                autoComplete="off"
                className="data text-xs"
                placeholder="203.0.113.10, 198.51.100.0/24"
              />
            </Field>
          </div>
          <div className="grid gap-2">
            <p className="text-sm font-medium text-fg">{t("scopes")}</p>
            <p className="text-xs text-fg-faint">{t("scopesHint")}</p>
            {scopesError ? (
              <p className="text-xs text-negative" role="alert">
                {scopesError}
              </p>
            ) : null}
          </div>
          <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
            {sections.map((section) => (
              <ScopeFieldset
                key={section.id}
                section={section}
                selected={selected}
                onChange={change}
                selectAllLabel={t("selectGroup", { group: section.label })}
              />
            ))}
          </div>
        </CardContent>
        <CardFooter>
          <SubmitButton>{t("create")}</SubmitButton>
        </CardFooter>
      </ActionForm>
    </Card>
  );
}
