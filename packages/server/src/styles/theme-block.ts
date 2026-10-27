import { keyframesToCss } from "@velloo/codegen/globals-css";
import {
  isCssIdent,
  sanitizeCssTokenValue,
  spacingCssTokens,
  typesetSafelist,
  typesetThemeTokens,
} from "@velloo/schema";
import type { DesignFolder } from "../design-folder.ts";

/**
 * Mirror the folder themes' font roles and raw color palette into a Tailwind
 * @theme block so `font-<role>` and scale/role color utilities (`bg-primary-600`,
 * `text-success-500`) compile. Values are overridden at render time by
 * themeToCss's :root vars; the JIT only needs the token to exist so the
 * utility is generated when a className references it.
 */
export function extraThemeBlock(folder: DesignFolder): string {
  // Merge across every named theme so utilities compile for whichever theme a
  // board renders with — values are overridden per render by themeToCss.
  const fonts: Record<string, string> = {};
  const palette: Record<string, string> = {};
  const spacing: Record<string, string> = {};
  const shadows: Record<string, string> = {};
  const animation: Record<string, string> = {};
  const keyframes: Record<string, Record<string, Record<string, string>>> = {};
  for (const theme of folder.themes.values()) {
    for (const [role, stack] of Object.entries(theme.typography.fontFamily ?? {})) {
      fonts[role] = stack;
    }
    for (const [name, value] of Object.entries(theme.palette ?? {})) palette[name] = value;
    // A name defined only in dark still needs its utility generated; the light
    // value is a placeholder the render-time :root/.dark vars override.
    for (const [name, value] of Object.entries(theme.paletteDark ?? {})) palette[name] ??= value;
    // Named spacing tokens (`--spacing-icon-rail`) make `w-icon-rail` / `h-header`
    // / `p-sidebar` compile — Tailwind v4 derives every spacing utility from them.
    for (const [name, value] of spacingCssTokens(theme.spacing)) spacing[name] = String(value);
    for (const [name, value] of Object.entries(theme.shadows ?? {})) {
      if (typeof value === "string" || typeof value === "number") shadows[name] = String(value);
    }
    for (const [name, value] of Object.entries(theme.animation ?? {})) animation[name] = value;
    for (const [name, steps] of Object.entries(theme.keyframes ?? {})) keyframes[name] = steps;
  }
  const lines = [
    ...Object.entries(fonts)
      .filter(([role]) => isCssIdent(role))
      .map(([role, stack]) => `  --font-${role}: ${sanitizeCssTokenValue(stack)};`),
    ...Object.entries(palette).map(([name, value]) => `  --color-${name}: ${value};`),
    ...Object.entries(spacing).map(([name, value]) => `  --spacing-${name}: ${value};`),
    ...Object.entries(shadows).map(([name, value]) => `  --shadow-${name}: ${value};`),
    ...Object.entries(animation).map(([name, value]) => `  --animate-${name}: ${value};`),
    // The typeset scale. Placeholder values — every one is overridden per render
    // by themeToCss; the JIT only needs the token to exist so `text-h1` and
    // friends are generated.
    ...typesetThemeTokens(),
  ];
  const keyframesCss = keyframesToCss(
    Object.keys(keyframes).length > 0 ? keyframes : undefined,
    "  ",
  );
  // The typeset ladder's class literals live in @velloo/schema (a `.ts` module
  // the oxide scanner never reads) and no screen JSON references them, so
  // safelist them explicitly. This is what let the ladder stop being duplicated
  // into `heading.tsx` purely to be scanned.
  const safelist = typesetSafelist()
    .map((pattern) => `@source inline("${pattern}");`)
    .join("\n");
  const themeBlock =
    lines.length === 0 && keyframesCss === ""
      ? ""
      : `@theme {\n${[...lines, keyframesCss].filter(Boolean).join("\n")}\n}`;
  return [safelist, themeBlock].filter(Boolean).join("\n\n");
}
