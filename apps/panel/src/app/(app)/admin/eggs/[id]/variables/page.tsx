import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { EyeOffIcon, LockIcon, PlusIcon, VariableIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { hasAdminPermission, requireAdminPermission } from "@/server/auth/guards";
import { getEgg } from "@/server/services/eggs";
import { VariableActions } from "./variable-actions";
import { VariableDialog } from "./variable-dialog";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.eggs.tabs");
  return { title: t("variables") };
}

export default async function EggVariablesPage({ params }: { params: Promise<{ id: string }> }) {
  const current = await requireAdminPermission("eggs.read");
  const { id } = await params;
  const [egg, t, tc] = await Promise.all([
    getEgg(id),
    getTranslations("admin.eggs.variables"),
    getTranslations("common"),
  ]);
  if (!egg) {
    notFound();
  }
  const canManage = hasAdminPermission(current, "eggs.manage");
  return (
    <Card>
      <CardHeader>
        <div className="space-y-0.5">
          <CardTitle>{t("title")}</CardTitle>
          <CardDescription>{t("intro")}</CardDescription>
        </div>
        {canManage ? (
          <VariableDialog
            eggId={egg.id}
            variable={null}
            trigger={
              <Button variant="primary" size="sm">
                <PlusIcon />
                {t("new")}
              </Button>
            }
          />
        ) : null}
      </CardHeader>
      {egg.variables.length === 0 ? (
        <EmptyState icon={VariableIcon} title={t("empty")} description={t("emptyDescription")} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("name")}</TableHead>
              <TableHead>{t("envName")}</TableHead>
              <TableHead className="hidden lg:table-cell">{t("defaultValue")}</TableHead>
              <TableHead className="hidden md:table-cell">{t("rules")}</TableHead>
              {canManage ? (
                <TableHead className="w-0">
                  <span className="sr-only">{tc("actions")}</span>
                </TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {egg.variables.map((variable) => (
              <TableRow key={variable.id}>
                <TableCell>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-fg">{variable.name}</span>
                    {variable.userViewable ? null : (
                      <Badge>
                        <EyeOffIcon aria-hidden />
                        {t("hidden")}
                      </Badge>
                    )}
                    {variable.userViewable && !variable.userEditable ? (
                      <Badge>
                        <LockIcon aria-hidden />
                        {t("readOnly")}
                      </Badge>
                    ) : null}
                  </div>
                  {variable.description ? (
                    <p className="mt-0.5 line-clamp-2 text-xs text-fg-faint">{variable.description}</p>
                  ) : null}
                </TableCell>
                <TableCell className="data text-fg-muted">{variable.envName}</TableCell>
                <TableCell className="data hidden max-w-48 truncate text-fg-muted lg:table-cell">
                  {variable.defaultValue === "" ? "–" : variable.defaultValue}
                </TableCell>
                <TableCell className="data hidden max-w-64 truncate text-xs text-fg-faint md:table-cell">
                  {variable.rules || "–"}
                </TableCell>
                {canManage ? (
                  <TableCell>
                    <VariableActions
                      eggId={egg.id}
                      variable={{
                        id: variable.id,
                        name: variable.name,
                        description: variable.description ?? "",
                        envName: variable.envName,
                        defaultValue: variable.defaultValue,
                        userViewable: variable.userViewable,
                        userEditable: variable.userEditable,
                        rules: variable.rules,
                        sort: variable.sort,
                      }}
                    />
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}
