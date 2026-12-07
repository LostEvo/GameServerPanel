import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { Notice } from "@/components/ui/notice";
import { DiscordButton } from "@/app/(auth)/discord-button";
import { requireUser } from "@/server/auth/guards";
import { DISCORD_PROVIDER } from "@/server/auth/nextauth";
import { db } from "@/server/db";
import { isDiscordConfigured } from "@/server/env";
import { getAllSettings } from "@/server/settings";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { DiscordUnlink } from "./discord-unlink";
import { PasswordForm } from "./password-form";
import { TwoFactorCard } from "./two-factor-card";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("account");
  return { title: t("tabs.security") };
}

const DISCORD_ERRORS = [
  "discord_disabled",
  "discord_in_use",
  "discord_already_linked",
  "AccessDenied",
  "Configuration",
] as const;

export default async function AccountSecurityPage({
  searchParams,
}: {
  searchParams: Promise<{ required?: string; error?: string; linked?: string }>;
}) {
  const current = await requireUser({ allowMissingTwoFactor: true });
  const params = await searchParams;
  const [t, tl, format, settings, discordAccount, remainingCodes] = await Promise.all([
    getTranslations("account"),
    getTranslations("auth.login.oauthErrors"),
    getFormatter(),
    getAllSettings(),
    db().account.findFirst({
      where: { userId: current.user.id, provider: DISCORD_PROVIDER },
      select: { providerUsername: true, createdAt: true },
    }),
    db().recoveryCode.count({ where: { userId: current.user.id, usedAt: null } }),
  ]);
  const { user } = current;
  const twoFactorRequired = settings.auth.enforceAdminTwoFactor && current.isAdmin;
  const discordAvailable = settings.auth.discordLoginEnabled && isDiscordConfigured();
  const error = params.error ? (DISCORD_ERRORS.find((code) => code === params.error) ?? "generic") : null;

  return (
    <div className="grid gap-5">
      {twoFactorRequired && user.totpEnabledAt === null ? (
        <Notice tone="warning" title={t("twoFactor.requiredTitle")}>
          {t("twoFactor.requiredBody")}
        </Notice>
      ) : null}
      {error ? <Notice tone="negative" title={tl(error)} /> : null}
      {params.linked && discordAccount ? <Notice tone="positive" title={t("discord.linked")} /> : null}

      <PasswordForm hasPassword={user.passwordHash !== null} />

      <TwoFactorCard
        enabled={user.totpEnabledAt !== null}
        enabledSince={
          user.totpEnabledAt ? format.dateTime(user.totpEnabledAt, { dateStyle: "medium" }) : null
        }
        remainingCodes={remainingCodes}
        canDisable={!twoFactorRequired}
      />

      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle className="flex items-center gap-2">
              {t("discord.title")}
              {discordAccount ? <Badge tone="positive">{t("discord.connected")}</Badge> : null}
            </CardTitle>
            <CardDescription>{t("discord.description")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center justify-between gap-3">
          {discordAccount ? (
            <>
              <p className="text-sm text-fg-muted">
                {t("discord.linkedAs", {
                  name: discordAccount.providerUsername ?? t("discord.unknownName"),
                  date: format.dateTime(discordAccount.createdAt, { dateStyle: "medium" }),
                })}
              </p>
              <DiscordUnlink canUnlink={user.passwordHash !== null} />
            </>
          ) : discordAvailable ? (
            <>
              <p className="text-sm text-fg-muted">{t("discord.notLinked")}</p>
              <DiscordButton label={t("discord.link")} next="/account/security?linked=1" />
            </>
          ) : (
            <p className="text-sm text-fg-faint">{t("discord.unavailable")}</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
