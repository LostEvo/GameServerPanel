import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { requireUser } from "@/server/auth/guards";
import { db } from "@/server/db";
import { env } from "@/server/env";
import { AuthCard } from "../../auth-card";
import { SetupSteps } from "../setup-steps";
import { SetupNodeForm } from "./setup-node-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("setup.node");
  return { title: t("title") };
}

/** Einrichtung, Schritt 2: erste Node. Für Root-Admins jederzeit erreichbar (Hinweis auf dem Dashboard). */
export default async function SetupNodePage() {
  const current = await requireUser();
  if (!current.user.rootAdmin) {
    redirect("/");
  }
  const [t, nodes] = await Promise.all([getTranslations("setup.node"), db().node.count()]);
  const localFqdn = env().SETUP_NODE_FQDN ?? "";
  return (
    <AuthCard
      title={t("title")}
      description={t("description")}
      footer={
        <Link href="/" className="text-accent hover:underline">
          {nodes > 0 ? t("done") : t("later")}
        </Link>
      }
    >
      <SetupSteps current={2} />
      <SetupNodeForm localFqdn={localFqdn} defaultName={nodes > 0 ? `Node ${nodes + 1}` : "Node 1"} />
    </AuthCard>
  );
}
