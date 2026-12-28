import { readFile } from "node:fs/promises";
import type { BunPlugin } from "bun";
import { compileHostStylesheet, needsTailwind } from "./host-stylesheet.ts";
import { parsableCss } from "./parsable-css.ts";

/** Sheets a build failed on, by the CSS it was given, with what to give it instead. */
const repaired = new Map<string, string>();
const REPAIRED_LIMIT = 64;
/** Builds under way. Each may still need any repair, however many there are. */
let building = 0;

const keyOf = (path: string, css: string) => `${path}\0${Bun.hash(css)}`;

/**
 * An app stylesheet as the bundler should read it, with its Tailwind syntax
 * (`@tailwind`, `@apply`, `@theme`) expanded. A package's CSS ships built, so
 * only the app's own files are. A sheet Velloo's Tailwind can't expand is
 * bundled as written; preview_status names it.
 */
async function sheetSource(path: string): Promise<string> {
  const contents = await readFile(path, "utf8");
  if (path.includes("/node_modules/") || !needsTailwind(contents)) return contents;
  const expanded = await compileHostStylesheet(path, contents);
  return expanded.ok ? expanded.css : contents;
}

/** Loads an app's stylesheets for Bun's CSS bundler. Build through `buildWithHostStyles`. */
export function hostStylesheetPlugin(): BunPlugin {
  return {
    name: "velloo-host-stylesheet",
    setup(build) {
      build.onLoad({ filter: /\.css$/ }, async (args) => {
        const css = await sheetSource(args.path);
        return { contents: repaired.get(keyOf(args.path, css)) ?? css, loader: "css" };
      });
    },
  };
}

/**
 * Run a build that loads its stylesheets through `hostStylesheetPlugin`, and
 * when it fails on one, run it again without the statements Bun rejected.
 *
 * Between builds rather than in the plugin: Bun runs one build at a time, so a
 * plugin that waits for another never returns. A repair is remembered, so only
 * the first build of a sheet pays for it.
 */
export async function buildWithHostStyles(
  build: () => Promise<Bun.BuildOutput>,
): Promise<Bun.BuildOutput> {
  const retried = new Set<string>();
  building++;
  try {
    // Again after each repair: a sheet's imports are read only once it parses.
    for (;;) {
      let failure: { error: unknown } | undefined;
      let output: Bun.BuildOutput | undefined;
      let logs: readonly unknown[];
      try {
        output = await build();
        if (output.success) return output;
        logs = output.logs;
      } catch (error) {
        failure = { error };
        logs = error instanceof AggregateError ? error.errors : [error];
      }
      if (await repairSheets(logs, retried)) continue;
      if (failure) throw failure.error;
      if (output) return output;
    }
  } finally {
    building--;
    if (building === 0) forgetOldest();
  }
}

function forgetOldest(): void {
  for (const key of repaired.keys()) {
    if (repaired.size <= REPAIRED_LIMIT) return;
    repaired.delete(key);
  }
}

/**
 * Whether any sheet the errors point into has a repair this build hasn't been
 * run with; `retried` holds the ones it has.
 */
async function repairSheets(logs: readonly unknown[], retried: Set<string>): Promise<boolean> {
  const paths = new Set(logs.map(errorFile).filter((file) => file?.endsWith(".css")));
  let any = false;
  for (const path of paths) {
    if (!path) continue;
    const css = await sheetSource(path).catch(() => null);
    if (css === null) continue;
    const key = keyOf(path, css);
    // Failing again after its repair is some other error, which is the caller's.
    if (retried.has(key)) continue;
    // Another build may have repaired it since this one read it.
    if (!repaired.has(key)) {
      const parsable = await parsableCss(path, css);
      if (parsable === css) continue;
      repaired.set(key, parsable);
    }
    retried.add(key);
    any = true;
  }
  return any;
}

function errorFile(log: unknown): string | undefined {
  const { level, position } = (log ?? {}) as {
    level?: unknown;
    position?: { file?: unknown } | null;
  };
  return level === "error" && typeof position?.file === "string" ? position.file : undefined;
}
