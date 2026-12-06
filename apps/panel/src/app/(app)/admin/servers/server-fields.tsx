"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { formatAddress } from "@gsp/shared";
import { Field, fieldAria } from "@/components/form/field";
import { ToggleRow } from "@/components/form/toggle-row";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export function FormSection({
  title,
  description,
  children,
  columns = true,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  columns?: boolean;
}) {
  return (
    <Card>
      <CardHeader>
        <div className="space-y-0.5">
          <CardTitle>{title}</CardTitle>
          {description ? <CardDescription>{description}</CardDescription> : null}
        </div>
      </CardHeader>
      <CardContent className={columns ? "grid gap-4 sm:grid-cols-2" : "grid gap-4"}>{children}</CardContent>
    </Card>
  );
}

export interface LimitValues {
  memory: number;
  swap: number;
  disk: number;
  io: number;
  cpu: number;
  threads: string | null;
  oomKiller: boolean;
  databaseLimit: number;
  allocationLimit: number;
  backupLimit: number;
  crashRestartEnabled: boolean;
  crashRestartMax: number;
}

export const DEFAULT_LIMITS: LimitValues = {
  memory: 2048,
  swap: 0,
  disk: 10_240,
  io: 500,
  cpu: 200,
  threads: null,
  oomKiller: true,
  databaseLimit: 0,
  allocationLimit: 0,
  backupLimit: 0,
  crashRestartEnabled: true,
  crashRestartMax: 3,
};

/** Felder für Ressourcen, weitere Limits und Neustart nach Absturz. */
export function LimitFields({
  values,
  errors,
}: {
  values: LimitValues;
  errors: (name: string) => string | undefined;
}) {
  const t = useTranslations("admin.servers.form");
  const number = (name: keyof LimitValues, props: { min: number; max: number }, hint?: string) => (
    <Field name={name} label={t(name as "memory")} hint={hint} error={errors(name)}>
      <Input
        {...fieldAria(name, errors(name), hint !== undefined)}
        type="number"
        inputMode="numeric"
        defaultValue={String(values[name])}
        required
        {...props}
      />
    </Field>
  );
  return (
    <>
      <FormSection title={t("limits")} description={t("limitsDescription")}>
        {number("memory", { min: 0, max: 16_777_216 })}
        {number("swap", { min: -1, max: 16_777_216 }, t("swapHint"))}
        {number("disk", { min: 0, max: 16_777_216 })}
        {number("cpu", { min: 0, max: 100_000 }, t("cpuHint"))}
        {number("io", { min: 10, max: 1000 }, t("ioHint"))}
        <Field name="threads" label={t("threads")} hint={t("threadsHint")} error={errors("threads")}>
          <Input
            {...fieldAria("threads", errors("threads"), true)}
            defaultValue={values.threads ?? ""}
            placeholder="0-3"
            maxLength={64}
            autoComplete="off"
          />
        </Field>
        <div className="divide-y divide-line sm:col-span-2">
          <ToggleRow
            name="oomKiller"
            label={t("oomKiller")}
            description={t("oomKillerHint")}
            defaultChecked={values.oomKiller}
          />
          <ToggleRow
            name="crashRestartEnabled"
            label={t("crashRestart")}
            description={t("crashRestartHint")}
            defaultChecked={values.crashRestartEnabled}
          />
        </div>
        {number("crashRestartMax", { min: 0, max: 20 })}
      </FormSection>
      <FormSection title={t("featureLimits")} description={t("featureLimitsDescription")}>
        {number("databaseLimit", { min: 0, max: 1000 })}
        {number("backupLimit", { min: 0, max: 1000 })}
        {number("allocationLimit", { min: 0, max: 1000 })}
      </FormSection>
    </>
  );
}

export interface AllocationOption {
  id: string;
  ip: string;
  ipAlias: string | null;
  port: number;
}

export function allocationLabel(allocation: AllocationOption): string {
  const address = formatAddress(allocation.ip, allocation.port);
  return allocation.ipAlias ? `${allocation.ipAlias} (${address})` : address;
}

/** Haupt-Allocation als Auswahl und weitere als Checkboxen. */
export function AllocationFields({
  allocations,
  primaryId,
  additionalIds,
  errors,
}: {
  allocations: AllocationOption[];
  primaryId: string;
  additionalIds: string[];
  errors: (name: string) => string | undefined;
}) {
  const t = useTranslations("admin.servers.form");
  const [primary, setPrimary] = useState(primaryId);
  if (allocations.length === 0) {
    return <p className="text-sm text-fg-muted sm:col-span-2">{t("noAllocations")}</p>;
  }
  const others = allocations.filter((allocation) => allocation.id !== primary);
  return (
    <>
      <Field
        name="allocationId"
        label={t("allocation")}
        hint={t("allocationHint")}
        error={errors("allocationId")}
        className="sm:col-span-2"
      >
        <Select name="allocationId" value={primary} onValueChange={setPrimary} required>
          <SelectTrigger
            id="allocationId"
            aria-invalid={errors("allocationId") ? true : undefined}
            aria-describedby={errors("allocationId") ? "allocationId-error" : "allocationId-hint"}
          >
            <SelectValue placeholder={t("chooseAllocation")} />
          </SelectTrigger>
          <SelectContent>
            {allocations.map((allocation) => (
              <SelectItem key={allocation.id} value={allocation.id}>
                <span className="data">{allocationLabel(allocation)}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      {others.length > 0 ? (
        <fieldset className="space-y-2 sm:col-span-2">
          <legend className="text-sm font-medium text-fg">{t("additionalAllocations")}</legend>
          <p className="text-xs text-fg-faint">{t("additionalAllocationsHint")}</p>
          <div className="grid max-h-56 gap-2 overflow-y-auto rounded-md border border-line bg-sunken p-3 sm:grid-cols-2 lg:grid-cols-3">
            {others.map((allocation) => (
              <div key={allocation.id} className="flex items-center gap-2">
                <Checkbox
                  id={`allocation-${allocation.id}`}
                  name="additionalAllocationIds"
                  value={allocation.id}
                  defaultChecked={additionalIds.includes(allocation.id)}
                />
                <Label htmlFor={`allocation-${allocation.id}`} className="data text-xs font-normal">
                  {allocationLabel(allocation)}
                </Label>
              </div>
            ))}
          </div>
        </fieldset>
      ) : null}
    </>
  );
}
