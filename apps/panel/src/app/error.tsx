"use client";

import { useEffect } from "react";
import { TriangleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations("errors");
  const tc = useTranslations("common");

  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      <EmptyState
        icon={TriangleAlertIcon}
        title={t("genericTitle")}
        description={
          <>
            {t("genericDescription")}
            {error.digest ? (
              <span className="data mt-2 block text-xs">{t("reference", { digest: error.digest })}</span>
            ) : null}
          </>
        }
        action={
          <Button variant="secondary" onClick={reset}>
            {tc("retry")}
          </Button>
        }
      />
    </div>
  );
}
