import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { BUN_RUNTIME_FLAGS } from "../bun-runtime.ts";

/** How a GUI app starts this Velloo: an absolute command plus the arguments before `mcp`. */
export interface GuiLaunch {
  command: string;
  args: string[];
}

/**
 * The command a GUI app (Claude Desktop) runs to start this same Velloo.
 *
 * Such an app gets neither the user's shell PATH nor a meaningful cwd, so
 * `velloo` by name, or the npm launcher's `#!/usr/bin/env node`, would not
 * start. It also outlives upgrades, so the path must not name one version:
 * the direct install keeps every version it unpacked under `versions/`, so a
 * config pinned there would keep running the old Velloo against a design the
 * new one migrated. So:
 *
 * - the direct install runs through its `bin/velloo` wrapper (plain `/bin/sh`,
 *   and it sets the install's environment), reached through `current`;
 * - anything else runs its Bun with the CLI script, Homebrew's
 *   `Cellar/<formula>/<version>` read through the formula's `opt` link.
 */
export function guiLaunch(
  runtime: { execPath: string; script: string | undefined } = {
    execPath: process.execPath,
    script: process.argv[1],
  },
): GuiLaunch | null {
  if (!runtime.script) return null;
  // A compiled binary has no entry file on disk and takes its arguments directly.
  if (!existsSync(runtime.script))
    return { command: stablePath(realOrSelf(runtime.execPath)), args: [] };
  const script = realOrSelf(runtime.script);
  const wrapper = directWrapperFor(script);
  if (wrapper) return { command: stablePath(wrapper), args: [] };
  return {
    command: stablePath(realOrSelf(runtime.execPath)),
    args: [...BUN_RUNTIME_FLAGS, stablePath(script)],
  };
}

/**
 * Velloo's launch in an existing GUI entry: the command and every argument
 * before `mcp`. Null for an entry that doesn't start this CLI the way
 * `guiLaunch` writes it (a checkout's source, a hand-written wrapper), which a
 * refresh leaves alone.
 */
export function launchOf(entry: { command: string; args: string[] }): {
  launch: GuiLaunch;
  rest: string[];
} | null {
  const at = entry.args.indexOf("mcp");
  if (at < 0) return null;
  const launch = { command: entry.command, args: entry.args.slice(0, at) };
  const viaWrapper =
    launch.args.length === 0 && /(?:^|[/\\])velloo(?:\.cmd|\.exe)?$/.test(entry.command);
  const viaScript = launch.args.some((arg) => /[/\\]velloo[/\\](?:dist[/\\])?cli\.js$/.test(arg));
  return viaWrapper || viaScript ? { launch, rest: entry.args.slice(at) } : null;
}

/** The direct archive's `bin/velloo` for a CLI script inside it (`<root>/app/node_modules/velloo/cli.js`). */
function directWrapperFor(script: string): string | null {
  const parts = script.split(sep);
  const at = parts.lastIndexOf("app");
  if (at < 1 || parts.slice(at + 1).join("/") !== "node_modules/velloo/cli.js") return null;
  const wrapper = join(parts.slice(0, at).join(sep) || sep, "bin", "velloo");
  try {
    return readFileSync(wrapper, "utf8").startsWith("#!/bin/sh") ? wrapper : null;
  } catch {
    return null;
  }
}

/**
 * `path` through the link an upgrade moves instead of the version directory it
 * points at today: `<root>/versions/<v>/…` → `<root>/current/…` (the direct
 * install) and `<prefix>/Cellar/<f>/<v>/…` → `<prefix>/opt/<f>/…` (Homebrew).
 * Only when that link resolves to the same directory now, so a path the link
 * doesn't cover is kept as it is.
 */
function stablePath(path: string): string {
  const parts = path.split(sep);
  for (let i = parts.length - 3; i >= 1; i--) {
    let linked: string | null = null;
    if (parts[i] === "versions") linked = [...parts.slice(0, i), "current"].join(sep);
    else if (parts[i] === "Cellar" && i + 2 < parts.length)
      linked = [...parts.slice(0, i), "opt", parts[i + 1] as string].join(sep);
    if (!linked || !existsSync(linked)) continue;
    const versionDir = parts.slice(0, parts[i] === "Cellar" ? i + 3 : i + 2).join(sep);
    if (realOrSelf(linked) !== realOrSelf(versionDir)) continue;
    const tail = parts.slice(parts[i] === "Cellar" ? i + 3 : i + 2);
    return join(linked, ...tail);
  }
  return path;
}

function realOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}
