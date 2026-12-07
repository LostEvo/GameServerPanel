import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { Brand } from "@/components/layout/brand";
import { getSettings } from "@/server/settings";

/** Schlichte, zentrierte Fläche für Anmeldung, Registrierung und Passwort-Reset. */
export default async function AuthLayout({ children }: { children: ReactNode }) {
  const [general, t] = await Promise.all([getSettings("general"), getTranslations("common")]);
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-[400px]">
        <div className="mb-4 flex justify-center">
          <Brand name={general.panelName} logoUrl={general.logoUrl} subtitle={t("panelSubtitle")} />
        </div>
        {children}
      </div>
    </div>
  );
}
