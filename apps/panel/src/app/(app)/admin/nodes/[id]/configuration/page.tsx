import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { KeyRoundIcon } from "lucide-react";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { CodeBlock } from "@/components/ui/code-block";
import { Notice } from "@/components/ui/notice";
import { requireAdminPermission } from "@/server/auth/guards";
import { NODE_CONFIG_PATH } from "@/server/services/node-config";
import { getNode, nodeConfigFor } from "@/server/services/nodes";
import { resetNodeTokenAction } from "../../actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.nodes.config");
  return { title: t("title") };
}

export default async function NodeConfigurationPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string }>;
}) {
  await requireAdminPermission("nodes.manage");
  const [{ id }, { created }] = await Promise.all([params, searchParams]);
  const node = await getNode(id);
  if (!node) {
    notFound();
  }
  const [t, tc] = await Promise.all([getTranslations("admin.nodes.config"), getTranslations("common")]);
  return (
    <div className="grid gap-5">
      {created ? (
        <Notice tone="positive" title={t("createdTitle")}>
          {t("createdDescription")}
        </Notice>
      ) : null}
      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("title")}</CardTitle>
            <CardDescription>{t("description", { path: NODE_CONFIG_PATH })}</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4">
          <CodeBlock code={nodeConfigFor(node)} label={NODE_CONFIG_PATH} />
          <Notice tone="warning" title={t("secretTitle")}>
            {t("secretDescription")}
          </Notice>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("resetTitle")}</CardTitle>
            <CardDescription>{t("resetDescription")}</CardDescription>
          </div>
        </CardHeader>
        <CardFooter className="justify-start">
          <ConfirmAction
            action={resetNodeTokenAction}
            hidden={{ id: node.id }}
            title={t("resetTitle")}
            description={t("resetConfirm")}
            confirmLabel={t("reset")}
            cancelLabel={tc("cancel")}
            destructive
            trigger={
              <Button variant="danger" size="sm">
                <KeyRoundIcon />
                {t("reset")}
              </Button>
            }
          />
        </CardFooter>
      </Card>
    </div>
  );
}
