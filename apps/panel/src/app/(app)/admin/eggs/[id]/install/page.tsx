import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { hasAdminPermission, requireAdminPermission } from "@/server/auth/guards";
import { getEgg } from "@/server/services/eggs";
import { EggInstallForm } from "./install-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.eggs.tabs");
  return { title: t("install") };
}

export default async function EggInstallPage({ params }: { params: Promise<{ id: string }> }) {
  const current = await requireAdminPermission("eggs.read");
  const { id } = await params;
  const egg = await getEgg(id);
  if (!egg) {
    notFound();
  }
  return (
    <EggInstallForm
      readOnly={!hasAdminPermission(current, "eggs.manage")}
      values={{
        id: egg.id,
        installContainer: egg.installContainer,
        installEntrypoint: egg.installEntrypoint,
        installScript: egg.installScript,
      }}
    />
  );
}
