"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { CodeBlock } from "@/components/ui/code-block";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { idleState, type ActionState } from "@/lib/action-state";
import { readPelicanAction } from "./actions";

const HASH_QUERY = "SELECT email, password FROM users;";

/** Zugangsdaten zu Pelican; der API-Schlüssel wird nur für das Auslesen benutzt und nicht gespeichert. */
export function NewImportForm() {
  const t = useTranslations("admin.import.form");
  const [state, action] = useActionState<ActionState, FormData>(readPelicanAction, idleState);
  const err = (name: string) => fieldError(state, name);
  return (
    <Card>
      <ActionForm action={action}>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("title")}</CardTitle>
            <CardDescription>{t("description")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <FormStatus state={state} className="sm:col-span-2" />
          <Field name="url" label={t("url")} hint={t("urlHint")} error={err("url")}>
            <Input
              {...fieldAria("url", err("url"), true)}
              type="url"
              placeholder="https://panel.example.com"
              autoComplete="off"
              required
            />
          </Field>
          <Field name="apiKey" label={t("apiKey")} hint={t("apiKeyHint")} error={err("apiKey")}>
            <Input
              {...fieldAria("apiKey", err("apiKey"), true)}
              type="password"
              placeholder="papp_…"
              autoComplete="off"
              spellCheck={false}
              required
            />
          </Field>
          <Field
            name="passwordHashes"
            label={t("passwordHashes")}
            hint={t("passwordHashesHint")}
            error={err("passwordHashes")}
            className="sm:col-span-2"
          >
            <Textarea
              {...fieldAria("passwordHashes", err("passwordHashes"), true)}
              className="font-mono text-xs"
              rows={5}
              spellCheck={false}
              autoComplete="off"
              placeholder={"alice@example.com\t$2y$10$…"}
            />
          </Field>
          <div className="space-y-1.5 sm:col-span-2">
            <p className="text-xs text-fg-faint">{t("hashQuery")}</p>
            <CodeBlock code={HASH_QUERY} label={t("hashQueryLabel")} />
          </div>
        </CardContent>
        <CardFooter>
          <SubmitButton>{t("submit")}</SubmitButton>
        </CardFooter>
      </ActionForm>
    </Card>
  );
}
