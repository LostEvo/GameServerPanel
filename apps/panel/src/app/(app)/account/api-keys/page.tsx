import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { KeySquareIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireUser } from "@/server/auth/guards";
import { requestTime } from "@/server/request";
import { API_KEYS_PER_USER, listApiKeys } from "@/server/services/api-keys";
import { ApiKeyForm } from "./api-key-form";
import { DeleteApiKeyButton } from "./delete-api-key-button";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("account");
  return { title: t("tabs.apiKeys") };
}

export default async function AccountApiKeysPage() {
  const current = await requireUser();
  const [t, tc, format, keys] = await Promise.all([
    getTranslations("account.apiKeys"),
    getTranslations("common"),
    getFormatter(),
    listApiKeys(current.user.id),
  ]);
  const now = requestTime();
  return (
    <div className="grid gap-5">
      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("title")}</CardTitle>
            <CardDescription>
              {t("description", { count: keys.length, max: API_KEYS_PER_USER })}
            </CardDescription>
          </div>
        </CardHeader>
        {keys.length === 0 ? (
          <EmptyState icon={KeySquareIcon} title={t("emptyTitle")} description={t("emptyDescription")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("name")}</TableHead>
                <TableHead className="text-right">{t("scopes")}</TableHead>
                <TableHead>{t("lastUsed")}</TableHead>
                <TableHead>{t("expiry")}</TableHead>
                <TableHead className="w-0">
                  <span className="sr-only">{tc("actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {keys.map((key) => {
                const expired = key.expiresAt !== null && key.expiresAt.getTime() <= now;
                return (
                  <TableRow key={key.id}>
                    <TableCell>
                      <div className="flex flex-col">
                        <span className="text-fg">{key.name}</span>
                        <span className="data text-xs text-fg-faint">
                          {key.prefix}
                          {key.allowedIps.length > 0
                            ? ` · ${t("ipCount", { count: key.allowedIps.length })}`
                            : ""}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="data text-right text-fg-muted">{key.scopes.length}</TableCell>
                    <TableCell className="text-fg-muted">
                      {key.lastUsedAt ? format.relativeTime(key.lastUsedAt, now) : t("never")}
                    </TableCell>
                    <TableCell className="text-fg-muted">
                      {expired ? (
                        <Badge tone="negative">{t("expired")}</Badge>
                      ) : key.expiresAt ? (
                        format.dateTime(key.expiresAt, { dateStyle: "medium" })
                      ) : (
                        t("expiryOptions.never")
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <DeleteApiKeyButton keyId={key.id} name={key.name} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>
      {keys.length < API_KEYS_PER_USER ? <ApiKeyForm adminPermissions={current.adminPermissions} /> : null}
    </div>
  );
}
