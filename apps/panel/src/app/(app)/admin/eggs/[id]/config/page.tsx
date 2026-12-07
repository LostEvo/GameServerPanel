import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { eggToDefinition } from "@gsp/db";
import { hasAdminPermission, requireAdminPermission } from "@/server/auth/guards";
import { getEgg } from "@/server/services/eggs";
import { EggConfigForm } from "./config-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.eggs.tabs");
  return { title: t("config") };
}

const pretty = (value: Record<string, unknown>) => JSON.stringify(value, null, 4);

export default async function EggConfigPage({ params }: { params: Promise<{ id: string }> }) {
  const current = await requireAdminPermission("eggs.read");
  const { id } = await params;
  const egg = await getEgg(id);
  if (!egg) {
    notFound();
  }
  const definition = eggToDefinition(egg);
  return (
    <EggConfigForm
      readOnly={!hasAdminPermission(current, "eggs.manage")}
      values={{
        id: egg.id,
        configFiles: pretty(definition.configFiles),
        startupDetection: pretty(definition.startupDetection),
        configLogs: pretty(definition.configLogs),
      }}
    />
  );
}
