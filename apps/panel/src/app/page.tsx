import { redirect } from "next/navigation";

/** Startseite: führt zum Systemstatus, solange es noch keine Serverliste gibt. */
export default function HomePage(): never {
  redirect("/admin/status");
}
