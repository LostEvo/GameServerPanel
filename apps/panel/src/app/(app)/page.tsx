import { redirect } from "next/navigation";
import { requireUser } from "@/server/auth/guards";

/** Startseite: die eigenen Server. */
export default async function HomePage(): Promise<never> {
  await requireUser();
  redirect("/servers");
}
