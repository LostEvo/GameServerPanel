import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { SubuserForm } from "../subuser-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("servers.users");
  return { title: t("addTitle") };
}

export default async function NewSubuserPage({ params }: { params: Promise<{ shortId: string }> }) {
  const { shortId } = await params;
  const access = await requireServerAccess(shortId);
  if (!canServer(access, "user.create")) {
    notFound();
  }
  return <SubuserForm shortId={access.server.shortId} subuser={null} grantable={access.permissions} />;
}
