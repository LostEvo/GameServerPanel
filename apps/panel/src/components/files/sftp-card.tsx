import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ExternalLinkIcon, KeyRoundIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CopyField } from "@/components/ui/copy-field";

/**
 * Zugangsdaten für SFTP: Adresse der Node, Benutzername "<name>.<shortId>", Passwort wie im Panel.
 * "Verbinden" öffnet einen sftp://-Link mit Benutzername; das SFTP-Programm (WinSCP, Cyberduck,
 * FileZilla, Dateimanager unter Linux/macOS) fragt dann nur noch nach dem Passwort.
 */
export async function SftpCard({ host, port, username }: { host: string; port: number; username: string }) {
  const t = await getTranslations("servers.files.sftp");
  const hostPart = `${host.includes(":") ? `[${host}]` : host}:${port}`;
  const address = `sftp://${hostPart}`;
  const connectUrl = `sftp://${encodeURIComponent(username)}@${hostPart}/`;
  return (
    <Card>
      <CardHeader>
        <div className="space-y-0.5">
          <CardTitle>{t("title")}</CardTitle>
          <CardDescription>{t("description")}</CardDescription>
        </div>
        <Button asChild size="sm">
          <a href={connectUrl} title={t("connectHint", { port })}>
            <ExternalLinkIcon aria-hidden />
            {t("connect")}
          </a>
        </Button>
      </CardHeader>
      <CardContent className="grid gap-3 md:grid-cols-2">
        <div className="grid gap-1.5">
          <span className="text-xs text-fg-muted">{t("address")}</span>
          <CopyField label={t("address")} value={address} />
        </div>
        <div className="grid gap-1.5">
          <span className="text-xs text-fg-muted">{t("username")}</span>
          <CopyField label={t("username")} value={username} />
        </div>
        <p className="text-xs text-fg-faint md:col-span-2">{t("connectHint", { port })}</p>
        <p className="text-xs text-fg-faint md:col-span-2">
          {t.rich("passwordHint", {
            keys: (chunks) => (
              <Link
                href="/account/ssh-keys"
                className="inline-flex items-center gap-1 text-accent hover:underline"
              >
                <KeyRoundIcon className="size-3" aria-hidden />
                {chunks}
              </Link>
            ),
          })}
        </p>
      </CardContent>
    </Card>
  );
}
