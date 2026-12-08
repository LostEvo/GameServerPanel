import "server-only";
import { Prisma, type BackupTarget, type BackupTargetType as DbBackupTargetType } from "@gsp/db";
import {
  applyRefreshedParams,
  BACKUP_TARGET_SECRET_FIELDS,
  backupTargetConfigSchema,
  backupTargetReady,
  isOAuthTargetType,
  mergeBackupTargetSecrets,
  parseBackupTargetConfig,
  toDaemonBackupTarget,
  type BackupTargetConfig,
  type BackupTargetType,
  type DaemonBackupTarget,
  type OAuthBackupTargetConfig,
} from "@gsp/shared";
import { decryptSecret, encryptSecret, type BackupOAuthAccount } from "@gsp/shared/server";
import type { z } from "zod";
import { logActivity } from "../activity";
import type { CurrentSession } from "../auth/session";
import { db } from "../db";
import { env } from "../env";
import { getRequestMeta } from "../request";

export function toTargetType(type: DbBackupTargetType): BackupTargetType {
  return type.toLowerCase() as BackupTargetType;
}

function toDbType(type: BackupTargetType): DbBackupTargetType {
  return type.toUpperCase() as DbBackupTargetType;
}

/**
 * Liest die Zugangsdaten eines Ziels. Das lokale Ziel hat keine und wird unverschlüsselt (leer)
 * gespeichert; null bei unlesbaren Daten (z. B. nach einem Wechsel von APP_KEY).
 */
export function readTargetConfig(target: Pick<BackupTarget, "type" | "config">): BackupTargetConfig | null {
  if (target.type === "LOCAL") {
    return { type: "local" };
  }
  try {
    return parseBackupTargetConfig(JSON.parse(decryptSecret(target.config, env().APP_KEY)));
  } catch {
    return null;
  }
}

function writeTargetConfig(config: BackupTargetConfig): string {
  return config.type === "local" ? "" : encryptSecret(JSON.stringify(config), env().APP_KEY);
}

export interface BackupTargetListItem {
  id: string;
  name: string;
  type: BackupTargetType;
  isDefault: boolean;
  ready: boolean;
  /** Kurzbeschreibung: Bucket, Host oder verbundenes Konto */
  summary: string;
  retentionCount: number | null;
  retentionDays: number | null;
  backups: number;
  bytes: bigint;
}

function summarize(config: BackupTargetConfig | null): string {
  if (!config) {
    return "";
  }
  switch (config.type) {
    case "local":
      return "/var/lib/gsp/backups";
    case "s3":
      return [config.bucket, config.folder].filter(Boolean).join("/");
    case "sftp":
      return `${config.user}@${config.host}:${config.port}/${config.folder}`;
    default:
      return [config.account, config.folder].filter(Boolean).join(" · ");
  }
}

export async function listBackupTargets(): Promise<BackupTargetListItem[]> {
  const [targets, totals] = await Promise.all([
    db().backupTarget.findMany({ orderBy: [{ isDefault: "desc" }, { name: "asc" }] }),
    db().backup.groupBy({ by: ["targetId"], _count: { _all: true }, _sum: { bytes: true } }),
  ]);
  const byTarget = new Map(totals.map((row) => [row.targetId, row]));
  return targets.map((target) => {
    const config = readTargetConfig(target);
    const total = byTarget.get(target.id);
    return {
      id: target.id,
      name: target.name,
      type: toTargetType(target.type),
      isDefault: target.isDefault,
      ready: config !== null && backupTargetReady(config),
      summary: summarize(config),
      retentionCount: target.retentionCount,
      retentionDays: target.retentionDays,
      backups: total?._count._all ?? 0,
      bytes: total?._sum.bytes ?? 0n,
    };
  });
}

/** Ziele zur Auswahl beim Anlegen eines Backups: nur nutzbare, das Standardziel zuerst. */
export async function selectableBackupTargets(): Promise<{ id: string; name: string; isDefault: boolean }[]> {
  const targets = await listBackupTargets();
  return targets
    .filter((target) => target.ready)
    .map((target) => ({ id: target.id, name: target.name, isDefault: target.isDefault }));
}

/** Werte für das Formular: Geheimnisse werden nie ausgegeben, nur ob sie gesetzt sind. */
export interface BackupTargetDetails {
  id: string;
  name: string;
  type: BackupTargetType;
  isDefault: boolean;
  retentionCount: number | null;
  retentionDays: number | null;
  ready: boolean;
  /** false, wenn die gespeicherten Zugangsdaten nicht lesbar sind */
  readable: boolean;
  backups: number;
  fields: Record<string, string>;
  secrets: Partial<Record<(typeof BACKUP_TARGET_SECRET_FIELDS)[number], boolean>>;
  /** OAuth: verbundenes Konto, leer wenn nicht verbunden */
  account: string | null;
}

export async function getBackupTarget(id: string): Promise<BackupTargetDetails | null> {
  const target = await db().backupTarget.findUnique({
    where: { id },
    include: { _count: { select: { backups: true } } },
  });
  if (!target) {
    return null;
  }
  const config = readTargetConfig(target);
  const fields: Record<string, string> = {};
  const secrets: BackupTargetDetails["secrets"] = {};
  if (config) {
    for (const [key, value] of Object.entries(config)) {
      if ((BACKUP_TARGET_SECRET_FIELDS as readonly string[]).includes(key)) {
        secrets[key as (typeof BACKUP_TARGET_SECRET_FIELDS)[number]] = value !== "";
      } else if (key !== "token" && key !== "type") {
        fields[key] = String(value);
      }
    }
  }
  return {
    id: target.id,
    name: target.name,
    type: toTargetType(target.type),
    isDefault: target.isDefault,
    retentionCount: target.retentionCount,
    retentionDays: target.retentionDays,
    ready: config !== null && backupTargetReady(config),
    readable: config !== null,
    backups: target._count.backups,
    fields,
    secrets,
    account:
      config && isOAuthTargetType(config.type)
        ? (config as OAuthBackupTargetConfig).token === ""
          ? ""
          : (config as OAuthBackupTargetConfig).account
        : null,
  };
}

export type BackupTargetError =
  "name_taken" | "not_found" | "type_locked" | "not_ready" | "in_use" | "is_default";

export type SaveBackupTargetResult =
  | { status: "ok"; id: string }
  | { status: "error"; error: BackupTargetError }
  | { status: "invalid"; issues: z.ZodError };

export interface SaveBackupTargetInput {
  id: string | null;
  name: string;
  isDefault: boolean;
  retentionCount: number | null;
  retentionDays: number | null;
  /** Rohwerte des Formulars mit type; leere Geheimnisse bleiben beim Bearbeiten unverändert. */
  config: Record<string, unknown>;
}

/** Legt ein Ziel an oder ändert es. Der Typ eines Ziels bleibt fest, damit vorhandene Backups lesbar bleiben. */
export async function saveBackupTarget(
  actor: CurrentSession,
  input: SaveBackupTargetInput,
): Promise<SaveBackupTargetResult> {
  const existing = input.id ? await db().backupTarget.findUnique({ where: { id: input.id } }) : null;
  if (input.id && !existing) {
    return { status: "error", error: "not_found" };
  }
  if (existing && toTargetType(existing.type) !== input.config.type) {
    return { status: "error", error: "type_locked" };
  }
  const merged = mergeBackupTargetSecrets(input.config, existing ? readTargetConfig(existing) : null);
  const parsed = backupTargetConfigSchema.safeParse(merged);
  if (!parsed.success) {
    return { status: "invalid", issues: parsed.error };
  }
  const config = parsed.data;
  // Das Standardziel muss sofort nutzbar sein; ein bisheriges Standardziel bleibt es bis zur Wahl eines anderen.
  const isDefault = input.isDefault || (existing?.isDefault ?? false);
  if (isDefault && !backupTargetReady(config)) {
    return { status: "error", error: "not_ready" };
  }
  const data = {
    name: input.name,
    config: writeTargetConfig(config),
    retentionCount: input.retentionCount,
    retentionDays: input.retentionDays,
    isDefault,
  };
  let id: string;
  try {
    id = await db().$transaction(async (tx) => {
      if (isDefault) {
        await tx.backupTarget.updateMany({
          where: { isDefault: true, ...(existing ? { id: { not: existing.id } } : {}) },
          data: { isDefault: false },
        });
      }
      if (existing) {
        await tx.backupTarget.update({ where: { id: existing.id }, data });
        return existing.id;
      }
      // Das erste Ziel wird automatisch Standard
      const first = (await tx.backupTarget.count()) === 0;
      const created = await tx.backupTarget.create({
        data: {
          ...data,
          type: toDbType(config.type),
          isDefault: data.isDefault || (first && backupTargetReady(config)),
        },
        select: { id: true },
      });
      return created.id;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { status: "error", error: "name_taken" };
    }
    throw error;
  }
  const meta = await getRequestMeta();
  await logActivity({
    event: existing ? "admin:backup-target.updated" : "admin:backup-target.created",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { backupTargetId: id, name: input.name, type: config.type },
  });
  return { status: "ok", id };
}

/** Ziele mit Backups und das Standardziel lassen sich nicht löschen. */
export async function deleteBackupTarget(
  actor: CurrentSession,
  id: string,
): Promise<{ status: "ok" } | { status: "error"; error: BackupTargetError }> {
  const target = await db().backupTarget.findUnique({
    where: { id },
    include: { _count: { select: { backups: true } } },
  });
  if (!target) {
    return { status: "error", error: "not_found" };
  }
  if (target.isDefault) {
    return { status: "error", error: "is_default" };
  }
  if (target._count.backups > 0) {
    return { status: "error", error: "in_use" };
  }
  await db().backupTarget.delete({ where: { id } });
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:backup-target.deleted",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { backupTargetId: id, name: target.name },
  });
  return { status: "ok" };
}

/** OAuth-Daten eines Ziels für den Login im Browser; null, wenn es kein (lesbares) OAuth-Ziel ist. */
export async function oauthTargetConfig(id: string): Promise<OAuthBackupTargetConfig | null> {
  const target = await db().backupTarget.findUnique({ where: { id } });
  const config = target ? readTargetConfig(target) : null;
  return config && isOAuthTargetType(config.type) ? (config as OAuthBackupTargetConfig) : null;
}

/** Speichert das Ergebnis des OAuth-Logins. */
export async function connectBackupTarget(
  actor: CurrentSession,
  id: string,
  account: BackupOAuthAccount,
): Promise<boolean> {
  const target = await db().backupTarget.findUnique({ where: { id } });
  const config = target ? readTargetConfig(target) : null;
  if (!target || !config || !isOAuthTargetType(config.type)) {
    return false;
  }
  const next = {
    ...(config as OAuthBackupTargetConfig),
    token: account.token,
    account: account.account,
    ...(config.type === "onedrive"
      ? { driveId: account.driveId ?? "", driveType: account.driveType ?? "" }
      : {}),
  } as BackupTargetConfig;
  await db().backupTarget.update({ where: { id }, data: { config: writeTargetConfig(next) } });
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:backup-target.connected",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { backupTargetId: id, name: target.name, account: account.account },
  });
  return true;
}

/** Ziel, wie es der Daemon bekommt; null, wenn es fehlt oder nicht nutzbar ist. */
export async function daemonBackupTarget(targetId: string | null): Promise<DaemonBackupTarget | null> {
  if (!targetId) {
    return null;
  }
  const target = await db().backupTarget.findUnique({ where: { id: targetId } });
  const config = target ? readTargetConfig(target) : null;
  return config && backupTargetReady(config) ? toDaemonBackupTarget(config) : null;
}

/** Übernimmt ein vom Daemon erneuertes OAuth-Token. */
export async function storeRefreshedTargetParams(
  targetId: string | null,
  params: Record<string, string> | undefined,
): Promise<void> {
  if (!targetId || !params) {
    return;
  }
  const target = await db().backupTarget.findUnique({ where: { id: targetId } });
  const config = target ? readTargetConfig(target) : null;
  const next = config ? applyRefreshedParams(config, params) : null;
  if (next) {
    await db().backupTarget.update({ where: { id: targetId }, data: { config: writeTargetConfig(next) } });
  }
}
