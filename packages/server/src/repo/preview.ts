import { existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import type { FrameworkRecipe } from "@velloo/provider";
import type { HostApp } from "@velloo/schema";
import { resolveModule } from "../live/bundle-core.ts";
import { resolveAppPath } from "../project-location.ts";

/**
 * The wrapper mounted repository components render inside: the app's own
 * preview entry when it has written one, else a built-in recipe's default for
 * the framework it uses, else the app's own global stylesheets, else none. A
 * preview entry is a module whose default
 * export receives `{ children, colorScheme, theme, recipeTheme }` and returns
 * the providers, global CSS and fixtures the components need.
 */
export type PreviewEntry =
  | { kind: "file"; path: string; label: string }
  | { kind: "recipe"; recipe: FrameworkRecipe; source: string; label: string }
  /**
   * No entry written and no recipe, but the app imports global stylesheets:
   * loading them is what nearly every entry an agent wrote did first, and
   * without them its own classes render as nothing — two release evals had a
   * recreate stop at 0.92 for want of exactly this.
   */
  | { kind: "stylesheets"; source: string; label: string }
  | { kind: "none"; label: string };

const EXTENSIONS = ["tsx", "jsx", "ts", "js"];

export function previewFileCandidates(folderRoot: string, app: string | undefined): string[] {
  const names = app ? [`preview.${app}`, "preview"] : ["preview"];
  return names.flatMap((name) => EXTENSIONS.map((ext) => join(folderRoot, `${name}.${ext}`)));
}

export function resolvePreviewEntry(opts: {
  folderRoot: string;
  hostRoot: string;
  hostApp: HostApp | undefined;
  app: string | undefined;
  recipes: FrameworkRecipe[];
  /** The app's side-effect stylesheet imports, as discovery found them (host-relative `at`). */
  globalStyles?: readonly { specifier: string; at: string }[] | undefined;
}): PreviewEntry {
  const label = (path: string) => relative(opts.folderRoot, path).split(sep).join("/");
  if (opts.hostApp?.preview) {
    const path = resolveAppPath(opts.folderRoot, opts.hostApp.preview);
    if (existsSync(path)) return { kind: "file", path, label: label(path) };
  }
  for (const path of previewFileCandidates(opts.folderRoot, opts.app)) {
    if (existsSync(path)) return { kind: "file", path, label: label(path) };
  }
  const resolve = (specifier: string): string | null => {
    try {
      return resolveModule(specifier, opts.hostRoot);
    } catch {
      return null;
    }
  };
  for (const recipe of opts.recipes) {
    const source = recipe.previewModule(resolve);
    if (source) return { kind: "recipe", recipe, source, label: `${recipe.label} recipe default` };
  }
  const sheets = stylesheetPaths(opts.globalStyles ?? [], opts.hostRoot, resolve);
  if (sheets.length > 0) {
    return {
      kind: "stylesheets",
      source: stylesheetsModule(sheets),
      label: "the app's global stylesheets (no preview entry)",
    };
  }
  return { kind: "none", label: "no preview entry" };
}

/** Each stylesheet the app imports, resolved to a file; one that doesn't resolve is left out. */
function stylesheetPaths(
  styles: readonly { specifier: string; at: string }[],
  hostRoot: string,
  resolvePackage: (specifier: string) => string | null,
): string[] {
  const out: string[] = [];
  for (const { specifier, at } of styles) {
    const colon = at.lastIndexOf(":");
    const file = colon > 0 ? at.slice(0, colon) : at;
    const path = specifier.startsWith(".")
      ? join(hostRoot, dirname(file), specifier)
      : resolvePackage(specifier);
    if (path && existsSync(path) && !out.includes(path)) out.push(path);
  }
  return out;
}

/** The entry the canvas mounts for {@link PreviewEntry} `stylesheets`: the imports, and no wrapper. */
function stylesheetsModule(paths: readonly string[]): string {
  return [
    ...paths.map((path) => `import ${JSON.stringify(path.split(sep).join("/"))};`),
    "export default function Preview({ children }) {",
    "  return children;",
    "}",
    "",
  ].join("\n");
}
