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
import { offeredDaemonVersion } from "@/server/services/updates";
import { resetNodeTokenAction } from "../../actions";
import { InstallCommand } from "./install-command";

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
  const [t, ti, tc, daemonVersion] = await Promise.all([
    getTranslations("admin.nodes.config"),
    getTranslations("admin.nodes.install"),
    getTranslations("common"),
    offeredDaemonVersion(),
  ]);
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
            <CardTitle>{ti("title")}</CardTitle>
            <CardDescription>{ti("description")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4">
          <ol className="grid list-decimal gap-1 pl-5 text-sm text-fg-muted">
            <li>{ti("step1")}</li>
            <li>{ti("step2")}</li>
            <li>{ti("step3")}</li>
          </ol>
          {daemonVersion ? (
            <InstallCommand nodeId={node.id} />
          ) : (
            <Notice tone="warning" title={ti("noFilesTitle")}>
              {ti("noFilesDescription")}
            </Notice>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("manualTitle")}</CardTitle>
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
