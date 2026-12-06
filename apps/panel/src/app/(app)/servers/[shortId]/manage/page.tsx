import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { RefreshCwIcon } from "lucide-react";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { reinstallOwnServerAction } from "../../actions";

export default async function ServerManagePage({ params }: { params: Promise<{ shortId: string }> }) {
  const { shortId } = await params;
  const access = await requireServerAccess(shortId);
  if (!canServer(access, "settings.reinstall")) {
    notFound();
  }
  const [t, tc] = await Promise.all([getTranslations("servers.manage"), getTranslations("common")]);
  return (
    <Card>
      <CardHeader>
        <div className="space-y-0.5">
          <CardTitle>{t("reinstall")}</CardTitle>
          <CardDescription>{t("reinstallDescription")}</CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <ConfirmAction
          action={reinstallOwnServerAction}
          hidden={{ shortId: access.server.shortId }}
          trigger={
            <Button variant="danger">
              <RefreshCwIcon />
              {t("reinstall")}
            </Button>
          }
          title={t("reinstallConfirm")}
          description={t("reinstallDescription")}
          confirmLabel={t("reinstall")}
          cancelLabel={tc("cancel")}
          destructive
        />
      </CardContent>
    </Card>
  );
}
