import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { MapPinIcon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireAdminPermission } from "@/server/auth/guards";
import { listLocations } from "@/server/services/locations";
import { LocationDialog } from "./location-dialog";
import { LocationRowActions } from "./location-row-actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.locations");
  return { title: t("title") };
}

export default async function AdminLocationsPage() {
  await requireAdminPermission("locations.manage");
  const [t, tc, locations] = await Promise.all([
    getTranslations("admin.locations"),
    getTranslations("common"),
    listLocations(),
  ]);
  const newButton = (
    <LocationDialog
      location={null}
      trigger={
        <Button variant="primary">
          <PlusIcon />
          {t("new")}
        </Button>
      }
    />
  );
  return (
    <>
      <PageHeader title={t("title")} description={t("description")} actions={newButton} />
      <Card>
        {locations.length === 0 ? (
          <EmptyState icon={MapPinIcon} title={t("empty")} description={t("emptyDescription")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("short")}</TableHead>
                <TableHead>{t("descriptionLabel")}</TableHead>
                <TableHead className="text-right">{t("nodes")}</TableHead>
                <TableHead className="w-0">
                  <span className="sr-only">{tc("actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {locations.map((location) => (
                <TableRow key={location.id}>
                  <TableCell className="font-medium text-fg">{location.short}</TableCell>
                  <TableCell className="text-fg-muted">{location.description ?? "–"}</TableCell>
                  <TableCell className="data text-right text-fg-muted">{location._count.nodes}</TableCell>
                  <TableCell>
                    <LocationRowActions
                      location={{
                        id: location.id,
                        short: location.short,
                        description: location.description ?? "",
                      }}
                      nodes={location._count.nodes}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </>
  );
}
