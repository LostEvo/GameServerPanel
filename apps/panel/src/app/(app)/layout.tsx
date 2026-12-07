import type { ReactNode } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { requireUser } from "@/server/auth/guards";

/**
 * Rahmen für alle angemeldeten Seiten. Der Layout-Guard ist großzügig (fehlende 2FA-Einrichtung erlaubt),
 * damit die Sicherheitsseite erreichbar bleibt; jede Seite prüft ihre Anforderungen selbst streng.
 */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const current = await requireUser({ allowMissingTwoFactor: true });
  return <AppShell current={current}>{children}</AppShell>;
}
