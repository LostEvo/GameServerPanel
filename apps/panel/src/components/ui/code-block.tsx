"use client";

import { useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { Button } from "./button";

/** Mehrzeiliger Code (z. B. Konfigurationsdateien) mit Kopierknopf. */
export function CodeBlock({ code, label, className }: { code: string; label: string; className?: string }) {
  const t = useTranslations("common");
  const [copied, setCopied] = useState(false);
  return (
    <div className={cn("relative rounded-md border border-line bg-sunken", className)}>
      <Button
        variant="secondary"
        size="sm"
        className="absolute top-2 right-2"
        onClick={() => {
          void navigator.clipboard.writeText(code).then(() => {
            setCopied(true);
            setTimeout(() => {
              setCopied(false);
            }, 2000);
          });
        }}
      >
        {copied ? <CheckIcon className="text-positive" /> : <CopyIcon />}
        {copied ? t("copied") : t("copy")}
      </Button>
      <pre
        aria-label={label}
        tabIndex={0}
        className="data overflow-x-auto p-4 pr-28 text-xs leading-relaxed text-fg"
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}
