"use client";

import Link from "next/link";
import { useActionState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { ToggleRow } from "@/components/form/toggle-row";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { idleState } from "@/lib/action-state";
import { createNodeAction, updateNodeAction } from "./actions";
import type { NodeFormValues } from "./node-form-values";

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <div className="space-y-0.5">
          <CardTitle>{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">{children}</CardContent>
    </Card>
  );
}

/** Bei neuen Nodes leer lassen, damit die echte Größe des Hosts bewusst eingetragen wird. */
const EMPTY_WHEN_NEW = new Set<keyof NodeFormValues>(["memory", "disk"]);

export function NodeForm({
  values,
  locations,
}: {
  values: NodeFormValues;
  locations: { id: string; short: string }[];
}) {
  const t = useTranslations("admin.nodes.form");
  const tc = useTranslations("common");
  const [state, action] = useActionState(values.id ? updateNodeAction : createNodeAction, idleState);
  const err = (name: string) => fieldError(state, name);
  const number = (name: keyof NodeFormValues, props: { min: number; max: number }) => (
    <Input
      {...fieldAria(name, err(name), true)}
      type="number"
      inputMode="numeric"
      defaultValue={EMPTY_WHEN_NEW.has(name) && values.id === null ? undefined : String(values[name])}
      required
      {...props}
    />
  );

  return (
    <ActionForm action={action} className="grid gap-5">
      {values.id ? <input type="hidden" name="id" value={values.id} /> : null}
      <FormStatus state={state} />
      <Section title={t("general")} description={t("generalDescription")}>
        <Field name="name" label={t("name")} error={err("name")}>
          <Input {...fieldAria("name", err("name"))} defaultValue={values.name} maxLength={64} required />
        </Field>
        <Field name="locationId" label={t("location")} error={err("locationId")}>
          <Select name="locationId" defaultValue={values.locationId}>
            <SelectTrigger id="locationId" aria-invalid={err("locationId") ? true : undefined}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {locations.map((location) => (
                <SelectItem key={location.id} value={location.id}>
                  {location.short}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field
          name="description"
          label={t("description")}
          error={err("description")}
          className="sm:col-span-2"
        >
          <Textarea
            {...fieldAria("description", err("description"))}
            defaultValue={values.description}
            maxLength={255}
            rows={2}
          />
        </Field>
        <div className="divide-y divide-line sm:col-span-2">
          <ToggleRow
            name="public"
            label={t("public")}
            description={t("publicHint")}
            defaultChecked={values.public}
          />
          <ToggleRow
            name="maintenance"
            label={t("maintenance")}
            description={t("maintenanceHint")}
            defaultChecked={values.maintenance}
          />
        </div>
      </Section>

      <Section title={t("connection")} description={t("connectionDescription")}>
        <Field
          name="fqdn"
          label={t("fqdn")}
          hint={t("fqdnHint")}
          error={err("fqdn")}
          className="sm:col-span-2"
        >
          <Input
            {...fieldAria("fqdn", err("fqdn"), true)}
            defaultValue={values.fqdn}
            placeholder="node1.lostevo.de"
            autoComplete="off"
            spellCheck={false}
            required
          />
        </Field>
        <Field name="scheme" label={t("scheme")} hint={t("schemeHint")}>
          <Select name="scheme" defaultValue={values.scheme}>
            <SelectTrigger id="scheme">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="https">HTTPS</SelectItem>
              <SelectItem value="http">HTTP</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field
            name="daemonPort"
            label={t("daemonPort")}
            hint={t("daemonPortHint")}
            error={err("daemonPort")}
          >
            {number("daemonPort", { min: 1, max: 65535 })}
          </Field>
          <Field name="sftpPort" label={t("sftpPort")} error={err("sftpPort")}>
            {number("sftpPort", { min: 1, max: 65535 })}
          </Field>
        </div>
        <div className="sm:col-span-2">
          <ToggleRow
            name="behindProxy"
            label={t("behindProxy")}
            description={t("behindProxyHint")}
            defaultChecked={values.behindProxy}
          />
        </div>
      </Section>

      <Section title={t("resources")} description={t("resourcesDescription")}>
        <Field name="memory" label={t("memory")} hint={t("mibHint")} error={err("memory")}>
          {number("memory", { min: 1, max: 16 * 1024 * 1024 })}
        </Field>
        <Field
          name="memoryOverallocate"
          label={t("memoryOverallocate")}
          hint={t("overallocateHint")}
          error={err("memoryOverallocate")}
        >
          {number("memoryOverallocate", { min: -100, max: 1000 })}
        </Field>
        <Field name="disk" label={t("disk")} hint={t("mibHint")} error={err("disk")}>
          {number("disk", { min: 1, max: 16 * 1024 * 1024 })}
        </Field>
        <Field
          name="diskOverallocate"
          label={t("diskOverallocate")}
          hint={t("overallocateHint")}
          error={err("diskOverallocate")}
        >
          {number("diskOverallocate", { min: -100, max: 1000 })}
        </Field>
        <Field
          name="uploadSizeMb"
          label={t("uploadSize")}
          hint={t("uploadSizeHint")}
          error={err("uploadSizeMb")}
        >
          {number("uploadSizeMb", { min: 1, max: 102400 })}
        </Field>
      </Section>

      <div className="flex justify-end gap-2">
        <Link
          href={values.id ? `/admin/nodes/${values.id}` : "/admin/nodes"}
          className={buttonVariants({ variant: "ghost" })}
        >
          {tc("cancel")}
        </Link>
        <SubmitButton>{values.id ? tc("save") : t("create")}</SubmitButton>
      </div>
    </ActionForm>
  );
}
