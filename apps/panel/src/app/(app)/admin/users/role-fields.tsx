"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Field } from "@/components/form/field";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";

export interface RoleOption {
  id: string;
  name: string;
}

/**
 * Admin-Zugang eines Nutzers: Root-Admin oder Admin-Rolle. Nur Root-Admins dürfen das ändern;
 * für alle anderen werden die bisherigen Werte unverändert mitgeschickt.
 */
export function RoleFields({
  roles,
  editable,
  defaultRootAdmin,
  defaultRoleId,
}: {
  roles: RoleOption[];
  editable: boolean;
  defaultRootAdmin: boolean;
  defaultRoleId: string | null;
}) {
  const t = useTranslations("admin.users");
  const [rootAdmin, setRootAdmin] = useState(defaultRootAdmin);
  const [roleId, setRoleId] = useState(defaultRoleId ?? "none");

  return (
    <>
      <input type="hidden" name="rootAdmin" value={rootAdmin ? "true" : "false"} />
      <input type="hidden" name="adminRoleId" value={rootAdmin ? "none" : roleId} />
      <div className="flex items-start justify-between gap-4 rounded-md border border-line bg-sunken p-3.5 sm:col-span-2">
        <div className="space-y-0.5">
          <Label htmlFor="rootAdminSwitch">{t("rootAdmin")}</Label>
          <p className="text-xs text-fg-faint">{editable ? t("rootAdminHint") : t("rootOnlyHint")}</p>
        </div>
        <Switch
          id="rootAdminSwitch"
          checked={rootAdmin}
          onCheckedChange={setRootAdmin}
          disabled={!editable}
        />
      </div>
      <Field name="adminRoleIdSelect" label={t("role")} hint={rootAdmin ? t("roleRootHint") : t("roleHint")}>
        <Select
          value={rootAdmin ? "none" : roleId}
          onValueChange={setRoleId}
          disabled={!editable || rootAdmin}
        >
          <SelectTrigger id="adminRoleIdSelect">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">{t("noRole")}</SelectItem>
            {roles.map((role) => (
              <SelectItem key={role.id} value={role.id}>
                {role.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    </>
  );
}
