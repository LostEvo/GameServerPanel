import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/ui/page-header";
import { requireAdminPermission } from "@/server/auth/guards";
import { env, isDiscordConfigured } from "@/server/env";
import { isMailEnabled } from "@/server/mail/mailer";
import { getAllSettings } from "@/server/settings";
import { AuthSettingsForm } from "./auth-form";
import { GeneralSettingsForm } from "./general-form";
import { MailSettingsForm } from "./mail-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.settings");
  return { title: t("title") };
}

export default async function AdminSettingsPage() {
  const current = await requireAdminPermission("settings.manage");
  const [t, settings] = await Promise.all([getTranslations("admin.settings"), getAllSettings()]);
  const { password, ...mail } = settings.mail;
  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      <div className="grid gap-5">
        <GeneralSettingsForm defaults={settings.general} />
        <AuthSettingsForm
          defaults={settings.auth}
          discordConfigured={isDiscordConfigured()}
          discordCallbackUrl={`${env().APP_URL}/api/auth/callback/discord`}
          mailEnabled={isMailEnabled(settings.mail)}
          ownTwoFactor={current.user.totpEnabledAt !== null}
        />
        <MailSettingsForm
          defaults={{ ...mail, hasPassword: password.length > 0 }}
          active={isMailEnabled(settings.mail)}
          adminEmail={current.user.email}
        />
      </div>
    </>
  );
}
