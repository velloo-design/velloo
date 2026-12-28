import { join } from "node:path";
import { type Look, LookSchema } from "@velloo/schema";
import type { DesignFolder } from "../design-folder.ts";
import { storeOf } from "../folder-store.ts";

/**
 * A Look's sidecar file, kept in step with its theme: written, moved and
 * removed only from inside the theme lock, so a theme and its Look never part.
 */

const lookFile = (folder: Pick<DesignFolder, "root">, name: string) =>
  join(folder.root, "looks", `${name}.json`);

export async function persistLook(folder: DesignFolder, name: string, look: Look): Promise<Look> {
  const validated = LookSchema.parse({ ...look, updatedAt: new Date().toISOString() });
  await storeOf(folder).writeJson(lookFile(folder, name), validated);
  folder.looks.set(name, validated);
  return validated;
}

/** Follow a theme rename. "night" → "Night" is one file on a disk that ignores case. */
export async function moveLook(folder: DesignFolder, from: string, to: string): Promise<void> {
  const look = folder.looks.get(from);
  if (!look) return;
  const store = storeOf(folder);
  const sameFile = from.toLowerCase() === to.toLowerCase();
  if (sameFile) await store.rename(lookFile(folder, from), lookFile(folder, to));
  await store.writeJson(lookFile(folder, to), look);
  if (!sameFile) await store.remove(lookFile(folder, from));
  folder.looks.delete(from);
  folder.looks.set(to, look);
}

export async function dropLook(folder: DesignFolder, name: string): Promise<void> {
  await storeOf(folder).remove(lookFile(folder, name));
  folder.looks.delete(name);
}
