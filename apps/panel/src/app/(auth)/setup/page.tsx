import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { env } from "@/server/env";
import { getCurrentSession } from "@/server/auth/session";
import { needsSetup } from "@/server/services/auth";
import { getSettings } from "@/server/settings";
import { AuthCard } from "../auth-card";
import { SetupAdminForm } from "./setup-admin-form";
import { SetupSteps } from "./setup-steps";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("setup");
  return { title: t("title") };
}

/** Einrichtung, Schritt 1: erstes Konto. Nur solange es keinen Root-Admin gibt. */
export default async function SetupPage() {
  if (!(await needsSetup())) {
    const current = await getCurrentSession();
    redirect(current?.user.rootAdmin ? "/setup/node" : "/login");
  }
  const [t, general] = await Promise.all([getTranslations("setup"), getSettings("general")]);
  return (
    <AuthCard title={t("title")} description={t("description")}>
      <SetupSteps current={1} />
      <SetupAdminForm needsCode={Boolean(env().SETUP_TOKEN)} panelName={general.panelName} />
    </AuthCard>
  );
}
