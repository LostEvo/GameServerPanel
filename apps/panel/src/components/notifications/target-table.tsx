import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { NotificationTargetView } from "@/server/services/notifications";

/** Liste der Discord-Ziele; `href` liefert den Link zur Bearbeitung (oder null ohne Recht). */
export async function NotificationTargetTable({
  targets,
  href,
}: {
  targets: NotificationTargetView[];
  href: (id: string) => string | null;
}) {
  const [t, format] = await Promise.all([getTranslations("notifications"), getFormatter()]);
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("columns.name")}</TableHead>
          <TableHead>{t("columns.events")}</TableHead>
          <TableHead>{t("columns.status")}</TableHead>
          <TableHead className="text-right">{t("columns.lastSent")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {targets.map((target) => {
          const link = href(target.id);
          const title = (
            <>
              <span className="font-medium text-fg group-hover:text-accent">{target.name}</span>
              <span className="data block text-xs text-fg-faint">{target.webhook}</span>
            </>
          );
          return (
            <TableRow key={target.id}>
              <TableCell>
                {link ? (
                  <Link href={link} className="group block">
                    {title}
                  </Link>
                ) : (
                  <div>{title}</div>
                )}
              </TableCell>
              <TableCell className="text-sm text-fg-muted">
                {t("eventCount", { count: target.events.length })}
              </TableCell>
              <TableCell>
                {!target.enabled ? (
                  <Badge>{t("status.disabled")}</Badge>
                ) : target.lastError ? (
                  <Badge tone="negative" title={target.lastError}>
                    {t("status.error")}
                  </Badge>
                ) : (
                  <Badge tone="positive">{t("status.active")}</Badge>
                )}
                {target.pending > 0 ? (
                  <span className="ml-2 text-xs text-fg-faint">
                    {t("pending", { count: target.pending })}
                  </span>
                ) : null}
              </TableCell>
              <TableCell className="text-right text-sm text-fg-muted">
                {target.lastSentAt
                  ? format.dateTime(target.lastSentAt, { dateStyle: "medium", timeStyle: "short" })
                  : t("never")}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
