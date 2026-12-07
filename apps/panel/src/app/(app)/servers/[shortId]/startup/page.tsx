import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { CodeBlock } from "@/components/ui/code-block";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DescriptionList } from "@/components/ui/description-list";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { effectiveVariables, getServerDetail } from "@/server/services/servers";
import { VariablesForm } from "./variables-form";

export default async function ServerStartupPage({ params }: { params: Promise<{ shortId: string }> }) {
  const { shortId } = await params;
  const access = await requireServerAccess(shortId);
  if (!canServer(access, "startup.read")) {
    notFound();
  }
  const [t, server] = await Promise.all([
    getTranslations("servers.startup"),
    getServerDetail(access.server.id),
  ]);
  if (!server) {
    notFound();
  }
  const canEdit = canServer(access, "startup.update");
  const seeAll = access.role === "admin";
  const variables = effectiveVariables(server)
    .filter((variable) => seeAll || variable.userViewable)
    .map((variable) => ({
      envName: variable.envName,
      name: variable.name,
      description: variable.description,
      rules: variable.rules,
      value: variable.value,
      editable: canEdit && (seeAll || variable.userEditable),
    }));

  return (
    <div className="grid gap-5">
      <Card>
        <CardHeader>
          <CardTitle>{t("command")}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2">
          <CodeBlock code={server.startup} label={t("command")} />
          <p className="text-xs text-fg-faint">{t("commandHint", { placeholder: "{{SERVER_MEMORY}}" })}</p>
        </CardContent>
        <DescriptionList
          items={[{ key: "image", label: t("image"), value: <span className="data">{server.image}</span> }]}
        />
      </Card>
      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("variables")}</CardTitle>
            <CardDescription>{t("variablesDescription")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          {variables.length === 0 ? (
            <p className="text-sm text-fg-muted">{t("noVariables")}</p>
          ) : (
            <VariablesForm shortId={server.shortId} variables={variables} canEdit={canEdit} />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
