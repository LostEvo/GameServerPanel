"use client";

import { useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { fieldClass } from "./input";

/** Schreibgeschütztes Feld mit Kopierknopf, z. B. für Einmal-Links. */
export function CopyField({ value, label, className }: { value: string; label: string; className?: string }) {
  const t = useTranslations("common");
  const [copied, setCopied] = useState(false);
  return (
    <div className={cn("flex gap-2", className)}>
      <input
        readOnly
        value={value}
        aria-label={label}
        className={cn(fieldClass, "h-9 font-mono text-xs")}
        onFocus={(event) => {
          event.currentTarget.select();
        }}
      />
      <Button
        variant="secondary"
        size="icon"
        aria-label={copied ? t("copied") : t("copy")}
        onClick={() => {
          void navigator.clipboard.writeText(value).then(() => {
            setCopied(true);
            setTimeout(() => {
              setCopied(false);
            }, 2000);
          });
        }}
      >
        {copied ? <CheckIcon className="text-positive" /> : <CopyIcon />}
      </Button>
    </div>
  );
}
