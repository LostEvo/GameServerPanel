import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { AuthCard } from "../../auth-card";
import { ConfirmForm } from "./confirm-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth.verify");
  return { title: t("confirmTitle") };
}

export default async function ConfirmEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const params = await searchParams;
  const t = await getTranslations("auth.verify");
  return (
    <AuthCard title={t("confirmTitle")} description={t("confirmDescription")}>
      <ConfirmForm token={params.token?.slice(0, 128) ?? ""} />
    </AuthCard>
  );
}
