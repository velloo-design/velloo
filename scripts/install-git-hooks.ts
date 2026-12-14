#!/usr/bin/env bun
/**
 * Turn on the lint-only pre-commit hook; `bun install` runs this, so a
 * formatting slip is caught before it reaches a pull request.
 *
 * It writes a shim into the clone's own hooks directory rather than setting
 * `core.hooksPath`, which would turn on the much slower pre-push gate too and
 * switch off any hook the contributor already has. A configured hooksPath or an
 * existing pre-commit hook is left alone.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SHIM = `#!/bin/sh
# Written by scripts/install-git-hooks.ts; runs the hook this checkout carries.
hook="$(git rev-parse --show-toplevel)/.githooks/pre-commit"
[ -x "$hook" ] || exit 0
exec "$hook" "$@"
`;

function git(root: string, args: string[]): string | null {
  const run = Bun.spawnSync(["git", ...args], { cwd: root, env: process.env, stderr: "ignore" });
  return run.success ? run.stdout.toString().trim() : null;
}

/** Whether the shim was written. Throws when git is missing or the hook can't be created. */
export function installPreCommit(root: string): boolean {
  // Empty only at the top of a checkout: an unpacked source archive can sit inside
  // someone else's repository. Comparing --show-toplevel with the root instead fails
  // on Windows, where one folder has both a long and an 8.3 name.
  if (git(root, ["rev-parse", "--show-prefix"]) !== "") return false;
  if (git(root, ["config", "--get", "core.hooksPath"]) !== null) return false;

  const commonDir = git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!commonDir) return false;
  const hooks = join(commonDir, "hooks");
  mkdirSync(hooks, { recursive: true });
  try {
    writeFileSync(join(hooks, "pre-commit"), SHIM, { flag: "wx", mode: 0o755 });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

if (import.meta.main && !process.env.CI) {
  try {
    if (installPreCommit(join(import.meta.dir, ".."))) {
      console.log("Enabled the pre-commit lint hook (skip it once with `git commit --no-verify`).");
    }
  } catch {
    // A missing git or a read-only checkout must not fail `bun install`.
  }
}
