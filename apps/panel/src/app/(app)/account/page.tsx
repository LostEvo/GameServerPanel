import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { isLocale } from "@/i18n/locale";
import { requireUser } from "@/server/auth/guards";
import { isMailEnabled } from "@/server/mail/mailer";
import { getAllSettings } from "@/server/settings";
import { EmailForm } from "./email-form";
import { ProfileForm } from "./profile-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("account");
  return { title: t("title") };
}

export default async function AccountProfilePage() {
  const current = await requireUser();
  const settings = await getAllSettings();
  const { user } = current;
  return (
    <div className="grid gap-5">
      <ProfileForm
        defaults={{
          displayName: user.displayName ?? "",
          username: user.username,
          locale: isLocale(user.locale) ? user.locale : settings.general.defaultLocale,
        }}
      />
      <EmailForm
        email={user.email}
        verified={user.emailVerifiedAt !== null}
        needsPassword={user.passwordHash !== null}
        mailEnabled={isMailEnabled(settings.mail)}
      />
    </div>
  );
}
