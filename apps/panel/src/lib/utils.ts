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
