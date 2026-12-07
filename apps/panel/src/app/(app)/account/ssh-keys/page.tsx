import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { KeyRoundIcon } from "lucide-react";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireUser } from "@/server/auth/guards";
import { listSshKeys, SSH_KEYS_PER_USER } from "@/server/services/ssh-keys";
import { DeleteSshKeyButton } from "./ssh-key-buttons";
import { SshKeyForm } from "./ssh-key-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("account");
  return { title: t("tabs.sshKeys") };
}

export default async function AccountSshKeysPage() {
  const current = await requireUser();
  const [t, tc, format, keys] = await Promise.all([
    getTranslations("account.sshKeys"),
    getTranslations("common"),
    getFormatter(),
    listSshKeys(current.user.id),
  ]);
  return (
    <div className="grid gap-5">
      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("title")}</CardTitle>
            <CardDescription>
              {t("description", { count: keys.length, max: SSH_KEYS_PER_USER })}
            </CardDescription>
          </div>
        </CardHeader>
        {keys.length === 0 ? (
          <EmptyState icon={KeyRoundIcon} title={t("emptyTitle")} description={t("emptyDescription")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("name")}</TableHead>
                <TableHead>{t("fingerprint")}</TableHead>
                <TableHead>{t("added")}</TableHead>
                <TableHead className="w-0">
                  <span className="sr-only">{tc("actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {keys.map((key) => (
                <TableRow key={key.id}>
                  <TableCell>
                    <div className="flex flex-col">
                      <span className="text-fg">{key.name}</span>
                      <span className="data text-xs text-fg-faint">{key.type}</span>
                    </div>
                  </TableCell>
                  <TableCell className="data text-xs break-all text-fg-muted">{key.fingerprint}</TableCell>
                  <TableCell className="text-fg-muted">
                    {format.dateTime(key.createdAt, { dateStyle: "medium" })}
                  </TableCell>
                  <TableCell className="text-right">
                    <DeleteSshKeyButton keyId={key.id} name={key.name} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
      {keys.length < SSH_KEYS_PER_USER ? <SshKeyForm /> : null}
    </div>
  );
}
