"use client";

import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { VariableFields } from "@/components/servers/variable-fields";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { idleState } from "@/lib/action-state";
import { createServerAction } from "../actions";
import { ImageField } from "../image-field";
import {
  AllocationFields,
  DEFAULT_LIMITS,
  FormSection,
  LimitFields,
  type AllocationOption,
} from "../server-fields";

export interface CreateFormNode {
  id: string;
  name: string;
  maintenance: boolean;
  location: string;
  allocations: AllocationOption[];
}

export interface CreateFormEgg {
  id: string;
  name: string;
  nest: string;
  startup: string;
  images: { label: string; image: string }[];
  variables: {
    envName: string;
    name: string;
    description: string | null;
    defaultValue: string;
    rules: string;
  }[];
}

export function CreateServerForm({ nodes, eggs }: { nodes: CreateFormNode[]; eggs: CreateFormEgg[] }) {
  const t = useTranslations("admin.servers.form");
  const [state, action] = useActionState(createServerAction, idleState);
  const err = (name: string) => fieldError(state, name);
  const [nodeId, setNodeId] = useState(nodes.find((node) => !node.maintenance)?.id ?? nodes[0]?.id ?? "");
  const [eggId, setEggId] = useState(eggs[0]?.id ?? "");
  const node = nodes.find((entry) => entry.id === nodeId);
  const egg = eggs.find((entry) => entry.id === eggId);

  return (
    <ActionForm action={action} className="grid gap-5">
      <FormStatus state={state} />
      <FormSection title={t("general")} description={t("generalDescription")}>
        <Field name="name" label={t("name")} error={err("name")}>
          <Input {...fieldAria("name", err("name"))} maxLength={191} required />
        </Field>
        <Field name="owner" label={t("owner")} hint={t("ownerHint")} error={err("owner")}>
          <Input {...fieldAria("owner", err("owner"), true)} maxLength={191} autoComplete="off" required />
        </Field>
        <Field
          name="description"
          label={t("description")}
          error={err("description")}
          className="sm:col-span-2"
        >
          <Textarea {...fieldAria("description", err("description"))} maxLength={2000} rows={2} />
        </Field>
        <Field name="externalId" label={t("externalId")} hint={t("externalIdHint")} error={err("externalId")}>
          <Input {...fieldAria("externalId", err("externalId"), true)} maxLength={191} autoComplete="off" />
        </Field>
      </FormSection>

      <FormSection title={t("placement")} description={t("placementDescription")}>
        <Field name="nodeId" label={t("node")} error={err("nodeId")} className="sm:col-span-2">
          <Select name="nodeId" value={nodeId} onValueChange={setNodeId} required>
            <SelectTrigger id="nodeId" aria-invalid={err("nodeId") ? true : undefined}>
              <SelectValue placeholder={t("chooseNode")} />
            </SelectTrigger>
            <SelectContent>
              {nodes.map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  {entry.maintenance ? t("nodeMaintenance", { name: entry.name }) : entry.name}
                  <span className="text-fg-faint"> · {entry.location}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <AllocationFields
          key={nodeId}
          allocations={node?.allocations ?? []}
          primaryId={node?.allocations[0]?.id ?? ""}
          additionalIds={[]}
          errors={err}
        />
      </FormSection>

      <LimitFields values={DEFAULT_LIMITS} errors={err} />

      <FormSection title={t("software")} description={t("softwareDescription")}>
        <Field name="eggId" label={t("egg")} error={err("eggId")} className="sm:col-span-2">
          <Select name="eggId" value={eggId} onValueChange={setEggId} required>
            <SelectTrigger id="eggId" aria-invalid={err("eggId") ? true : undefined}>
              <SelectValue placeholder={t("chooseEgg")} />
            </SelectTrigger>
            <SelectContent>
              {eggs.map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  {entry.name}
                  <span className="text-fg-faint"> · {entry.nest}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {egg ? (
          <div key={egg.id} className="grid gap-4 sm:col-span-2 sm:grid-cols-2">
            <ImageField images={egg.images} value={egg.images[0]?.image ?? ""} error={err("image")} />
            <Field
              name="startup"
              label={t("startup")}
              hint={t("startupHint")}
              error={err("startup")}
              className="sm:col-span-2"
            >
              <Textarea
                {...fieldAria("startup", err("startup"), true)}
                defaultValue={egg.startup}
                maxLength={4096}
                rows={3}
                spellCheck={false}
                className="data"
                required
              />
            </Field>
          </div>
        ) : null}
      </FormSection>

      {egg ? (
        <FormSection title={t("variables")} description={t("variablesDescription")} columns={false}>
          {egg.variables.length === 0 ? (
            <p className="text-sm text-fg-muted">{t("noVariables")}</p>
          ) : (
            <VariableFields
              key={egg.id}
              variables={egg.variables.map((variable) => ({
                envName: variable.envName,
                name: variable.name,
                description: variable.description,
                rules: variable.rules,
                value: variable.defaultValue,
                editable: true,
              }))}
              errors={err}
              showRules
            />
          )}
        </FormSection>
      ) : null}

      <div>
        <SubmitButton disabled={!node || node.allocations.length === 0 || !egg}>{t("create")}</SubmitButton>
      </div>
    </ActionForm>
  );
}
