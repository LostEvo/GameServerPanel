import { redirect } from "next/navigation";
import { hasAdminPermission, requireUser } from "@/server/auth/guards";

/** Startseite: Admins landen im Systemstatus, alle anderen im Konto. Ab Schritt 5 zeigt sie die Serverliste. */
export default async function HomePage(): Promise<never> {
  const current = await requireUser();
  redirect(hasAdminPermission(current, "overview.read") ? "/admin/status" : "/account");
}
