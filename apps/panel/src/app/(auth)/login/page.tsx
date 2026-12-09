import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Notice } from "@/components/ui/notice";
import { redirectIfAuthenticated, safeRedirectTarget } from "@/server/auth/guards";
import { isDiscordConfigured } from "@/server/env";
import { checkRegistrationAccess, needsSetup } from "@/server/services/auth";
import { getAllSettings } from "@/server/settings";
import { AuthCard } from "../auth-card";
import { DiscordButton, OrDivider } from "../discord-button";
import { LoginForm } from "./login-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth.login");
  return { title: t("title") };
}

const KNOWN_ERRORS = [
  "discord_disabled",
  "discord_email_unverified",
  "discord_email_taken",
  "discord_in_use",
  "discord_already_linked",
  "registration_closed",
  "registration_invite_required",
  "suspended",
  "OAuthAccountNotLinked",
  "AccessDenied",
  "Configuration",
] as const;

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string; reset?: string }>;
}) {
  const params = await searchParams;
  const next = safeRedirectTarget(params.next);
  await redirectIfAuthenticated(next);
  if (await needsSetup()) {
    redirect("/setup");
  }
  const [t, settings, access] = await Promise.all([
    getTranslations("auth.login"),
    getAllSettings(),
    checkRegistrationAccess(null),
  ]);
  const discord = settings.auth.discordLoginEnabled && isDiscordConfigured();
  const error = KNOWN_ERRORS.find((code) => code === params.error) ?? (params.error ? "generic" : null);

  return (
    <AuthCard
      title={t("title")}
      description={t("description")}
      footer={
        access.allowed ? (
          <>
            {t("noAccount")}{" "}
            <Link href="/register" className="text-accent hover:underline">
              {t("register")}
            </Link>
          </>
        ) : null
      }
    >
      <div className="grid gap-4">
        {params.reset ? <Notice tone="positive" title={t("resetDone")} /> : null}
        {error ? <Notice tone="negative" title={t(`oauthErrors.${error}`)} /> : null}
        <LoginForm next={next} />
      </div>
      {discord ? (
        <>
          <OrDivider label={t("or")} />
          <DiscordButton label={t("discord")} next={next} />
        </>
      ) : null}
    </AuthCard>
  );
}
