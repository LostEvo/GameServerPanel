import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Button } from "@/components/ui/button";
import { safeRedirectTarget } from "@/server/auth/guards";
import { getCurrentSession } from "@/server/auth/session";
import { logoutAction } from "../../actions";
import { AuthCard } from "../../auth-card";
import { TwoFactorForm } from "./two-factor-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth.twoFactor");
  return { title: t("title") };
}

export default async function TwoFactorPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const params = await searchParams;
  const next = safeRedirectTarget(params.next);
  const current = await getCurrentSession();
  if (!current) {
    redirect("/login");
  }
  if (!current.session.mfaPending) {
    redirect(next);
  }
  const t = await getTranslations("auth.twoFactor");
  return (
    <AuthCard
      title={t("title")}
      description={t("description")}
      footer={
        <form action={logoutAction}>
          <Button type="submit" variant="link" className="text-sm text-fg-faint">
            {t("cancel")}
          </Button>
        </form>
      }
    >
      <TwoFactorForm next={next} />
    </AuthCard>
  );
}
