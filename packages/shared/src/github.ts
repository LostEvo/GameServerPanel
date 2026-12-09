import { z } from "zod";

/**
 * GitHub-Repositories pro Server: Der Daemon holt vor jedem Start den aktuellen Stand eines Branches oder
 * Tags in einen Unterordner des Servers (daemon/internal/gitsync). Zwischen zwei Starts ändert sich nichts.
 */

/** Höchstzahl verbundener Repositories pro Server (MaxGitRepos im Daemon) */
export const GIT_REPOS_MAX = 10;

const REPOSITORY_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const BRANCH_PATTERN = /^[A-Za-z0-9._/-]{1,255}$/;

/**
 * Liest "owner/name" aus der Eingabe: "owner/name", "github.com/owner/name", eine https- oder SSH-Adresse
 * (auch mit ".git"); "/tree/<branch>" in einer Adresse wird als Branch übernommen.
 */
export function parseGitHubRepository(input: string): { repository: string; branch?: string } | null {
  let value = input.trim();
  const ssh = /^git@github\.com:(.+)$/i.exec(value);
  if (ssh?.[1]) {
    value = ssh[1];
  } else {
    value = value.replace(/^https?:\/\//i, "").replace(/^(www\.)?github\.com\//i, "");
  }
  value = value.replace(/[?#].*$/, "").replace(/\/+$/, "");
  const parts = value.split("/");
  const [owner, rawName, kind, ...rest] = parts;
  if (!owner || !rawName) {
    return null;
  }
  const name = rawName.replace(/\.git$/i, "");
  const repository = `${owner}/${name}`;
  if (!REPOSITORY_PATTERN.test(repository) || name === "." || name === "..") {
    return null;
  }
  if (kind === undefined) {
    return { repository };
  }
  if (kind === "tree" && rest.length > 0) {
    const branch = rest.join("/");
    return isValidGitBranch(branch) ? { repository, branch } : null;
  }
  return null;
}

export function isValidGitBranch(branch: string): boolean {
  return (
    BRANCH_PATTERN.test(branch) && !branch.includes("..") && !branch.startsWith("/") && !branch.endsWith("/")
  );
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Zielordner relativ zum Server-Verzeichnis, ohne führenden Schrägstrich; nie die Wurzel, kein "." oder "..".
 * Liefert null bei ungültiger Eingabe.
 */
export function normalizeGitPath(input: string): string | null {
  const value = input.trim().replace(/\\/g, "/");
  const segments = value.split("/").filter((segment) => segment !== "");
  if (segments.length === 0 || segments.some((segment) => segment === "." || segment === "..")) {
    return null;
  }
  const path = segments.join("/");
  // Steuerzeichen haben in Pfaden nichts verloren
  if (path.length > 255 || hasControlCharacter(path)) {
    return null;
  }
  return path;
}

/**
 * Ordner im Repository, der übernommen wird (leer = das ganze Repository). Gleiche Regeln wie der Zielordner,
 * aber leer erlaubt. Liefert null bei ungültiger Eingabe.
 */
export function normalizeGitSource(input: string): string | null {
  const value = input
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "");
  if (value === "" || value === ".") {
    return "";
  }
  return normalizeGitPath(value);
}

/** Erste API-Version des Daemons, die nur einen Ordner des Repositories übernehmen kann */
export const GIT_SOURCE_DAEMON_API_VERSION = 5;

/** Eingabe im Formular; token leer beim Bearbeiten = gespeichertes Token behalten */
export const gitRepoInputSchema = z
  .object({
    repository: z.string().trim().min(1, { error: "validation.required" }).max(300),
    branch: z.string().trim().max(255),
    path: z.string().trim().min(1, { error: "validation.required" }).max(255),
    source: z.string().trim().max(255),
    token: z
      .string()
      .trim()
      .max(512)
      .regex(/^[^\s]*$/, { error: "validation.githubToken" }),
    clean: z.boolean(),
  })
  .transform((input, context) => {
    const parsed = parseGitHubRepository(input.repository);
    if (!parsed) {
      context.addIssue({ code: "custom", path: ["repository"], message: "validation.githubRepository" });
      return z.NEVER;
    }
    const branch = input.branch || parsed.branch || "";
    if (branch !== "" && !isValidGitBranch(branch)) {
      context.addIssue({ code: "custom", path: ["branch"], message: "validation.githubBranch" });
      return z.NEVER;
    }
    const path = normalizeGitPath(input.path);
    if (!path) {
      context.addIssue({ code: "custom", path: ["path"], message: "validation.githubPath" });
      return z.NEVER;
    }
    const source = normalizeGitSource(input.source);
    if (source === null) {
      context.addIssue({ code: "custom", path: ["source"], message: "validation.githubSource" });
      return z.NEVER;
    }
    return { repository: parsed.repository, branch, path, source, token: input.token, clean: input.clean };
  });
export type GitRepoInput = z.output<typeof gitRepoInputSchema>;
