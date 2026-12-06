import { DEFAULT_LOCALE, SUPPORTED_LOCALES, type Locale } from "@gsp/shared";

export const LOCALE_COOKIE = "gsp_locale";

export function isLocale(value: string | undefined | null): value is Locale {
  return value !== undefined && value !== null && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/** Wählt die erste unterstützte Sprache aus einem Accept-Language-Header (Gewichtung q wird beachtet). */
export function localeFromAcceptLanguage(header: string | null): Locale | null {
  if (!header) {
    return null;
  }
  const candidates = header
    .split(",")
    .map((part) => {
      const [tag = "", ...params] = part.trim().split(";");
      const qParam = params.find((param) => param.trim().startsWith("q="));
      const q = qParam ? Number(qParam.trim().slice(2)) : 1;
      return { language: tag.toLowerCase().split("-")[0] ?? "", q: Number.isFinite(q) ? q : 0 };
    })
    .filter((entry) => entry.language.length > 0 && entry.q > 0)
    .sort((a, b) => b.q - a.q);
  for (const candidate of candidates) {
    if (isLocale(candidate.language)) {
      return candidate.language;
    }
  }
  return null;
}

export function resolveLocale(cookieValue: string | undefined, acceptLanguage: string | null): Locale {
  if (isLocale(cookieValue)) {
    return cookieValue;
  }
  return localeFromAcceptLanguage(acceptLanguage) ?? DEFAULT_LOCALE;
}
