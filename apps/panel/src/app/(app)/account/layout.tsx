import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/ui/page-header";
import { TabNav } from "@/components/ui/tab-nav";

export default async function AccountLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations("account");
  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      <TabNav
        items={[
          { href: "/account", label: t("tabs.profile") },
          { href: "/account/security", label: t("tabs.security") },
          { href: "/account/sessions", label: t("tabs.sessions") },
          { href: "/account/ssh-keys", label: t("tabs.sshKeys") },
          { href: "/account/api-keys", label: t("tabs.apiKeys") },
          { href: "/account/activity", label: t("tabs.activity") },
        ]}
      />
      {children}
    </>
  );
}
