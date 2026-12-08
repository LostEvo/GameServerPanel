"use client";

import Link from "next/link";
import { useActionState, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { BACKUP_TARGET_TYPES, S3_PROVIDERS, type BackupTargetType } from "@gsp/shared";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { ToggleRow } from "@/components/form/toggle-row";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CopyField } from "@/components/ui/copy-field";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { idleState } from "@/lib/action-state";
import { saveBackupTargetAction } from "./actions";

export interface BackupTargetFormValues {
  id: string | null;
  name: string;
  type: BackupTargetType;
  isDefault: boolean;
  retentionCount: number | null;
  retentionDays: number | null;
  fields: Record<string, string>;
  /** Gesetzte Geheimnisse: leeres Feld heißt „unverändert lassen“ */
  secrets: Record<string, boolean | undefined>;
}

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

export function BackupTargetForm({
  values,
  redirectUri,
}: {
  values: BackupTargetFormValues;
  /** Rücksprung-Adresse für OAuth-Apps (bei Microsoft, Google und Dropbox einzutragen) */
  redirectUri: string;
}) {
  const t = useTranslations("admin.backupTargets.form");
  const tt = useTranslations("admin.backupTargets.types");
  const tc = useTranslations("common");
  const [state, action] = useActionState(saveBackupTargetAction, idleState);
  const [type, setType] = useState<BackupTargetType>(values.type);
  const err = (name: string) => fieldError(state, name);
  const value = (name: string, fallback = "") => values.fields[name] ?? fallback;
  const editing = values.id !== null;

  const text = (
    name: string,
    label: string,
    props: { hint?: string; placeholder?: string; required?: boolean } = {},
  ) => (
    <Field name={name} label={label} hint={props.hint} error={err(name)}>
      <Input
        {...fieldAria(name, err(name), Boolean(props.hint))}
        defaultValue={value(name)}
        placeholder={props.placeholder}
        autoComplete="off"
        spellCheck={false}
        required={props.required}
      />
    </Field>
  );
  const secret = (name: string, label: string, required: boolean) => {
    const stored = values.secrets[name] === true;
    return (
      <Field name={name} label={label} hint={stored ? t("secretStored") : undefined} error={err(name)}>
        <Input
          {...fieldAria(name, err(name), stored)}
          type="password"
          autoComplete="new-password"
          placeholder={stored ? "••••••••" : undefined}
          required={required && !stored}
        />
      </Field>
    );
  };
  const folder = (
    <Field name="folder" label={t("folder")} hint={t("folderHint")} error={err("folder")}>
      <Input
        {...fieldAria("folder", err("folder"), true)}
        defaultValue={value("folder", "gsp-backups")}
        autoComplete="off"
        spellCheck={false}
      />
    </Field>
  );

  return (
    <ActionForm action={action} className="grid gap-5">
      {values.id ? <input type="hidden" name="id" value={values.id} /> : null}
      <input type="hidden" name="type" value={type} />
      <FormStatus state={state} />
      <Section title={t("general")} description={t("generalDescription")}>
        <Field name="name" label={t("name")} error={err("name")}>
          <Input {...fieldAria("name", err("name"))} defaultValue={values.name} maxLength={64} required />
        </Field>
        <Field name="typeSelect" label={t("type")} hint={editing ? t("typeLocked") : undefined}>
          <Select value={type} onValueChange={(next) => setType(next as BackupTargetType)} disabled={editing}>
            <SelectTrigger id="typeSelect" aria-describedby={editing ? "typeSelect-hint" : undefined}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {BACKUP_TARGET_TYPES.map((option) => (
                <SelectItem key={option} value={option}>
                  {tt(option)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <div className="sm:col-span-2">
          <ToggleRow
            name="isDefault"
            label={t("isDefault")}
            description={values.isDefault ? t("isDefaultCurrent") : t("isDefaultHint")}
            defaultChecked={values.isDefault}
            disabled={values.isDefault}
          />
          {values.isDefault ? <input type="hidden" name="isDefault" value="on" /> : null}
        </div>
      </Section>

      {type === "local" ? (
        <Notice tone="info">{t("localHint")}</Notice>
      ) : (
        <Section title={t("access")} description={t(`accessDescription.${type}`)}>
          {type === "s3" ? (
            <>
              <Field name="provider" label={t("provider")} hint={t("providerHint")}>
                <Select name="provider" defaultValue={value("provider", "Other")}>
                  <SelectTrigger id="provider" aria-describedby="provider-hint">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {S3_PROVIDERS.map((provider) => (
                      <SelectItem key={provider} value={provider}>
                        {provider === "Other" ? t("providerOther") : provider}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              {text("endpoint", t("endpoint"), {
                hint: t("endpointHint"),
                placeholder: "https://fsn1.your-objectstorage.com",
              })}
              {text("region", t("region"), { hint: t("regionHint"), placeholder: "eu-central-1" })}
              {text("bucket", t("bucket"), { required: true })}
              {folder}
              <div />
              {text("accessKeyId", t("accessKeyId"), { required: true })}
              {secret("secretAccessKey", t("secretAccessKey"), true)}
            </>
          ) : null}
          {type === "sftp" ? (
            <>
              {text("host", t("host"), { required: true, placeholder: "u12345.your-storagebox.de" })}
              <Field name="port" label={t("port")} error={err("port")}>
                <Input
                  {...fieldAria("port", err("port"))}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={65535}
                  defaultValue={value("port", "22")}
                  required
                />
              </Field>
              {text("user", t("user"), { required: true })}
              {secret("password", t("password"), false)}
              <Field
                name="privateKey"
                label={t("privateKey")}
                hint={values.secrets.privateKey ? t("secretStored") : t("privateKeyHint")}
                error={err("privateKey")}
                className="sm:col-span-2"
              >
                <Textarea
                  {...fieldAria("privateKey", err("privateKey"), true)}
                  rows={4}
                  spellCheck={false}
                  className="font-mono text-xs"
                  placeholder={values.secrets.privateKey ? "••••••••" : "-----BEGIN OPENSSH PRIVATE KEY-----"}
                />
              </Field>
              {folder}
              <Notice tone="warning" className="sm:col-span-2">
                {t("sftpHostKey")}
              </Notice>
            </>
          ) : null}
          {type === "onedrive" || type === "gdrive" || type === "dropbox" ? (
            <>
              <div className="sm:col-span-2">
                <CopyField value={redirectUri} label={t("redirectUri")} />
                <p className="mt-1.5 text-xs text-fg-faint">{t("redirectUriHint")}</p>
              </div>
              {text("clientId", t(`clientId.${type}`), { required: true })}
              {secret("clientSecret", t(`clientSecret.${type}`), type !== "dropbox")}
              {folder}
              <p className="self-end text-xs text-fg-faint sm:col-span-2">
                {editing ? t("oauthEditHint") : t("oauthNewHint")}
              </p>
            </>
          ) : null}
        </Section>
      )}

      <Section title={t("retention")} description={t("retentionDescription")}>
        <Field
          name="retentionCount"
          label={t("retentionCount")}
          hint={t("retentionCountHint")}
          error={err("retentionCount")}
        >
          <Input
            {...fieldAria("retentionCount", err("retentionCount"), true)}
            type="number"
            inputMode="numeric"
            min={1}
            max={1000}
            defaultValue={values.retentionCount ?? ""}
          />
        </Field>
        <Field
          name="retentionDays"
          label={t("retentionDays")}
          hint={t("retentionDaysHint")}
          error={err("retentionDays")}
        >
          <Input
            {...fieldAria("retentionDays", err("retentionDays"), true)}
            type="number"
            inputMode="numeric"
            min={1}
            max={3650}
            defaultValue={values.retentionDays ?? ""}
          />
        </Field>
      </Section>

      <div className="flex justify-end gap-2">
        <Link href="/admin/backup-targets" className={buttonVariants({ variant: "ghost" })}>
          {tc("cancel")}
        </Link>
        <SubmitButton>{editing ? tc("save") : t("create")}</SubmitButton>
      </div>
    </ActionForm>
  );
}
