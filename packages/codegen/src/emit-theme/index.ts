import { dirname, join } from "node:path";
import type { Theme } from "@velloo/schema";
import { emitDtcgFile } from "./dtcg.ts";
import {
  emitGlobalsCss,
  emitTypesetCss,
  paletteShadowedSlots,
  TYPESET_CSS_FILENAME,
} from "./globals-css.ts";
import { emitTailwindConfig } from "./tailwind-config.ts";
import { emitThemeV3 } from "./v3.ts";
import { type EmitThemeFile, emitFile } from "./write-file.ts";

export type { EmitThemeFile } from "./write-file.ts";

export interface EmitThemeOptions {
  /** Directory to write into (or diff against). e.g. ../my-app */
  outputDir: string;
  /**
   * Where globals.css lands, relative to `outputDir`. Defaults to the
   * Next.js convention `app/globals.css`. Vite/Astro hosts usually want
   * `globals.css` or `src/index.css` — pass it here rather than being
   * surprised by an `app/` segment.
   */
  cssPath?: string | undefined;
  /** Skip emitting tailwind.config.ts when true. Default false. */
  cssOnly?: boolean | undefined;
  /** Whether to actually write files. Default false → returns diffs only. */
  apply?: boolean | undefined;
  /**
   * `content` globs for the emitted tailwind.config.ts. Defaults to the
   * Next.js layout (app/, components/, pages/) — Vite/Astro hosts pass
   * the globs matching their structure.
   */
  contentGlobs?: readonly string[] | undefined;
  /** Folder custom.css contents — appended verbatim to globals.css. */
  customCss?: string | undefined;
  /**
   * Target app's Tailwind major. `3` emits the v3 projection — a
   * `velloo-theme.css` (HSL-triplet vars next to the globals path, never the
   * globals file itself) plus a `velloo.preset.{ts,cjs}` the user's config
   * registers under `presets`. Default 4 (today's `@theme` globals.css).
   */
  tailwindMajor?: 3 | 4 | undefined;
}

export interface EmitThemeResult {
  files: EmitThemeFile[];
  /** Non-fatal notes about the emit — e.g. palette tokens shadowing semantic slots. */
  warnings: string[];
  /** Follow-up wiring the caller/agent must do by hand (v3 preset + @import lines). */
  notes: string[];
}

export async function emitTheme(theme: Theme, options: EmitThemeOptions): Promise<EmitThemeResult> {
  if (options.tailwindMajor === 3) return emitThemeV3(theme, options);
  const files: EmitThemeFile[] = [];
  const warnings: string[] = [];
  const shadowed = paletteShadowedSlots(theme);
  if (shadowed.length > 0) {
    warnings.push(
      `Skipped palette token${shadowed.length > 1 ? "s" : ""} ${shadowed.map((n) => `\`${n}\``).join(", ")}: ` +
        `each would emit a duplicate \`--color-<name>\` shadowing the semantic slot (the .dark override then repaints it — brand text like \`text-muted\` goes invisible on dark surfaces). ` +
        `Set the semantic slot itself (\`colors.<name>\` / \`colorsDark.<name>\`) or rename the palette token (e.g. \`brand-<name>\`).`,
    );
  }

  const cssPath = join(options.outputDir, options.cssPath ?? "app/globals.css");
  const cssRaw = emitGlobalsCss(theme, { customCss: options.customCss });
  files.push(await emitFile(cssPath, cssRaw, options.apply));

  // The typeset sheet, a sibling of globals.css (which @imports it).
  const typesetPath = join(dirname(cssPath), TYPESET_CSS_FILENAME);
  const typesetRaw = emitTypesetCss(theme);
  files.push(await emitFile(typesetPath, typesetRaw, options.apply));

  if (!options.cssOnly) {
    const tsPath = join(options.outputDir, "tailwind.config.ts");
    const tsRaw = emitTailwindConfig(options.contentGlobs);
    files.push(await emitFile(tsPath, tsRaw, options.apply));
  }

  const dtcg = await emitDtcgFile(theme, options);
  files.push(dtcg.file);
  warnings.push(...dtcg.warnings);

  return { files, warnings, notes: [] };
}
