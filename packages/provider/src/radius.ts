import type { Theme } from "@velloo/schema";

/** The theme's `radius.md` in px, for a framework whose radius token is a number. */
export function radiusPx(theme: Pick<Theme, "radius">): number | undefined {
  const md = theme.radius.md;
  if (typeof md === "number") return md;
  if (typeof md !== "string") return undefined;
  const n = Number.parseFloat(md);
  if (!Number.isFinite(n)) return undefined;
  return md.includes("rem") ? n * 16 : n;
}
