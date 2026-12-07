"use client";

import { useTranslations } from "next-intl";
import { Field, fieldAria } from "@/components/form/field";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { variableFieldName } from "@/lib/server-form";

export interface VariableFieldValue {
  envName: string;
  name: string;
  description: string | null;
  rules: string;
  value: string;
  editable: boolean;
}

/** Eingabefelder für Egg-Variablen; Namen und Fehler folgen "variables.<ENV>". */
export function VariableFields({
  variables,
  errors,
  showRules,
}: {
  variables: VariableFieldValue[];
  errors: (name: string) => string | undefined;
  /** Admins sehen Variablenname und Regeln */
  showRules: boolean;
}) {
  const t = useTranslations("servers.startup");
  const ta = useTranslations("admin.servers.form");
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {variables.map((variable) => {
        const name = variableFieldName(variable.envName);
        const error = errors(name);
        const hint = showRules
          ? ta("envHint", { env: variable.envName, rules: variable.rules || "–" })
          : (variable.description ?? undefined);
        return (
          <Field
            key={variable.envName}
            name={name}
            error={error}
            hint={hint}
            label={
              <span className="flex items-center gap-2">
                {variable.name}
                {variable.editable ? null : <Badge>{t("readOnly")}</Badge>}
              </span>
            }
          >
            <Input
              {...fieldAria(name, error, hint !== undefined)}
              defaultValue={variable.value}
              readOnly={!variable.editable}
              maxLength={4096}
              autoComplete="off"
              spellCheck={false}
              className="data"
            />
          </Field>
        );
      })}
    </div>
  );
}
