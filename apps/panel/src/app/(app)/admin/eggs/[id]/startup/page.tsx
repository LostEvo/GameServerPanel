import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { eggToDefinition } from "@gsp/db";
import { hasAdminPermission, requireAdminPermission } from "@/server/auth/guards";
import { getEgg } from "@/server/services/eggs";
import { EggStartupForm } from "./startup-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.eggs.tabs");
  return { title: t("startup") };
}

export default async function EggStartupPage({ params }: { params: Promise<{ id: string }> }) {
  const current = await requireAdminPermission("eggs.read");
  const { id } = await params;
  const egg = await getEgg(id);
  if (!egg) {
    notFound();
  }
  const definition = eggToDefinition(egg);
  return (
    <EggStartupForm
      readOnly={!hasAdminPermission(current, "eggs.manage")}
      values={{
        id: egg.id,
        startup: definition.startup,
        stopCommand: definition.stopCommand,
        dockerImages: definition.dockerImages,
      }}
    />
  );
}
