import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/** tailwind-merge kennt die eigenen Schriftgrößen (text-2xs, text-md) nicht von selbst. */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["2xs", "md"],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/** Höchste Seitennummer aus der Adresse; schützt die Datenbank vor riesigen OFFSET-Werten. */
export const MAX_PAGE = 10_000;

/** Seitennummer aus einem Suchparameter: ganze Zahl von 1 bis MAX_PAGE, sonst 1. */
export function parsePage(value: string | undefined): number {
  const page = Number.parseInt(value ?? "1", 10);
  return Number.isFinite(page) && page >= 1 ? Math.min(page, MAX_PAGE) : 1;
}
