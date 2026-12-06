import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Button } from "@/components/ui/button";
import { requireUser } from "@/server/auth/guards";
import { logoutAction } from "../actions";
import { AuthCard } from "../auth-card";
import { ResendForm } from "./resend-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth.verify");
  return { title: t("title") };
}

export default async function VerifyEmailPage() {
  const current = await requireUser({ allowUnverifiedEmail: true, allowMissingTwoFactor: true });
  if (current.user.emailVerifiedAt) {
    redirect("/");
  }
  const t = await getTranslations("auth.verify");
  return (
    <AuthCard
      title={t("title")}
      description={t("description", { email: current.user.email })}
      footer={
        <form action={logoutAction}>
          <Button type="submit" variant="link" className="text-sm text-fg-faint">
            {t("logout")}
          </Button>
        </form>
      }
    >
      <ResendForm />
    </AuthCard>
  );
}
