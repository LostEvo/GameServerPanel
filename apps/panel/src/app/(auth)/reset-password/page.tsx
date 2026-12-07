import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Notice } from "@/components/ui/notice";
import { findValidUserToken } from "@/server/auth/user-tokens";
import { AuthCard } from "../auth-card";
import { ResetForm } from "./reset-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth.reset");
  return { title: t("title") };
}

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const params = await searchParams;
  const token = params.token?.slice(0, 128) ?? "";
  const [t, row] = await Promise.all([
    getTranslations("auth.reset"),
    token ? findValidUserToken("PASSWORD_RESET", token) : Promise.resolve(null),
  ]);
  return (
    <AuthCard
      title={t("title")}
      description={row ? t("description") : undefined}
      footer={
        <Link href="/login" className="text-accent hover:underline">
          {t("back")}
        </Link>
      }
    >
      {row ? <ResetForm token={token} /> : <Notice tone="negative" title={t("errors.invalid")} />}
    </AuthCard>
  );
}
