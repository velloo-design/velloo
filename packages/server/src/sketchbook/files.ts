import { existsSync } from "node:fs";
import { readdir, readFile, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import type { SketchbookPending } from "@velloo/protocol";
import { EMPTY_SKETCHBOOK, type SketchbookFile, SketchbookFileSchema } from "@velloo/schema";
import { readLooks } from "../design-folder.ts";

/**
 * Sketchbooks as files: reading them, the write chain they share, and the
 * sweep of images nothing records. Apart from the module that draws and
 * captures (`sketchbook.ts`), so what only reads one (a screen's origin, the
 * lists an agent asks for) loads no browser.
 */

export const DIR = "sketchbooks";
export const IMAGE_DIR = "sketchbook";
export const ID = /^[a-z0-9][a-z0-9-]{0,60}$/;

export const fileOf = (root: string, id: string) => join(root, DIR, `${id}.json`);

/** Whether the sketchbook's file is there, readable or not. */
export const exists = (root: string, id: string) => ID.test(id) && existsSync(fileOf(root, id));

export type Read = { sketchbook: SketchbookFile; problem?: string };

export const pendingByKey = new Map<string, SketchbookPending[]>();
export const keyOf = (root: string, id: string) => `${root}\0${id}`;
export const pendingFor = (root: string, id: string): SketchbookPending[] =>
  pendingByKey.get(keyOf(root, id)) ?? [];
/** References being made per folder: like a drawn image, each is on disk before it is recorded. */
export const addingReferences = new Map<string, number>();

/** Whether any image is being drawn in the folder: it is on disk before it is recorded. */
export const drawing = (root: string): boolean =>
  (addingReferences.get(root) ?? 0) > 0 ||
  [...pendingByKey].some(([key, p]) => key.startsWith(`${root}\0`) && p.length > 0);

const chains = new Map<string, Promise<unknown>>();
export function serialize<T>(root: string, op: () => Promise<T>): Promise<T> {
  const next = (chains.get(root) ?? Promise.resolve()).then(op, op);
  chains.set(
    root,
    next.catch(() => {}),
  );
  return next;
}

/** Remove the empty folders under `dir`, and `dir` itself when it ends up empty. */
export async function pruneEmpty(dir: string): Promise<boolean> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
  if (!entries) return false;
  let left = entries.length;
  for (const e of entries) {
    if (e.isDirectory() && (await pruneEmpty(join(dir, e.name)))) left--;
  }
  if (left > 0) return false;
  await rmdir(dir).catch(() => {});
  return true;
}

export async function filesUnder(dir: string, rel: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const e of entries) {
    const path = `${rel}/${e.name}`;
    if (e.isDirectory()) out.push(...(await filesUnder(join(dir, e.name), path)));
    else out.push(path);
  }
  return out;
}

/**
 * The images the design's Looks show, which outlive the sketchbook they were
 * drawn in; null when a Look's file can't be read, so nothing is deleted
 * that it might show.
 */
export async function lookImages(root: string): Promise<Set<string> | null> {
  const { looks, problems } = await readLooks(root);
  if (problems.length > 0) return null;
  const kept = new Set<string>();
  for (const look of looks.values()) {
    for (const image of look.images) kept.add(image.path);
    for (const reference of look.references) if (reference.path) kept.add(reference.path);
  }
  return kept;
}

/**
 * Delete every sketchbook image no sketchbook or Look records: a deleted
 * sketchbook's, a removed direction's, one whose record was lost. Nothing on
 * the canvas can reach them, so they would only take up room. Skipped while
 * an image is being drawn (it lands on disk before it is recorded) and while
 * any sketchbook's or Look's file can't be read, so a file being fixed by hand
 * keeps its images. Runs on the folder's write chain.
 */
export async function sweep(root: string): Promise<void> {
  if (drawing(root)) return;
  const names = await readdir(join(root, DIR)).catch(() => [] as string[]);
  const kept = await lookImages(root);
  if (!kept) return;
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const read = await readFileOf(root, name.replace(/\.json$/, ""));
    if (!read || read.problem) return;
    for (const d of read.sketchbook.directions) {
      for (const image of d.images) kept.add(image.path);
    }
    for (const reference of read.sketchbook.references) kept.add(reference.path);
  }
  const base = join(root, "assets", IMAGE_DIR);
  for (const path of await filesUnder(base, `assets/${IMAGE_DIR}`)) {
    if (!kept.has(path)) await rm(join(root, path), { force: true });
  }
  await pruneEmpty(base);
}

/** Folders swept since the daemon started: once each, for what a hand-deleted file left. */
const swept = new Set<string>();

/** Waits for the folder's pending writes, and sweeps it the first time it is read. */
export const settled = (root: string) =>
  serialize(root, async () => {
    if (swept.has(root)) return;
    swept.add(root);
    await sweep(root).catch(() => {});
  });

export async function readFileOf(root: string, id: string): Promise<Read | null> {
  let raw: string;
  try {
    raw = await readFile(fileOf(root, id), "utf8");
  } catch {
    return null;
  }
  try {
    const parsed = SketchbookFileSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return { sketchbook: withoutDeletedScreens(root, parsed.data) };
    return {
      sketchbook: EMPTY_SKETCHBOOK,
      problem: `${DIR}/${id}.json doesn't match the schema: ${parsed.error.issues[0]?.message ?? "invalid"}`,
    };
  } catch {
    return { sketchbook: EMPTY_SKETCHBOOK, problem: `${DIR}/${id}.json isn't valid JSON` };
  }
}

/**
 * An output outlives its screen: the agent tidies away a scratch screen it
 * composed on a build board, or the person deletes one they didn't like. Left
 * in, it filled the place of the screen still to design, and `next` sent the
 * agent to a screen that isn't there. Judged on read, so undoing the delete
 * brings the record back with it.
 */
function withoutDeletedScreens(root: string, sketchbook: SketchbookFile): SketchbookFile {
  const outputs = sketchbook.outputs.filter((o) =>
    existsSync(join(root, "screens", `${o.screen}.json`)),
  );
  return outputs.length === sketchbook.outputs.length ? sketchbook : { ...sketchbook, outputs };
}

export async function readSketchbook(root: string, id: string): Promise<Read | null> {
  if (!ID.test(id)) return null;
  await settled(root);
  return readFileOf(root, id);
}

/** Every sketchbook that reads, whole, for what is read across them (the links). */
export async function readSketchbooks(
  root: string,
): Promise<{ id: string; sketchbook: SketchbookFile }[]> {
  await settled(root);
  const names = await readdir(join(root, DIR)).catch(() => [] as string[]);
  const out: { id: string; sketchbook: SketchbookFile }[] = [];
  for (const name of names) {
    const id = name.replace(/\.json$/, "");
    if (!name.endsWith(".json") || !ID.test(id)) continue;
    const read = await readFileOf(root, id);
    if (read && !read.problem) out.push({ id, sketchbook: read.sketchbook });
  }
  return out;
}
