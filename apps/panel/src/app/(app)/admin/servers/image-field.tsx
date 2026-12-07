"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Field, fieldAria } from "@/components/form/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const CUSTOM = "__custom__";

/** Docker-Image aus der Liste des Eggs oder frei eingegeben; der Wert geht als Feld "image" mit. */
export function ImageField({
  images,
  value,
  error,
}: {
  images: { label: string; image: string }[];
  value: string;
  error?: string;
}) {
  const t = useTranslations("admin.servers.form");
  const known = images.some((entry) => entry.image === value);
  const [choice, setChoice] = useState(known ? value : value ? CUSTOM : (images[0]?.image ?? CUSTOM));
  return (
    <Field name="image" label={t("image")} hint={t("imageHint")} error={error} className="sm:col-span-2">
      <div className="grid gap-2">
        <Select value={choice} onValueChange={setChoice}>
          <SelectTrigger id="imageChoice" aria-label={t("image")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {images.map((entry) => (
              <SelectItem key={entry.image} value={entry.image}>
                {entry.label} <span className="data text-fg-faint">{entry.image}</span>
              </SelectItem>
            ))}
            <SelectItem value={CUSTOM}>{t("customImage")}</SelectItem>
          </SelectContent>
        </Select>
        {choice === CUSTOM ? (
          <Input
            {...fieldAria("image", error, true)}
            defaultValue={known ? "" : value}
            placeholder="ghcr.io/pterodactyl/yolks:java_21"
            maxLength={191}
            autoComplete="off"
            spellCheck={false}
            className="data"
            required
          />
        ) : (
          <input type="hidden" name="image" value={choice} />
        )}
      </div>
    </Field>
  );
}
