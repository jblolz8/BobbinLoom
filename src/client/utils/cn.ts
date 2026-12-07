import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * Tailwind v4 aware `tailwind-merge` instance registering BobbinLoom's custom
 * `@theme inline` tokens from `src/client/styles.css` so non-standard scales
 * (e.g. `text-2xs`, `shadow-surface`, `rounded-control`) never collide with
 * color utilities during class merging.
 */
const customTwMerge = extendTailwindMerge({
  extend: {
    theme: {
      font: ["heading"],
      text: ["2xs"],
      shadow: ["surface", "popover", "popover-hover", "segmented"],
      radius: ["chip", "control", "surface", "card", "avatar", "pill"],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return customTwMerge(clsx(inputs));
}
