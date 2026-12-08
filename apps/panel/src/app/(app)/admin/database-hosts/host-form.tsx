"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { idleState } from "@/lib/action-state";
import { saveDatabaseHostAction } from "./actions";

export interface DatabaseHostFormValues {
  id: string | null;
  name: string;
  host: string;
  port: number;
  username: string;
  hasPassword: boolean;
  maxDatabases: number | null;
  nodeId: string | null;
}

export function DatabaseHostForm({
  values,
  nodes,
}: {
  values: DatabaseHostFormValues;
  nodes: { id: string; name: string }[];
}) {
  const t = useTranslations("admin.databaseHosts");
  const [state, action] = useActionState(saveDatabaseHostAction, idleState);
  const err = (name: string) => fieldError(state, name);
  return (
    <ActionForm action={action}>
      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("connection")}</CardTitle>
            <CardDescription>{t("connectionDescription")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4">
          {values.id ? <input type="hidden" name="id" value={values.id} /> : null}
          <FormStatus state={state} />
          <Field name="name" label={t("name")} hint={t("nameHint")} error={err("name")}>
            <Input
              {...fieldAria("name", err("name"), true)}
              defaultValue={values.name}
              maxLength={64}
              required
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-[1fr_140px]">
            <Field name="host" label={t("host")} hint={t("hostHint")} error={err("host")}>
              <Input
                {...fieldAria("host", err("host"), true)}
                defaultValue={values.host}
                maxLength={191}
                autoComplete="off"
                spellCheck={false}
                required
              />
            </Field>
            <Field name="port" label={t("port")} error={err("port")}>
              <Input
                {...fieldAria("port", err("port"))}
                type="number"
                min={1}
                max={65535}
                defaultValue={values.port}
                required
              />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field name="username" label={t("username")} error={err("username")}>
              <Input
                {...fieldAria("username", err("username"))}
                defaultValue={values.username}
                maxLength={80}
                autoComplete="off"
                spellCheck={false}
                required
              />
            </Field>
            <Field
              name="password"
              label={t("password")}
              hint={values.hasPassword ? t("passwordKeep") : undefined}
              error={err("password")}
            >
              <Input
                {...fieldAria("password", err("password"), values.hasPassword)}
                type="password"
                autoComplete="new-password"
                maxLength={255}
                required={!values.hasPassword}
              />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              name="maxDatabases"
              label={t("maxDatabases")}
              hint={t("maxDatabasesHint")}
              error={err("maxDatabases")}
            >
              <Input
                {...fieldAria("maxDatabases", err("maxDatabases"), true)}
                type="number"
                min={0}
                max={100000}
                defaultValue={values.maxDatabases ?? ""}
              />
            </Field>
            <Field name="nodeId" label={t("node")} hint={t("nodeHint")} error={err("nodeId")}>
              <Select name="nodeId" defaultValue={values.nodeId ?? "none"}>
                <SelectTrigger id="nodeId">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{t("allNodes")}</SelectItem>
                  {nodes.map((node) => (
                    <SelectItem key={node.id} value={node.id}>
                      {node.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
        </CardContent>
        <CardFooter>
          <SubmitButton>{values.id ? t("save") : t("create")}</SubmitButton>
        </CardFooter>
      </Card>
    </ActionForm>
  );
}
