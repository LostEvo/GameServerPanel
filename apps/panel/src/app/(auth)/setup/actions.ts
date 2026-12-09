"use server";

import type { Route } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { emailSchema, fqdnSchema, passwordSchema, usernameSchema } from "@gsp/shared";
import { formBoolean, formString, type ActionState } from "@/lib/action-state";
import { requireUser } from "@/server/auth/guards";
import { db } from "@/server/db";
import { needsSetup, registerWithPassword, setupCodeValid } from "@/server/services/auth";
import { saveLocation } from "@/server/services/locations";
import { createNode } from "@/server/services/nodes";
import { updateSettings } from "@/server/settings";
import { parseInput } from "@/server/validation";

const adminSchema = z
  .object({
    panelName: z.string().trim().min(1).max(64),
    username: usernameSchema,
    email: emailSchema,
    password: passwordSchema,
    passwordConfirm: z.string(),
  })
  .refine((value) => value.password === value.passwordConfirm, {
    path: ["passwordConfirm"],
    error: "validation.passwordMismatch",
  });

/** Schritt 1: erstes Konto (Root-Admin) und Name des Panels. */
export async function setupAdminAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const t = await getTranslations("setup");
  if (!(await needsSetup())) {
    return redirect("/login");
  }
  const setupCode = formString(formData, "setupCode");
  if (!setupCodeValid(setupCode)) {
    return { status: "error", fieldErrors: { setupCode: t("errors.setupCode") } };
  }
  const parsed = await parseInput(adminSchema, {
    panelName: formString(formData, "panelName"),
    username: formString(formData, "username"),
    email: formString(formData, "email"),
    password: formString(formData, "password"),
    passwordConfirm: formString(formData, "passwordConfirm"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await registerWithPassword({
    username: parsed.data.username,
    email: parsed.data.email,
    password: parsed.data.password,
    inviteCode: null,
    setupCode,
  });
  switch (result.status) {
    case "ok":
      await updateSettings("general", { panelName: parsed.data.panelName });
      return redirect("/setup/node");
    case "taken":
      return {
        status: "error",
        fieldErrors: {
          [result.field]: t(result.field === "email" ? "errors.emailTaken" : "errors.usernameTaken"),
        },
      };
    case "rate_limited":
      return { status: "error", message: t("errors.rateLimited") };
    case "denied":
      return { status: "error", message: t("errors.denied") };
  }
}

/** Obergrenze wie im Node-Formular: 16 TiB, hier in GiB. */
const MAX_GIB = 16 * 1024;

const nodeSchema = z.object({
  name: z.string().trim().min(1).max(64),
  fqdn: fqdnSchema,
  sameHost: z.boolean(),
  memoryGib: z.coerce.number().int().min(1).max(MAX_GIB),
  diskGib: z.coerce.number().int().min(1).max(MAX_GIB),
});

/** Schritt 2: Standort (falls keiner da ist) und erste Node; danach der Installationsbefehl. */
export async function setupNodeAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireUser();
  if (!actor.user.rootAdmin) {
    return redirect("/");
  }
  const t = await getTranslations("setup.node");
  const parsed = await parseInput(nodeSchema, {
    name: formString(formData, "name"),
    fqdn: formString(formData, "fqdn"),
    sameHost: formBoolean(formData, "sameHost"),
    memoryGib: formString(formData, "memoryGib"),
    diskGib: formString(formData, "diskGib"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  let location = await db().location.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!location) {
    const created = await saveLocation(actor, {
      id: null,
      short: "main",
      description: t("locationDescription"),
    });
    if (created.status !== "ok") {
      return { status: "error", message: t("errors.location") };
    }
    location = { id: created.id };
  }
  const { sameHost } = parsed.data;
  const result = await createNode(actor, {
    name: parsed.data.name,
    description: null,
    locationId: location.id,
    public: true,
    fqdn: parsed.data.fqdn,
    scheme: "https",
    // Auf dem Panel-Host belegt Caddy 443; der Daemon lauscht lokal, Caddy leitet weiter.
    behindProxy: sameHost,
    daemonPort: sameHost ? 443 : 8443,
    sftpPort: 2022,
    memory: parsed.data.memoryGib * 1024,
    memoryOverallocate: 0,
    disk: parsed.data.diskGib * 1024,
    diskOverallocate: 0,
    uploadSizeMb: 5120,
    maintenance: false,
  });
  if (result.status !== "ok") {
    return result.error === "name_taken"
      ? { status: "error", fieldErrors: { name: t("errors.nameTaken") } }
      : { status: "error", message: t("errors.location") };
  }
  return redirect(`/admin/nodes/${result.id}/configuration?created=1` as Route);
}
