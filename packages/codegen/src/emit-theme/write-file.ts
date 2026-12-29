import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { diffFile, type FileDiff } from "../diff.ts";

export interface EmitThemeFile {
  path: string;
  contents: string;
  diff: FileDiff;
  applied: boolean;
}

/** Diff one generated file against what is on disk, and write it when `apply` says so and it changed. */
export async function emitFile(
  path: string,
  contents: string,
  apply: boolean | undefined,
): Promise<EmitThemeFile> {
  const diff = await diffFile(path, contents);
  const applied = apply === true && !diff.identical;
  if (applied) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents, "utf8");
  }
  return { path, contents, diff, applied };
}
