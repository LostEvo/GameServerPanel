import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Notice } from "@/components/ui/notice";
import { redirectIfAuthenticated } from "@/server/auth/guards";
import { isMailEnabled } from "@/server/mail/mailer";
import { getSettings } from "@/server/settings";
import { AuthCard } from "../auth-card";
import { ForgotForm } from "./forgot-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth.forgot");
  return { title: t("title") };
}

export default async function ForgotPasswordPage() {
  await redirectIfAuthenticated();
  const [t, mail] = await Promise.all([getTranslations("auth.forgot"), getSettings("mail")]);
  return (
    <AuthCard
      title={t("title")}
      description={isMailEnabled(mail) ? t("description") : undefined}
      footer={
        <Link href="/login" className="text-accent hover:underline">
          {t("back")}
        </Link>
      }
    >
      {isMailEnabled(mail) ? (
        <ForgotForm />
      ) : (
        <Notice tone="info" title={t("noMailTitle")}>
          {t("noMailBody")}
        </Notice>
      )}
    </AuthCard>
  );
}
