import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

export function isTestDir(name: string): boolean {
  return name === "__tests__" || name === "fixtures";
}

/**
 * Async generator yielding every regular file under `root` (recursive).
 * Skips test directories, `node_modules/`, dotfiles, and `dist/` / `.next/` build output
 * directories. Order is deterministic (alphabetical per directory) so
 * the generated screen list is stable across machines.
 */
export async function* walkFiles(root: string): AsyncGenerator<string> {
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch {
    return;
  }
  entries.sort((a, b) => a.localeCompare(b));
  for (const name of entries) {
    if (name.startsWith(".") || isTestDir(name)) continue;
    if (name === "node_modules" || name === "dist" || name === ".next") continue;
    const full = join(root, name);
    const s = await stat(full).catch(() => null);
    if (!s) continue;
    if (s.isDirectory()) {
      yield* walkFiles(full);
    } else if (s.isFile()) {
      yield full;
    }
  }
}

export async function dirExists(path: string): Promise<boolean> {
  const s = await stat(path).catch(() => null);
  return s?.isDirectory() ?? false;
}
