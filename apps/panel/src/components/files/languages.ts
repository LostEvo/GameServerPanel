import { StreamLanguage, type StreamParser } from "@codemirror/language";
import type { Extension } from "@codemirror/state";

/** Sprachen, die der Datei-Editor hervorheben kann; geladen werden sie erst bei Bedarf. */
export const EDITOR_LANGUAGES = [
  "text",
  "properties",
  "yaml",
  "toml",
  "json",
  "shell",
  "lua",
  "javascript",
  "typescript",
  "python",
  "xml",
  "html",
  "css",
  "nginx",
  "dockerfile",
  "diff",
] as const;
export type EditorLanguage = (typeof EDITOR_LANGUAGES)[number];

const BY_EXTENSION: Record<string, EditorLanguage> = {
  properties: "properties",
  cfg: "properties",
  conf: "properties",
  ini: "properties",
  env: "properties",
  vdf: "properties",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  json: "json",
  json5: "json",
  mcmeta: "json",
  sh: "shell",
  bash: "shell",
  lua: "lua",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  py: "python",
  xml: "xml",
  html: "html",
  htm: "html",
  css: "css",
  diff: "diff",
  patch: "diff",
};

const BY_NAME: Record<string, EditorLanguage> = {
  dockerfile: "dockerfile",
  "nginx.conf": "nginx",
  ".env": "properties",
};

/** Sprache anhand des Dateinamens; unbekannte Endungen als Text. */
export function languageForFile(name: string): EditorLanguage {
  const lower = name.toLowerCase();
  if (BY_NAME[lower]) {
    return BY_NAME[lower];
  }
  const dot = lower.lastIndexOf(".");
  return dot > 0 ? (BY_EXTENSION[lower.slice(dot + 1)] ?? "text") : "text";
}

const stream = (parser: StreamParser<unknown>): Extension => StreamLanguage.define(parser);

/** Lädt die Hervorhebung für eine Sprache (eigene Chunks, nur wenn gebraucht). */
export async function loadLanguage(language: EditorLanguage): Promise<Extension> {
  switch (language) {
    case "text":
      return [];
    case "json":
      return (await import("@codemirror/lang-json")).json();
    case "properties":
      return stream((await import("@codemirror/legacy-modes/mode/properties")).properties);
    case "yaml":
      return stream((await import("@codemirror/legacy-modes/mode/yaml")).yaml);
    case "toml":
      return stream((await import("@codemirror/legacy-modes/mode/toml")).toml);
    case "shell":
      return stream((await import("@codemirror/legacy-modes/mode/shell")).shell);
    case "lua":
      return stream((await import("@codemirror/legacy-modes/mode/lua")).lua);
    case "javascript":
      return stream((await import("@codemirror/legacy-modes/mode/javascript")).javascript);
    case "typescript":
      return stream((await import("@codemirror/legacy-modes/mode/javascript")).typescript);
    case "python":
      return stream((await import("@codemirror/legacy-modes/mode/python")).python);
    case "xml":
      return stream((await import("@codemirror/legacy-modes/mode/xml")).xml);
    case "html":
      return stream((await import("@codemirror/legacy-modes/mode/xml")).html);
    case "css":
      return stream((await import("@codemirror/legacy-modes/mode/css")).css);
    case "nginx":
      return stream((await import("@codemirror/legacy-modes/mode/nginx")).nginx);
    case "dockerfile":
      return stream((await import("@codemirror/legacy-modes/mode/dockerfile")).dockerFile);
    case "diff":
      return stream((await import("@codemirror/legacy-modes/mode/diff")).diff);
  }
}
