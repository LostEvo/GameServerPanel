import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Notice } from "@/components/ui/notice";
import { redirectIfAuthenticated } from "@/server/auth/guards";
import { isDiscordConfigured } from "@/server/env";
import { checkRegistrationAccess, needsSetup } from "@/server/services/auth";
import { getAllSettings } from "@/server/settings";
import { AuthCard } from "../auth-card";
import { DiscordButton, OrDivider } from "../discord-button";
import { RegisterForm } from "./register-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth.register");
  return { title: t("title") };
}

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ invite?: string }> }) {
  await redirectIfAuthenticated();
  if (await needsSetup()) {
    redirect("/setup");
  }
  const params = await searchParams;
  const invite = params.invite?.slice(0, 128) ?? null;
  const [t, access, settings] = await Promise.all([
    getTranslations("auth.register"),
    checkRegistrationAccess(invite),
    getAllSettings(),
  ]);
  const footer = (
    <>
      {t("haveAccount")}{" "}
      <Link href="/login" className="text-accent hover:underline">
        {t("login")}
      </Link>
    </>
  );

  if (!access.allowed) {
    return (
      <AuthCard title={t("title")} footer={footer}>
        <Notice tone="warning" title={t(`errors.${access.reason}`)} />
      </AuthCard>
    );
  }

  // Der erste Nutzer wird Root-Admin; das geht nur per Passwort, damit Discord nicht Voraussetzung ist.
  const discord = !access.firstUser && settings.auth.discordLoginEnabled && isDiscordConfigured();
  return (
    <AuthCard title={t("title")} description={t("description")} footer={footer}>
      {access.firstUser ? <Notice tone="info" title={t("firstUser")} className="mb-4" /> : null}
      <RegisterForm invite={invite} lockedEmail={access.inviteEmail} />
      {discord ? (
        <>
          <OrDivider label={t("or")} />
          <DiscordButton label={t("discord")} invite={invite ?? undefined} />
        </>
      ) : null}
    </AuthCard>
  );
}
