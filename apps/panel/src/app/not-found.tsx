import Link from "next/link";
import { CompassIcon } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

export default async function NotFound() {
  const [t, tc] = await Promise.all([getTranslations("errors"), getTranslations("common")]);
  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      <EmptyState
        icon={CompassIcon}
        title={t("notFoundTitle")}
        description={t("notFoundDescription")}
        action={
          <Button asChild variant="secondary">
            <Link href="/">{tc("backToStart")}</Link>
          </Button>
        }
      />
    </div>
  );
}
