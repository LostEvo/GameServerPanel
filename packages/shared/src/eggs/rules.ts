/**
 * Regeln für Egg-Variablen im Laravel-Format, wie sie Pterodactyl- und Pelican-Eggs verwenden
 * (z. B. "required|string|max:20" oder ["nullable", "regex:/^[a-z]+$/"]).
 *
 * Unterstützt wird die Teilmenge, die in Eggs vorkommt. Unbekannte Regeln werden beim Prüfen von
 * Werten ignoriert und von {@link checkRules} gemeldet, damit Admins sie sehen.
 */

export interface ParsedRule {
  name: string;
  args: string[];
}

/** Fehler beim Prüfen eines Werts; `key` ist ein Übersetzungsschlüssel unter `eggRules`. */
export interface RuleViolation {
  key: RuleViolationKey;
  params: Record<string, string | number>;
}

export type RuleViolationKey =
  | "required"
  | "string"
  | "integer"
  | "numeric"
  | "boolean"
  | "alpha"
  | "alphaNum"
  | "alphaDash"
  | "minString"
  | "maxString"
  | "minNumber"
  | "maxNumber"
  | "betweenString"
  | "betweenNumber"
  | "sizeString"
  | "sizeNumber"
  | "digits"
  | "digitsBetween"
  | "in"
  | "notIn"
  | "regex"
  | "notRegex"
  | "url"
  | "ip"
  | "ipv4"
  | "ipv6"
  | "email"
  | "startsWith"
  | "endsWith"
  | "uuid";

const KNOWN_RULES = new Set([
  "required",
  "nullable",
  "sometimes",
  "string",
  "integer",
  "int",
  "numeric",
  "boolean",
  "bool",
  "alpha",
  "alpha_num",
  "alpha_dash",
  "min",
  "max",
  "between",
  "size",
  "digits",
  "digits_between",
  "in",
  "not_in",
  "regex",
  "not_regex",
  "url",
  "ip",
  "ipv4",
  "ipv6",
  "email",
  "starts_with",
  "ends_with",
  "uuid",
]);

const REGEX_RULES = new Set(["regex", "not_regex"]);

/** Ein PHP-Regex-Literal wie "/^a|b$/i" ist vollständig, wenn es mit dem Trennzeichen plus Flags endet. */
function isCompleteRegexLiteral(value: string): boolean {
  if (value.length < 2) {
    return false;
  }
  const delimiter = value[0];
  if (delimiter === undefined || /[A-Za-z0-9\\\s]/.test(delimiter)) {
    return true;
  }
  const end = value.lastIndexOf(delimiter);
  return end > 0 && /^[a-zA-Z]*$/.test(value.slice(end + 1));
}

/**
 * Zerlegt Regeln. In der Textform trennt "|"; ein "|" innerhalb eines regex-Musters
 * (z. B. "regex:/^(true|false)$/") gehört zum Muster und trennt nicht.
 */
export function parseRules(rules: string | readonly string[]): ParsedRule[] {
  const parts: string[] = [];
  if (typeof rules === "string") {
    for (const segment of rules.split("|")) {
      const previous = parts.at(-1);
      if (previous !== undefined) {
        const [name, ...rest] = previous.split(":");
        if (name !== undefined && REGEX_RULES.has(name.trim()) && !isCompleteRegexLiteral(rest.join(":"))) {
          parts[parts.length - 1] = `${previous}|${segment}`;
          continue;
        }
      }
      parts.push(segment);
    }
  } else {
    parts.push(...rules);
  }
  return parts
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      const separator = part.indexOf(":");
      if (separator < 0) {
        return { name: part.toLowerCase(), args: [] };
      }
      const name = part.slice(0, separator).trim().toLowerCase();
      const raw = part.slice(separator + 1);
      return { name, args: REGEX_RULES.has(name) ? [raw] : raw.split(",").map((arg) => arg.trim()) };
    });
}

/** Regeln zurück in die Textform "a|b:1". */
export function stringifyRules(rules: readonly ParsedRule[]): string {
  return rules
    .map((rule) => (rule.args.length > 0 ? `${rule.name}:${rule.args.join(",")}` : rule.name))
    .join("|");
}

/** Wandelt ein PHP-Regex-Literal in einen JavaScript-RegExp; null, wenn das Muster nicht übertragbar ist. */
export function phpRegexToJs(literal: string): RegExp | null {
  const delimiter = literal[0];
  if (delimiter === undefined) {
    return null;
  }
  const closing = { "(": ")", "{": "}", "[": "]", "<": ">" }[delimiter] ?? delimiter;
  const end = literal.lastIndexOf(closing);
  if (end <= 0) {
    return null;
  }
  const pattern = literal.slice(1, end);
  const phpFlags = literal.slice(end + 1);
  let flags = "";
  for (const flag of phpFlags) {
    if (flag === "i" || flag === "m" || flag === "s" || flag === "u") {
      if (!flags.includes(flag)) {
        flags += flag;
      }
    } else if (flag !== "D") {
      // x (erweiterte Syntax) und andere PCRE-Flags kennt JavaScript nicht.
      return null;
    }
  }
  try {
    return new RegExp(pattern, flags);
  } catch {
    return null;
  }
}

export interface RulesCheck {
  /** Regeln, die das Panel nicht kennt; sie werden beim Prüfen von Werten übergangen. */
  unknown: string[];
  /** Fehlerhafte Regeln, z. B. ein ungültiges Regex-Muster oder min ohne Zahl. */
  invalid: string[];
}

function isNumberArg(value: string | undefined): boolean {
  return value !== undefined && value !== "" && Number.isFinite(Number(value));
}

/** Prüft die Regeln selbst (nicht einen Wert): unbekannte und fehlerhafte Regeln. */
export function checkRules(rules: string | readonly string[]): RulesCheck {
  const result: RulesCheck = { unknown: [], invalid: [] };
  for (const rule of parseRules(rules)) {
    const label = rule.args.length > 0 ? `${rule.name}:${rule.args.join(",")}` : rule.name;
    if (!KNOWN_RULES.has(rule.name)) {
      result.unknown.push(label);
      continue;
    }
    const ok = (() => {
      switch (rule.name) {
        case "min":
        case "max":
        case "size":
        case "digits":
          return rule.args.length === 1 && isNumberArg(rule.args[0]);
        case "between":
        case "digits_between":
          return rule.args.length === 2 && rule.args.every(isNumberArg);
        case "in":
        case "not_in":
        case "starts_with":
        case "ends_with":
          return rule.args.length > 0;
        case "regex":
        case "not_regex":
          return phpRegexToJs(rule.args[0] ?? "") !== null;
        default:
          return true;
      }
    })();
    if (!ok) {
      result.invalid.push(label);
    }
  }
  return result;
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6 =
  /^(([0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(([0-9a-f]{1,4}:){0,7}[0-9a-f]{1,4})?::(([0-9a-f]{1,4}:){0,7}[0-9a-f]{1,4})?)$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "ftp:";
  } catch {
    return false;
  }
}

/**
 * Prüft einen Variablenwert. Leere Werte ohne "required" sind immer gültig (wie "nullable" in Laravel).
 * Zahlenregeln (min, max, between, size) vergleichen den Zahlenwert, wenn "integer" oder "numeric"
 * gesetzt ist, sonst die Länge des Texts.
 */
export function validateVariableValue(
  value: string,
  rules: string | readonly string[],
): RuleViolation | null {
  const parsed = parseRules(rules);
  const names = new Set(parsed.map((rule) => rule.name));
  if (value === "") {
    return names.has("required") ? { key: "required", params: {} } : null;
  }
  const numeric = names.has("integer") || names.has("int") || names.has("numeric");
  const measure = numeric ? Number(value) : Array.from(value).length;
  const sized = (base: "min" | "max" | "between" | "size") =>
    `${base}${numeric ? "Number" : "String"}` as RuleViolationKey;

  for (const rule of parsed) {
    const [first = "", second = ""] = rule.args;
    switch (rule.name) {
      case "string":
        break;
      case "integer":
      case "int":
        if (!/^-?\d+$/.test(value)) {
          return { key: "integer", params: {} };
        }
        break;
      case "numeric":
        if (!/^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(value)) {
          return { key: "numeric", params: {} };
        }
        break;
      case "boolean":
      case "bool":
        if (!["true", "false", "1", "0"].includes(value)) {
          return { key: "boolean", params: {} };
        }
        break;
      case "alpha":
        if (!/^\p{L}+$/u.test(value)) {
          return { key: "alpha", params: {} };
        }
        break;
      case "alpha_num":
        if (!/^[\p{L}\p{N}]+$/u.test(value)) {
          return { key: "alphaNum", params: {} };
        }
        break;
      case "alpha_dash":
        if (!/^[\p{L}\p{N}_-]+$/u.test(value)) {
          return { key: "alphaDash", params: {} };
        }
        break;
      case "min":
        if (isNumberArg(first) && measure < Number(first)) {
          return { key: sized("min"), params: { min: Number(first) } };
        }
        break;
      case "max":
        if (isNumberArg(first) && measure > Number(first)) {
          return { key: sized("max"), params: { max: Number(first) } };
        }
        break;
      case "between":
        if (
          isNumberArg(first) &&
          isNumberArg(second) &&
          (measure < Number(first) || measure > Number(second))
        ) {
          return { key: sized("between"), params: { min: Number(first), max: Number(second) } };
        }
        break;
      case "size":
        if (isNumberArg(first) && measure !== Number(first)) {
          return { key: sized("size"), params: { size: Number(first) } };
        }
        break;
      case "digits":
        if (!/^\d+$/.test(value) || value.length !== Number(first)) {
          return { key: "digits", params: { digits: Number(first) } };
        }
        break;
      case "digits_between":
        if (!/^\d+$/.test(value) || value.length < Number(first) || value.length > Number(second)) {
          return { key: "digitsBetween", params: { min: Number(first), max: Number(second) } };
        }
        break;
      case "in":
        if (!rule.args.includes(value)) {
          return { key: "in", params: { values: rule.args.join(", ") } };
        }
        break;
      case "not_in":
        if (rule.args.includes(value)) {
          return { key: "notIn", params: { values: rule.args.join(", ") } };
        }
        break;
      case "regex": {
        const pattern = phpRegexToJs(first);
        if (pattern && !pattern.test(value)) {
          return { key: "regex", params: {} };
        }
        break;
      }
      case "not_regex": {
        const pattern = phpRegexToJs(first);
        if (pattern?.test(value)) {
          return { key: "notRegex", params: {} };
        }
        break;
      }
      case "url":
        if (!isUrl(value)) {
          return { key: "url", params: {} };
        }
        break;
      case "ip":
        if (!IPV4.test(value) && !IPV6.test(value)) {
          return { key: "ip", params: {} };
        }
        break;
      case "ipv4":
        if (!IPV4.test(value)) {
          return { key: "ipv4", params: {} };
        }
        break;
      case "ipv6":
        if (!IPV6.test(value)) {
          return { key: "ipv6", params: {} };
        }
        break;
      case "email":
        if (!EMAIL.test(value)) {
          return { key: "email", params: {} };
        }
        break;
      case "starts_with":
        if (!rule.args.some((prefix) => value.startsWith(prefix))) {
          return { key: "startsWith", params: { values: rule.args.join(", ") } };
        }
        break;
      case "ends_with":
        if (!rule.args.some((suffix) => value.endsWith(suffix))) {
          return { key: "endsWith", params: { values: rule.args.join(", ") } };
        }
        break;
      case "uuid":
        if (!UUID.test(value)) {
          return { key: "uuid", params: {} };
        }
        break;
      default:
        break;
    }
  }
  return null;
}
