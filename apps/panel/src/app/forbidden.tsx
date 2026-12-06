import Link from "next/link";
import { ShieldAlertIcon } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

export default async function Forbidden() {
  const [t, tc] = await Promise.all([getTranslations("errors"), getTranslations("common")]);
  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      <EmptyState
        icon={ShieldAlertIcon}
        title={t("forbiddenTitle")}
        description={t("forbiddenDescription")}
        action={
          <Button asChild variant="secondary">
            <Link href="/">{tc("backToStart")}</Link>
          </Button>
        }
      />
    </div>
  );
}
