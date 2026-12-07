"use client";

import { useTranslations } from "next-intl";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** Zusätzliche Felder im Lösch-Dialog: Name zur Bestätigung und Löschen ohne Node. */
export function DeleteFields() {
  const t = useTranslations("admin.servers.manage");
  return (
    <div className="grid gap-3">
      <div className="space-y-1.5">
        <Label htmlFor="confirmName">{t("deleteName")}</Label>
        <Input id="confirmName" name="confirmName" autoComplete="off" required />
      </div>
      <div className="flex items-start gap-2">
        <Checkbox id="force" name="force" className="mt-0.5" />
        <div className="space-y-0.5">
          <Label htmlFor="force">{t("force")}</Label>
          <p className="text-xs text-fg-faint">{t("forceHint")}</p>
        </div>
      </div>
    </div>
  );
}
