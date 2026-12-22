import { existsSync } from "node:fs";
import { readdir, readFile, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import {
  type CreateSketchbookBody,
  formatCredits,
  type GenerateSketchbookBody,
  kindLabel,
  MICROS_PER_CREDIT,
  MOCK_KINDS,
  type SketchbookFailure,
  type SketchbookGenerateResult,
  type SketchbookPending,
  type SketchbookState,
  type SketchbookSummary,
  type UpdateSketchbookBody,
} from "@velloo/protocol";
import { err, ok, type Result } from "@velloo/result";
import {
  activeDirections,
  EMPTY_SKETCHBOOK,
  findSketchbookImage,
  inUse,
  keepsLook,
  keptLook,
  latestOf,
  PAGE_IMAGE_KINDS,
  referencesOf,
  SKETCHBOOK_STAGES,
  type SketchbookDirection,
  type SketchbookFile,
  SketchbookFileSchema,
  type SketchbookImage,
  type SketchbookReference,
  type SketchbookStage,
  sketchbookDrawPlan,
  sketchbookName,
  type Theme,
} from "@velloo/schema";
import { emitActivity } from "../activity.ts";
import type { CloudAuth } from "../cloud.ts";
import {
  describeGenerateFailure,
  fetchSketchbookKinds,
  generateSketchbookImage,
  mayHaveBeenCharged,
} from "../cloud-generate.ts";
import { readLooks, themeByName } from "../design-folder.ts";
import { howToSignIn } from "../free-account.ts";
import { writeJsonAtomic } from "../fs.ts";
import { hostHasApp } from "../host-app.ts";
import { addBoard, removeBoard } from "../mutations/api/boards.ts";
import { addFrame, moveFrame } from "../mutations/api/frames.ts";
import { removeScreen } from "../mutations/api/screens.ts";
import { badRequest, type MutationError, sketchbookNotFound } from "../mutations/errors.ts";
import type { MutationContext } from "../mutations/index.ts";
import { applyProposal, describeProposalError } from "../theme/proposal.ts";
import { capLeft } from "./cap.ts";
import { fetchSketchbookOffer, imagePrice } from "./offer.ts";
import {
  kindPrompt,
  MAX_IMAGE_PROMPT,
  PROMPTED_KINDS,
  type PromptReference,
  promptWithin,
  revisePrompt,
  withKeptLook,
} from "./prompts.ts";
import { makeReference, referenceId } from "./references.ts";

/**
 * A design's sketchbooks, one file each in `sketchbooks/<id>.json` (see
 * the schema for what a sketchbook is), so an earlier one can be reopened
 * and taken further.
 *
 * Kept out of `DesignFolder`, like `assets.json`: nothing renders from them, a
 * generation that takes minutes must not hold a lock the screens share, and a
 * corrupt file should cost that sketchbook, not the canvas. Writes are
 * serialized per folder; generation reads, draws with no lock held, and records
 * each image as it lands.
 */

const DIR = "sketchbooks";
const IMAGE_DIR = "sketchbook";
const ID = /^[a-z0-9][a-z0-9-]{0,60}$/;

const fileOf = (root: string, id: string) => join(root, DIR, `${id}.json`);

/** Whether the sketchbook's file is there, readable or not. */
const exists = (root: string, id: string) => ID.test(id) && existsSync(fileOf(root, id));

/** Sortable by when it was made, and safe as a file and folder name. */
const newSketchbookId = (): string =>
  `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

type Read = { sketchbook: SketchbookFile; problem?: string };

const brokenFile = (problem: string) => `${problem}; fix or delete the file.`;

const chains = new Map<string, Promise<unknown>>();
function serialize<T>(root: string, op: () => Promise<T>): Promise<T> {
  const next = (chains.get(root) ?? Promise.resolve()).then(op, op);
  chains.set(
    root,
    next.catch(() => {}),
  );
  return next;
}

/** Remove the empty folders under `dir`, and `dir` itself when it ends up empty. */
async function pruneEmpty(dir: string): Promise<boolean> {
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

async function filesUnder(dir: string, rel: string): Promise<string[]> {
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
async function lookImages(root: string): Promise<Set<string> | null> {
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
async function sweep(root: string): Promise<void> {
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
const settled = (root: string) =>
  serialize(root, async () => {
    if (swept.has(root)) return;
    swept.add(root);
    await sweep(root).catch(() => {});
  });

async function readFileOf(root: string, id: string): Promise<Read | null> {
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

function summary(id: string, sketchbook: SketchbookFile): SketchbookSummary {
  const images = sketchbook.directions.flatMap((d) => d.images);
  const newest = images.reduce<SketchbookImage | undefined>(
    (a, b) => (!a || b.createdAt > a.createdAt ? b : a),
    undefined,
  );
  return {
    id,
    name: sketchbookName(sketchbook),
    subject: sketchbook.subject,
    stage: sketchbook.stage,
    ...(sketchbook.updatedAt ? { updatedAt: sketchbook.updatedAt } : {}),
    agentSession: sketchbook.agentSession,
    buildBoards: sketchbook.buildBoards,
    sketchBoard: sketchbook.sketchBoard,
    ...(newest ? { cover: newest.path } : {}),
    directions: sketchbook.directions.length,
    images: images.length,
  };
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

/** Every sketchbook, the most recently changed first. */
export async function listSketchbooks(root: string): Promise<SketchbookSummary[]> {
  await settled(root);
  const names = await readdir(join(root, DIR)).catch(() => [] as string[]);
  const out: SketchbookSummary[] = [];
  for (const name of names) {
    const id = name.replace(/\.json$/, "");
    if (!name.endsWith(".json") || !ID.test(id)) continue;
    const read = await readFileOf(root, id);
    if (read && !read.problem) out.push(summary(id, read.sketchbook));
  }
  return out.sort((a, b) => (b.updatedAt ?? b.id).localeCompare(a.updatedAt ?? a.id));
}

/** Read, change and write under the folder's chain; broadcast when it lands. */
async function change<T>(
  ctx: MutationContext,
  id: string,
  fn: (sketchbook: SketchbookFile) => Result<{ next: SketchbookFile; value: T }, MutationError>,
): Promise<Result<T, MutationError>> {
  const root = ctx.folder.root;
  await settled(root);
  const result = await serialize(root, async () => {
    if (!ID.test(id)) return err(sketchbookNotFound(id));
    const read = await readFileOf(root, id);
    if (!read) return err(sketchbookNotFound(id));
    if (read.problem) return err(badRequest(brokenFile(read.problem)));
    const r = fn(read.sketchbook);
    if (!r.ok) return r;
    await writeJsonAtomic(
      fileOf(root, id),
      SketchbookFileSchema.parse({ ...r.value.next, updatedAt: new Date().toISOString() }),
    );
    return ok(r.value.value);
  });
  if (result.ok) ctx.broadcast({ type: "sketchbook-changed", id });
  return result;
}

// --- in-flight generations ----------------------------------------------------

const pendingByKey = new Map<string, SketchbookPending[]>();
const keyOf = (root: string, id: string) => `${root}\0${id}`;
const pendingFor = (root: string, id: string): SketchbookPending[] =>
  pendingByKey.get(keyOf(root, id)) ?? [];
/** References being made per folder: like a drawn image, each is on disk before it is recorded. */
const addingReferences = new Map<string, number>();

/** Whether any image is being drawn in the folder: it is on disk before it is recorded. */
const drawing = (root: string): boolean =>
  (addingReferences.get(root) ?? 0) > 0 ||
  [...pendingByKey].some(([key, p]) => key.startsWith(`${root}\0`) && p.length > 0);

/**
 * Show a direction's draw of one kind as pending: `left` counts it down as
 * each image lands or fails, and the entry goes once none is left.
 */
function track(ctx: MutationContext, id: string, entry: SketchbookPending) {
  const key = keyOf(ctx.folder.root, id);
  pendingByKey.set(key, [...(pendingByKey.get(key) ?? []), entry]);
  ctx.broadcast({ type: "sketchbook-changed", id });
  const set = (next: SketchbookPending | null) => {
    const all = pendingByKey.get(key) ?? [];
    pendingByKey.set(
      key,
      next ? all.map((p) => (p === entry ? next : p)) : all.filter((p) => p !== entry),
    );
    if (next) entry = next;
    ctx.broadcast({ type: "sketchbook-changed", id });
  };
  return {
    left(count: number, stopping = entry.stopping) {
      if (!(pendingByKey.get(key) ?? []).includes(entry)) return;
      set(count > 0 ? { ...entry, count, ...(stopping ? { stopping } : {}) } : null);
    },
  };
}

const failuresByKey = new Map<string, SketchbookFailure[]>();
let failureSeq = 0;

function failuresOf(root: string, id: string): SketchbookFailure[] {
  return failuresByKey.get(keyOf(root, id)) ?? [];
}

function setFailures(ctx: MutationContext, id: string, next: SketchbookFailure[]) {
  const key = keyOf(ctx.folder.root, id);
  if (next.length > 0) failuresByKey.set(key, next);
  else failuresByKey.delete(key);
  ctx.broadcast({ type: "sketchbook-changed", id });
}

/** A draw in progress. `gone`: its sketchbook was deleted, so what lands is thrown away. */
interface SketchbookRun {
  gone: boolean;
  stop(gone?: boolean): void;
}

/**
 * Sketchbooks deleted since the daemon started, by `keyOf`: a draw still in its
 * checks when its sketchbook went (asking the cloud for its kinds) has no run
 * for the delete to stop, so it looks here before it sends anything.
 */
const deleted = new Set<string>();

/** Failures being drawn again, by folder, sketchbook and failure id. */
const retrying = new Set<string>();

/** The draws running on a sketchbook, each stopped by setting its flag. */
const runsByKey = new Map<string, Set<SketchbookRun>>();
/** Draws still finishing for each sketchbook, so a delete can wait them out. */
const runDone = new Map<string, Set<Promise<unknown>>>();

/**
 * Stop the sketchbook's draws: the images not yet sent to the image model
 * are dropped; the ones it already has still land, being paid for.
 */
export function stopSketchbookDraws(
  ctx: MutationContext,
  id: string,
): Result<{ stopped: number }, MutationError> {
  if (!exists(ctx.folder.root, id)) return err(sketchbookNotFound(id));
  const runs = runsByKey.get(keyOf(ctx.folder.root, id));
  let stopped = 0;
  for (const run of runs ?? []) {
    run.stop();
    stopped++;
  }
  return ok({ stopped });
}

/** Forget one failed image, without drawing it. */
export function dismissSketchbookFailure(
  ctx: MutationContext,
  id: string,
  failure: string,
): Result<{ dismissed: true }, MutationError> {
  if (!exists(ctx.folder.root, id)) return err(sketchbookNotFound(id));
  const all = failuresOf(ctx.folder.root, id);
  if (!all.some((f) => f.id === failure)) {
    return err(badRequest(`There is no failed image "${failure}" on this sketchbook.`));
  }
  setFailures(
    ctx,
    id,
    all.filter((f) => f.id !== failure),
  );
  return ok({ dismissed: true });
}

/** Draw one failed image again, the same way it was asked for. */
export async function retrySketchbookFailure(
  ctx: MutationContext,
  cloud: CloudAuth | undefined,
  id: string,
  failure: string,
  onStart?: () => void,
): Promise<Result<SketchbookGenerateResult, MutationError>> {
  if (!exists(ctx.folder.root, id)) return err(sketchbookNotFound(id));
  const found = failuresOf(ctx.folder.root, id).find((f) => f.id === failure);
  if (!found) return err(badRequest(`There is no failed image "${failure}" on this sketchbook.`));
  // The failure stays until the draw is under way, so a second Retry in that
  // window would find it too and draw (and charge) it twice.
  const key = `${keyOf(ctx.folder.root, id)}\0${failure}`;
  if (retrying.has(key)) {
    return err(badRequest(`The failed image "${failure}" is already being drawn again.`));
  }
  retrying.add(key);
  try {
    return await generateSketchbook(ctx, cloud, id, found.retry, {
      retry: failure,
      ...(onStart ? { onStart } : {}),
    });
  } finally {
    retrying.delete(key);
  }
}

export async function sketchbookState(root: string, id: string): Promise<SketchbookState | null> {
  const read = await readSketchbook(root, id);
  if (!read) return null;
  return {
    id,
    sketchbook: read.sketchbook,
    pending: pendingFor(root, id),
    failures: failuresOf(root, id),
    promptChars: promptChars(read.sketchbook),
    ...(read.problem ? { problem: brokenFile(read.problem) } : {}),
  };
}

/** The longest prompt each kind of image would be sent with now. */
function promptChars(sketchbook: SketchbookFile): Record<string, number> {
  const brief = sketchbook.brief;
  const active = activeDirections(sketchbook);
  const ask = sketchbook.inspiration.custom;
  const longest = (kind: string) =>
    brief
      ? active
          .filter((d) => d.picked)
          .map(
            (d) =>
              kindPrompt(
                kind,
                brief,
                d,
                attachmentsFor(sketchbook, d, kind, MAX_ATTACHED, { ask }).options,
              )?.length ?? 0,
          )
          .reduce((a, b) => Math.max(a, b), 0)
      : 0;
  return Object.fromEntries(PROMPTED_KINDS.map((k) => [k, longest(k)]));
}

/** The mood board an image of `kind` is drawn from: the direction's current one, when it has one. */
const boardFor = (d: SketchbookDirection, kind: string) =>
  kind === "moodboard" ? undefined : latestOf(inUse(d), "moodboard");

/**
 * The inspiration a page is drawn from beside its mood board: the latest
 * image of each other kind that isn't a page, newest first.
 */
function inspirationFor(direction: SketchbookDirection, kind: string): SketchbookImage[] {
  if (!PAGE_IMAGE_KINDS.includes(kind)) return [];
  const d = inUse(direction);
  const kinds = [...new Set(d.images.map((i) => i.kind))].filter(
    (k) => k !== "moodboard" && !PAGE_IMAGE_KINDS.includes(k),
  );
  return kinds
    .flatMap((k) => [latestOf(d, k)].filter((i) => i !== undefined))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** The most images a cloud takes with one prompt. */
const MAX_ATTACHED = 3;

/**
 * The images sent with a direction's image of `kind`, in order, and what the
 * prompt says of them: its mood board, then its references, cut to the `max` the kind takes
 * and to the references whose words still fit the prompt's `limit`.
 */
function attachmentsFor(
  sketchbook: SketchbookFile,
  d: SketchbookDirection,
  kind: string,
  max: number,
  words: { focus?: string | undefined; ask?: string | undefined } = {},
  limit = MAX_IMAGE_PROMPT,
): { paths: string[]; board?: SketchbookImage; options: Parameters<typeof kindPrompt>[3] } {
  const board = max > 0 ? boardFor(d, kind) : undefined;
  const art = [...(board ? [board] : []), ...(max > 0 ? inspirationFor(d, kind) : [])].slice(
    0,
    max,
  );
  const paths = art.map((i) => i.path);
  const references: (PromptReference & { path: string })[] = [];
  for (const ref of referencesOf(sketchbook, d)) {
    if (paths.length + references.length >= max) break;
    references.push({ note: ref.note, url: ref.url, path: ref.path });
  }
  const options = (refs: PromptReference[]) => ({
    fromBoard: art.length > 0,
    art: art.map((i) => kindLabel(i.kind).toLowerCase()),
    subject: sketchbook.subject,
    focus: words.focus,
    ask: words.ask,
    references: refs,
  });
  // A page drawn from words alone has the least room: references go from the last.
  const brief = sketchbook.brief;
  while (
    brief &&
    references.length > 0 &&
    (kindPrompt(kind, brief, d, options(references))?.length ?? 0) > limit
  ) {
    references.pop();
  }
  return {
    paths: [...paths, ...references.map((r) => r.path)],
    ...(board ? { board } : {}),
    options: options(references),
  };
}

// --- edits -------------------------------------------------------------------

const stageIndex = (s: SketchbookStage) => SKETCHBOOK_STAGES.indexOf(s);
/** Move the stage forward to `to`, never back (going back is the person's call). */
const atLeast = (current: SketchbookStage, to: SketchbookStage): SketchbookStage =>
  stageIndex(current) >= stageIndex(to) ? current : to;

/** Begin a new sketchbook, beside any the design already has. */
export async function createSketchbook(
  ctx: MutationContext,
  body: CreateSketchbookBody &
    Pick<UpdateSketchbookBody, "agentSession"> &
    Pick<SketchbookFile, "startedInChat"> = {},
): Promise<Result<SketchbookState, MutationError>> {
  const root = ctx.folder.root;
  await settled(root);
  const kept = keptFrom(ctx, body);
  if (!kept.ok) return kept;
  const id = newSketchbookId();
  const now = new Date().toISOString();
  const sketchbook = SketchbookFileSchema.parse({
    version: 1,
    stage: "brief",
    name: body.name ?? "",
    subject: body.subject ?? "page",
    // A Look is explored for the app when there is one: no page needs picking.
    origin:
      body.origin ?? (body.subject === "look" ? (hostHasApp(ctx) ? "existing" : "new") : null),
    page: body.page ?? null,
    ...(body.scope ? { scope: body.scope } : {}),
    ...(body.changes?.trim() ? { changes: body.changes.trim() } : {}),
    ...(body.request?.trim() ? { request: body.request.trim() } : {}),
    ...(body.component?.trim() ? { component: body.component.trim() } : {}),
    ...kept.value,
    agentSession: body.agentSession ?? null,
    ...(body.startedInChat ? { startedInChat: true } : {}),
    createdAt: now,
    updatedAt: now,
  });
  await serialize(root, () => writeJsonAtomic(fileOf(root, id), sketchbook));
  ctx.broadcast({ type: "sketchbook-changed", id });
  emitActivity(ctx, "update_sketchbook", {});
  return ok({ id, sketchbook, pending: [], failures: [], promptChars: promptChars(sketchbook) });
}

/**
 * The board a sketchbook starts from and the Look it keeps, checked against
 * the design: a Look left out is the board's own, so "follow this board"
 * needs only the board.
 */
function keptFrom(
  ctx: MutationContext,
  body: { board?: string | null | undefined; look?: string | null | undefined },
): Result<{ board?: string | null; look?: string | null }, MutationError> {
  const out: { board?: string | null; look?: string | null } = {};
  if (body.board !== undefined) {
    if (body.board !== null && !ctx.folder.boards.has(body.board)) {
      return err(badRequest(`There's no board "${body.board}".`));
    }
    out.board = body.board;
  }
  const look =
    body.look !== undefined
      ? body.look
      : body.board
        ? (ctx.folder.boards.get(body.board)?.theme ?? "default")
        : undefined;
  if (look !== undefined) {
    if (look !== null && !ctx.folder.themes.has(look)) {
      const known = [...ctx.folder.themes.keys()].map((t) => `"${t}"`).join(", ");
      return err(badRequest(`There's no Look "${look}"; the design's are ${known}.`));
    }
    out.look = look;
  }
  return ok(out);
}

export async function updateSketchbook(
  ctx: MutationContext,
  id: string,
  body: UpdateSketchbookBody,
): Promise<Result<SketchbookFile, MutationError>> {
  const root = ctx.folder.root;
  const added: SketchbookReference[] = [];
  let failed: MutationError | undefined;
  const additions = body.references?.filter((p) => !p.remove) ?? [];
  if (additions.length > 0) {
    const read = await readSketchbook(root, id);
    if (!read) return err(sketchbookNotFound(id));
    const taken = read.sketchbook.references.map((r) => r.id);
    const fresh = additions.filter((p) => !(p.id && taken.includes(p.id)));
    if (fresh.length > 0) {
      addingReferences.set(root, (addingReferences.get(root) ?? 0) + 1);
      try {
        for (const patch of fresh) {
          const refId =
            patch.id ??
            referenceId(patch.url ?? patch.path?.split("/").pop() ?? patch.captureId ?? "ref", [
              ...taken,
              ...added.map((r) => r.id),
            ]);
          const made = await makeReference(ctx, id, refId, patch);
          if (!made.ok) {
            failed = made.error;
            break;
          }
          added.push(made.value);
        }
      } finally {
        addingReferences.set(root, (addingReferences.get(root) ?? 1) - 1);
      }
    }
  }
  // A layout sketch a direction no longer shows (the direction removed, or
  // another screen recorded in its place) goes, unless it became a screen of
  // the design's or another direction still shows it.
  const replaced = (d: SketchbookDirection): boolean =>
    Boolean(body.removeDirections?.includes(d.id)) ||
    (body.directions ?? []).some(
      (p) => p.id === d.id && p.sketch !== undefined && p.sketch !== d.sketch,
    );
  const sketches =
    body.removeDirections?.length || body.directions?.some((p) => p.sketch !== undefined)
      ? ((await readSketchbook(root, id))?.sketchbook.directions ?? []).flatMap((d) =>
          d.sketch && replaced(d) ? [d.sketch] : [],
        )
      : [];
  const edited = failed ? err(failed) : await editSketchbook(ctx, id, body, added);
  if (edited.ok && sketches.length > 0) {
    const shown = new Set(edited.value.directions.flatMap((d) => (d.sketch ? [d.sketch] : [])));
    await dropSketches(
      ctx,
      sketches.filter((s) => !shown.has(s)),
      edited.value,
    );
  }
  const r = edited.ok ? await withSketchBoard(ctx, id, edited.value) : edited;
  // A removed direction's images go with it, a removed reference's image with
  // it, and the files of references that were made but not recorded.
  if (
    body.removeDirections?.length ||
    body.references?.some((p) => p.remove) ||
    (!r.ok && added.length > 0)
  ) {
    await serialize(root, () => sweep(root));
  }
  return r;
}

function editSketchbook(
  ctx: MutationContext,
  id: string,
  body: UpdateSketchbookBody,
  added: SketchbookReference[] = [],
): Promise<Result<SketchbookFile, MutationError>> {
  return change(ctx, id, (current) => {
    const kept = keptFrom(ctx, body);
    if (!kept.ok) return kept;
    let directions = [...current.directions];
    let references = [...current.references];
    for (const patch of body.references ?? []) {
      const at = patch.id === undefined ? -1 : references.findIndex((r) => r.id === patch.id);
      if (at < 0) {
        if (patch.remove) return err(badRequest(`There's no reference "${patch.id}" to remove.`));
        continue;
      }
      if (patch.remove) references.splice(at, 1);
      else if (patch.note !== undefined) {
        references[at] = { ...(references[at] as SketchbookReference), note: patch.note.trim() };
      }
    }
    references = [...references, ...added];
    const refIds = new Set(references.map((r) => r.id));
    // A removed reference goes from every direction that named it.
    directions = directions.map((d) =>
      d.references.every((r) => refIds.has(r))
        ? d
        : { ...d, references: d.references.filter((r) => refIds.has(r)) },
    );
    for (const patch of body.directions ?? []) {
      const i = directions.findIndex((d) => d.id === patch.id);
      if (i < 0) {
        if (!patch.title || !patch.description) {
          return err(
            badRequest(
              `Direction "${patch.id}" is new, so it needs a title and a description (the look in words: palette with hex values, type, texture, imagery, motifs).`,
            ),
          );
        }
        directions.push({
          id: patch.id,
          title: patch.title,
          description: patch.description,
          layout: patch.layout ?? "",
          dropped: patch.dropped ?? false,
          picked: patch.picked ?? true,
          toMocks: patch.toMocks ?? true,
          toScreens: patch.toScreens ?? true,
          toDesign: patch.toDesign ?? true,
          images: [],
          proposal: patch.proposal ?? null,
          references: patch.references ?? [],
          sketch: patch.sketch ?? null,
        });
      } else {
        const d = directions[i] as SketchbookDirection;
        directions[i] = {
          ...d,
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.description !== undefined ? { description: patch.description } : {}),
          ...(patch.layout !== undefined ? { layout: patch.layout } : {}),
          ...(patch.dropped !== undefined ? { dropped: patch.dropped } : {}),
          ...(patch.picked !== undefined ? { picked: patch.picked } : {}),
          ...(patch.toMocks !== undefined ? { toMocks: patch.toMocks } : {}),
          ...(patch.toScreens !== undefined ? { toScreens: patch.toScreens } : {}),
          ...(patch.toDesign !== undefined ? { toDesign: patch.toDesign } : {}),
          ...(patch.proposal !== undefined ? { proposal: patch.proposal } : {}),
          ...(patch.references !== undefined ? { references: patch.references } : {}),
          ...(patch.sketch !== undefined ? { sketch: patch.sketch } : {}),
        };
      }
      if (patch.sketch && !ctx.folder.screens.has(patch.sketch)) {
        return err(
          badRequest(
            `There's no screen "${patch.sketch}" to show direction "${patch.id}"'s layout: compose it first (compose { screenId, mode: "replace", jsx }), then name it here.`,
          ),
        );
      }
      const unknownRef = patch.references?.find((r) => !refIds.has(r));
      if (unknownRef !== undefined) {
        return err(
          badRequest(
            `There's no reference "${unknownRef}"; the sketchbook's are ${[...refIds].map((r) => `"${r}"`).join(", ") || "none yet (add one with references: [{ url | path, note }])"}.`,
          ),
        );
      }
      if (patch.proposal) {
        const applied = applyProposal(themeByName(ctx.folder), patch.proposal);
        if (!applied.ok) {
          return err(
            badRequest(
              `Direction "${patch.id}"'s proposal doesn't apply to the theme: ${describeProposalError(applied.error)}. It takes set_theme's forms: tokens as dotted paths ("colors.primary.DEFAULT"), fonts as { role, family, google }.`,
            ),
          );
        }
      }
    }
    const subject = body.subject ?? current.subject;
    if (body.brief && subject === "page" && !body.brief.page.trim()) {
      return err(
        badRequest(
          'The brief names the page being designed (`page`: "the landing page"); a sketchbook exploring a Look alone is `subject: "look"`.',
        ),
      );
    }
    for (const change of body.images ?? []) {
      const at = directions.findIndex((d) => d.images.some((i) => i.path === change.path));
      const d = directions[at];
      if (!d) {
        return err(badRequest(`"${change.path}" isn't one of the sketchbook's images.`));
      }
      directions[at] = {
        ...d,
        images: d.images.map((i) =>
          i.path === change.path ? { ...i, excluded: change.excluded } : i,
        ),
      };
    }
    let retired = current.retired;
    if (body.removeDirections?.length) {
      const gone = new Set(body.removeDirections);
      retired = retire(
        retired,
        directions.filter((d) => gone.has(d.id)).flatMap((d) => d.images.map((i) => i.path)),
      );
      directions = directions.filter((d) => !gone.has(d.id));
    }
    const outputs = current.outputs.filter((o) => directions.some((d) => d.id === o.direction));
    const at = new Date().toISOString();
    for (const o of body.outputs ?? []) {
      const direction = o.image
        ? findSketchbookImage({ directions }, o.image)?.direction
        : directions.find((d) => d.id === o.direction);
      if (!direction || (o.image && o.direction && o.direction !== direction.id)) {
        return err(
          badRequest(
            o.image
              ? `There is no image "${o.image}"${o.direction ? ` in direction "${o.direction}"` : ""}; an output names the direction its screen was designed from, and optionally the image it mostly follows.`
              : `An output names the \`direction\` its screen was designed from${o.direction ? `; there is no direction "${o.direction}"` : ""}.`,
          ),
        );
      }
      if (!ctx.folder.screens.has(o.screen)) {
        return err(
          badRequest(`There is no screen "${o.screen}"; record a screen once it is composed.`),
        );
      }
      const record = {
        screen: o.screen,
        direction: direction.id,
        ...(o.image ? { image: o.image } : {}),
        at,
      };
      const i = outputs.findIndex((x) => x.screen === o.screen);
      if (i < 0) outputs.push(record);
      else outputs[i] = record;
    }
    let stage = body.stage ?? current.stage;
    // Writing the brief or the first directions moves the sketchbook on, so the
    // canvas follows the agent without a separate stage call.
    if (body.stage === undefined) {
      if (body.brief) stage = atLeast(stage, "brief");
      if (directions.length > 0 && current.directions.length === 0) {
        stage = atLeast(stage, "directions");
      }
    }
    const next: SketchbookFile = {
      ...current,
      stage,
      name: body.name ?? current.name,
      subject,
      origin: body.origin === undefined ? (body.brief?.origin ?? current.origin) : body.origin,
      page: body.page === undefined ? current.page : body.page,
      directionCount: body.directionCount ?? current.directionCount,
      scope: body.scope ?? current.scope,
      changes: body.changes ?? current.changes,
      board: kept.value.board === undefined ? current.board : kept.value.board,
      look: kept.value.look === undefined ? current.look : kept.value.look,
      agentSession: body.agentSession === undefined ? current.agentSession : body.agentSession,
      brief: body.brief ?? current.brief,
      directions,
      references,
      inspiration: body.inspiration
        ? { kinds: [...new Set(body.inspiration.kinds)], custom: body.inspiration.custom.trim() }
        : current.inspiration,
      mockCount: body.mockCount ?? current.mockCount,
      screenCount: body.screenCount ?? current.screenCount,
      models: { ...current.models, ...body.models },
      outputs,
      retired,
      generateImages:
        body.generateImages === undefined ? current.generateImages : body.generateImages,
      // A new cap keeps what was already spent under the old one.
      agentDecides:
        body.agentDecides === undefined
          ? current.agentDecides
          : body.agentDecides && {
              maxCredits: body.agentDecides.maxCredits,
              spentMicros: current.agentDecides?.spentMicros ?? 0,
            },
    };
    emitActivity(ctx, "update_sketchbook", {});
    return ok({ next, value: next });
  });
}

/**
 * The theme a direction proposes: its proposal over `base`
 * (default the design's theme), in memory. Err says why there is none.
 */
export async function proposalTheme(
  ctx: MutationContext,
  id: string,
  direction: string,
  base?: string,
): Promise<Result<Theme, string>> {
  const read = await readSketchbook(ctx.folder.root, id);
  if (!read || read.problem) return err(`There's no sketchbook "${id}".`);
  const proposal = read.sketchbook.directions.find((d) => d.id === direction)?.proposal;
  if (!proposal) return err(`Direction "${direction}" has no proposed tokens yet.`);
  const applied = applyProposal(themeByName(ctx.folder, base), proposal);
  return applied.ok ? ok(applied.value) : err(describeProposalError(applied.error));
}

/** Record a build: the boards its screens go on, by direction, and what the person added. */
export function recordBuild(
  ctx: MutationContext,
  id: string,
  build: { boards: Record<string, string>; notes: string | undefined },
): Promise<Result<SketchbookFile, MutationError>> {
  return change(ctx, id, (current) => {
    const next: SketchbookFile = {
      ...current,
      stage: "screens",
      buildBoards: { ...current.buildBoards, ...build.boards },
      buildNotes: build.notes?.trim() ?? current.buildNotes,
    };
    return ok({ next, value: next });
  });
}

/** Boards a build made before it failed, recorded without moving the stage on. */
export function recordBuildBoards(
  ctx: MutationContext,
  id: string,
  boards: Record<string, string>,
): Promise<Result<SketchbookFile, MutationError>> {
  return change(ctx, id, (current) => {
    const next: SketchbookFile = {
      ...current,
      buildBoards: { ...current.buildBoards, ...boards },
    };
    return ok({ next, value: next });
  });
}

/**
 * A screen that lands on a direction's build board while the agent works is
 * linked to that direction while it has fewer screens recorded than the
 * sketchbook asks for — the agent is told to record each output, and this
 * catches the one it forgot. When more than one screen is unaccounted for,
 * the agent records them itself, so nothing is guessed.
 */
export async function linkBuiltScreens(ctx: MutationContext, boardId: string): Promise<void> {
  const board = ctx.folder.boards.get(boardId);
  if (!board) return;
  for (const { id, sketchbook } of await readSketchbooks(ctx.folder.root)) {
    if (sketchbook.stage !== "screens") continue;
    const direction = Object.entries(sketchbook.buildBoards).find(([, b]) => b === boardId)?.[0];
    if (direction === undefined) continue;
    const built = new Set(sketchbook.outputs.map((o) => o.screen));
    const recorded = sketchbook.outputs.filter((o) => o.direction === direction).length;
    const screens = [
      ...new Set(board.frames.map((f) => f.screen).filter((s) => ctx.folder.screens.has(s))),
    ].filter((s) => !built.has(s));
    const [screen] = screens;
    if (recorded >= sketchbook.screenCount || screens.length !== 1 || !screen) continue;
    await editSketchbook(ctx, id, { outputs: [{ screen, direction }] });
  }
}

/** Board names are short; the sketchbook's name is cut to fit. */
const sketchBoardName = (sketchbook: SketchbookFile): string => {
  const name = sketchbookName(sketchbook);
  return `${name.length > 40 ? `${name.slice(0, 39)}…` : name} · Layouts`;
};

/**
 * Give a sketchbook that keeps the look, once it has directions, the board
 * its layout sketches go on, pinned to the kept Look (again, if the person
 * deleted it).
 */
async function withSketchBoard(
  ctx: MutationContext,
  id: string,
  sketchbook: SketchbookFile,
): Promise<Result<SketchbookFile, MutationError>> {
  const r = await ensureSketchBoard(ctx, id, sketchbook);
  if (r.ok) await placeSketches(ctx, r.value);
  return r;
}

/**
 * Every recorded sketch framed on the layouts board. An agent may compose its
 * sketches before it writes the directions that make the board, and compose
 * then places each on a board of its own making; a board that holds nothing
 * but this sketchbook's sketches gives them up, and goes once it is empty. A
 * sketch the person framed on a board of theirs keeps that frame too.
 */
async function placeSketches(ctx: MutationContext, sketchbook: SketchbookFile): Promise<void> {
  const boardId = sketchbook.sketchBoard;
  if (!boardId || !ctx.folder.boards.has(boardId)) return;
  const sketches = new Set(
    activeDirections(sketchbook).flatMap((d) =>
      d.sketch && ctx.folder.screens.has(d.sketch) ? [d.sketch] : [],
    ),
  );
  const onBoard = () => new Set(ctx.folder.boards.get(boardId)?.frames.map((f) => f.screen) ?? []);
  for (const screenId of sketches) {
    if (onBoard().has(screenId)) continue;
    const stray = [...ctx.folder.boards.values()].find(
      (b) =>
        b.id !== boardId &&
        b.frames.some((f) => f.screen === screenId) &&
        b.frames.every((f) => sketches.has(f.screen)),
    );
    const frame = stray?.frames.find((f) => f.screen === screenId);
    const placed =
      stray && frame
        ? await moveFrame(ctx, { boardId: stray.id, frameId: frame.id, toBoardId: boardId })
        : await addFrame(ctx, { boardId, screenId, w: 1440, h: 900, fit: "content" });
    if (!placed.ok) {
      console.error(`velloo: could not place sketch ${screenId}`, placed.error);
      continue;
    }
    if (stray && disposable(ctx, stray.id)) {
      const removed = await removeBoard(ctx, { boardId: stray.id });
      if (!removed.ok) console.error(`velloo: could not remove board ${stray.id}`, removed.error);
    }
  }
}

/**
 * A board left with nothing of anyone's on it: no frames, notes, arrows or
 * groups, and not the design's default. Compose's own board for a stray sketch
 * is that; a board the person made and wrote on is not, even once its
 * sketches have moved to the layouts board.
 */
function disposable(ctx: MutationContext, boardId: string): boolean {
  const board = ctx.folder.boards.get(boardId);
  return (
    board !== undefined &&
    board.frames.length === 0 &&
    board.groups.length === 0 &&
    (board.edges?.length ?? 0) === 0 &&
    (ctx.folder.notes.get(boardId)?.length ?? 0) === 0 &&
    ctx.folder.config.defaultBoard !== boardId
  );
}

async function ensureSketchBoard(
  ctx: MutationContext,
  id: string,
  sketchbook: SketchbookFile,
): Promise<Result<SketchbookFile, MutationError>> {
  if (!keepsLook(sketchbook) || activeDirections(sketchbook).length === 0) return ok(sketchbook);
  if (sketchbook.sketchBoard && ctx.folder.boards.has(sketchbook.sketchBoard)) {
    return ok(sketchbook);
  }
  const look = keptLook(sketchbook);
  const made = await addBoard(ctx, {
    name: sketchBoardName(sketchbook),
    ...(look === "default" ? {} : { theme: look }),
  });
  // The directions are saved already: a board that couldn't be made is
  // made by the next update, and this one still succeeded.
  if (!made.ok) {
    console.error("velloo: could not make the layouts board", made.error);
    return ok(sketchbook);
  }
  const boardId = made.value.boardId;
  // Another update may have made one while this one was being made.
  const set = await change(ctx, id, (current) => {
    const held = current.sketchBoard && ctx.folder.boards.has(current.sketchBoard);
    const next = held ? current : { ...current, sketchBoard: boardId };
    return ok({ next, value: { next, spare: held } });
  });
  if (!set.ok) return set;
  if (set.value.spare) {
    const removed = await removeBoard(ctx, { boardId });
    if (!removed.ok) console.error(`velloo: could not remove board ${boardId}`, removed.error);
  }
  return ok(set.value.next);
}

/**
 * Remove layout sketches nothing else holds: one placed on a board, or
 * recorded as a screen built from the sketchbook, is the design's now.
 */
async function dropSketches(
  ctx: MutationContext,
  screens: string[],
  sketchbook: Pick<SketchbookFile, "outputs" | "sketchBoard">,
): Promise<void> {
  const placed = new Set(
    [...ctx.folder.boards.values()]
      .filter((b) => b.id !== sketchbook.sketchBoard)
      .flatMap((b) => b.frames.map((f) => f.screen)),
  );
  const built = new Set(sketchbook.outputs.map((o) => o.screen));
  for (const screenId of screens) {
    if (placed.has(screenId) || built.has(screenId) || !ctx.folder.screens.has(screenId)) continue;
    const removed = await removeScreen(ctx, { screenId });
    // A design's last screen stays, sketch or not.
    if (!removed.ok && removed.error.kind !== "LastScreen") {
      console.error(`velloo: could not remove sketch ${screenId}`, removed.error);
    }
  }
}

/**
 * Delete a sketchbook and every image drawn for it. The person confirms
 * this on the canvas; the screens it built stay.
 */
export async function deleteSketchbook(
  ctx: MutationContext,
  id: string,
): Promise<Result<{ deleted: true }, MutationError>> {
  const root = ctx.folder.root;
  const read = await readSketchbook(root, id);
  if (!read) return err(sketchbookNotFound(id));
  if (!read.problem) {
    await dropSketches(
      ctx,
      read.sketchbook.directions.flatMap((d) => (d.sketch ? [d.sketch] : [])),
      read.sketchbook,
    );
    // The layouts board goes once nothing the person kept is on it.
    const board = read.sketchbook.sketchBoard
      ? ctx.folder.boards.get(read.sketchbook.sketchBoard)
      : undefined;
    if (board && board.frames.length === 0) {
      const removed = await removeBoard(ctx, { boardId: board.id });
      if (!removed.ok) console.error(`velloo: could not remove board ${board.id}`, removed.error);
    }
  }
  // What hasn't gone to the image model yet never will: it would be charged
  // for a sketchbook that no longer exists.
  deleted.add(keyOf(root, id));
  for (const run of runsByKey.get(keyOf(root, id)) ?? []) run.stop(true);
  await serialize(root, async () => {
    // A Look keeps what it shows; without knowing what that is, every image stays.
    const kept = await lookImages(root);
    if (kept) {
      const own = await filesUnder(
        join(root, "assets", IMAGE_DIR, id),
        `assets/${IMAGE_DIR}/${id}`,
      );
      for (const path of own) {
        if (!kept.has(path)) await rm(join(root, path), { force: true });
      }
    }
    await rm(fileOf(root, id), { force: true });
    await sweep(root);
  });
  failuresByKey.delete(keyOf(root, id));
  // The images the model already had land after this and are deleted as they
  // do; once the last has, take the folder they leave.
  const finishing = [...(runDone.get(keyOf(root, id)) ?? [])];
  if (finishing.length > 0) {
    void Promise.allSettled(finishing).then(() =>
      serialize(root, async () => {
        if (await readFileOf(root, id)) return;
        await pruneEmpty(join(root, "assets", IMAGE_DIR, id));
        await pruneEmpty(join(root, "assets", IMAGE_DIR));
      }),
    );
  }
  ctx.broadcast({ type: "sketchbook-changed", id });
  emitActivity(ctx, "delete_sketchbook", {});
  return ok({ deleted: true });
}

// --- the agent's cap ----------------------------------------------------------

/**
 * Take `micros` from the cap of a sketchbook the agent decides on, before the
 * draw is sent: two draws at once would otherwise each see the same credits
 * left. Returns what was held, to settle once the real charge is known; a
 * daemon that stops in between leaves it counted, which errs on the cap's side.
 */
export function holdCredits(
  ctx: MutationContext,
  id: string,
  micros: number | undefined,
): Promise<Result<number, MutationError>> {
  return change(ctx, id, (current) => {
    const decides = current.agentDecides;
    // Taken back while the draw was being checked: the person said to stop deciding.
    if (!decides) {
      return err(
        badRequest(
          "The person took the choices back, so nothing was drawn: read get_sketchbook for what to do now.",
        ),
      );
    }
    if (micros === undefined) {
      return err(
        badRequest(
          "velloo-cloud didn't say what this image costs, so it can't be held to the person's cap: nothing was drawn. Go on without it, or ask them.",
        ),
      );
    }
    const left = capLeft(decides);
    if (micros > left) {
      return err(
        badRequest(
          `This would cost ${formatCredits(micros)} and ${formatCredits(left)} of the ${formatCredits(decides.maxCredits * MICROS_PER_CREDIT)} the person allowed are left: nothing was drawn. Draw fewer images, use a cheaper kind, or go on without (a screen can be designed from a direction's words). Only the person raises the cap.`,
        ),
      );
    }
    const agentDecides = { ...decides, spentMicros: decides.spentMicros + micros };
    return ok({ next: { ...current, agentDecides }, value: micros });
  });
}

/** Replace what {@link holdCredits} held with what the draw came to. */
export async function settleCredits(
  ctx: MutationContext,
  id: string,
  held: number,
  charged: number,
): Promise<void> {
  if (held === charged) return;
  // Deleted meanwhile, or the choices taken back: there is no cap left to settle.
  await change(ctx, id, (current) => {
    const decides = current.agentDecides;
    if (!decides) return ok({ next: current, value: undefined });
    const spentMicros = Math.max(0, decides.spentMicros - held + charged);
    return ok({
      next: { ...current, agentDecides: { ...decides, spentMicros } },
      value: undefined,
    });
  });
}

/**
 * The sketchbook whose cap art drawn outside it counts against: the one that
 * owns `boardId`, or with no board named, the one the agent is deciding on.
 * Null when the art is for something else.
 */
export async function decidingSketchbook(
  ctx: MutationContext,
  boardId: string | undefined,
): Promise<string | null> {
  const deciding = (await readSketchbooks(ctx.folder.root))
    .filter(({ sketchbook }) => sketchbook.agentDecides !== null)
    .sort((a, b) => (b.sketchbook.updatedAt ?? "").localeCompare(a.sketchbook.updatedAt ?? ""));
  if (boardId === undefined) return deciding[0]?.id ?? null;
  return (
    deciding.find(
      ({ sketchbook }) =>
        sketchbook.sketchBoard === boardId ||
        Object.values(sketchbook.buildBoards).includes(boardId),
    )?.id ?? null
  );
}

// --- generation --------------------------------------------------------------

/** Generations a person or agent runs at once. */
const PARALLEL = 3;

/** The file stem each kind is stored under; a kind added since is stored by its own name. */
const STEMS: Record<string, string> = { moodboard: "board" };

/** `paths` added to a sketchbook's retired list, newest kept when it is full. */
function retire(retired: readonly string[], paths: readonly string[]): string[] {
  return [...new Set([...retired, ...paths])].slice(-2000);
}

/** Image names being drawn, per folder: on disk only once the image lands. */
const claimedNames = new Map<string, Set<string>>();

/**
 * Claim the next free name for a direction's image of `kind`, without its
 * extension: the cloud's reply decides that (JPEG, from a cloud that sends it).
 * Free means no file under any extension (a Look keeps showing an image its
 * sketchbook let go of) and no draw in flight: the record alone would hand a
 * retry the name of an image still being drawn, and the store overwrites.
 * Give it back with {@link releaseName} once the image has landed or failed.
 */
async function claimName(
  root: string,
  id: string,
  d: SketchbookDirection,
  kind: string,
  retired: readonly string[],
): Promise<string> {
  const stem = STEMS[kind] ?? kind.replace(/[^a-z0-9-]/g, "");
  const dir = `${IMAGE_DIR}/${id}/${d.id}`;
  const onDisk = (await readdir(join(root, "assets", dir)).catch(() => [] as string[])).map(
    (name) => `${dir}/${name.replace(/\.[a-z]+$/, "")}`,
  );
  // Read after the await, so two draws claiming at once see each other.
  const claimed = claimedNames.get(root) ?? new Set<string>();
  claimedNames.set(root, claimed);
  const stemOf = (path: string) => path.replace(/^assets\//, "").replace(/\.[a-z]+$/, "");
  const taken = new Set([
    ...onDisk,
    ...d.images.map((i) => stemOf(i.path)),
    ...retired.map(stemOf),
  ]);
  for (let n = 1; ; n++) {
    const rel = `${dir}/${stem}-${n}`;
    if (!taken.has(rel) && !claimed.has(rel)) {
      claimed.add(rel);
      return rel;
    }
  }
}

function releaseName(root: string, rel: string): void {
  const claimed = claimedNames.get(root);
  claimed?.delete(rel);
  if (claimed?.size === 0) claimedNames.delete(root);
}

type Job = {
  direction: SketchbookDirection;
  prompt: string;
  /** The images sent with the prompt, in order. */
  references: string[];
  /** The mood board it is drawn from, when it is the first of them. */
  board?: string;
  /** For a revision: the image it revises, and what was asked. */
  revise?: { image: string; instruction: string };
  /** Characters cut from the end of the brief's copy to fit the model. */
  cropped?: number;
};

const quoted = (list: readonly string[]) => list.map((k) => `"${k}"`).join(", ");

/**
 * Draw images of one kind and record each as it lands, so the canvas shows
 * them one by one. Each image is its own paid generation, so one failure (a
 * refusal, a timeout) loses only that image and is reported beside the ones
 * that landed.
 */
export async function generateSketchbook(
  ctx: MutationContext,
  cloud: CloudAuth | undefined,
  id: string,
  body: GenerateSketchbookBody,
  /**
   * `retry`: the failure being drawn again. The direction's other failures
   * stay, and this one goes only once the draw is under way, so a request
   * refused up front (signed out, a kind the cloud dropped) keeps its Retry.
   *
   * `byAgent`: an agent asked for it, so it counts against the cap of a
   * sketchbook the agent decides on. A person's own draw never does.
   *
   * `onStart`: the draw passed its checks and is on its way, for a caller that
   * can't wait the minutes it takes.
   */
  opts: { retry?: string; byAgent?: boolean; onStart?: () => void } = {},
): Promise<Result<SketchbookGenerateResult, MutationError>> {
  if (!cloud?.url) {
    return err(badRequest(`Image generation needs velloo-cloud. ${howToSignIn()}`));
  }
  const read = await readSketchbook(ctx.folder.root, id);
  if (!read) return err(sketchbookNotFound(id));
  if (read.problem) return err(badRequest(brokenFile(read.problem)));
  const sketchbook = read.sketchbook;
  const brief = sketchbook.brief;
  if (!brief) {
    return err(
      badRequest(
        "Write the brief first (update_sketchbook { brief }): the images are drawn from it.",
      ),
    );
  }
  const kind = body.kind;
  const { kinds, listed } = await fetchSketchbookKinds(cloud, PROMPTED_KINDS);
  // A custom image is drawn on the imagery intent by a cloud with no intent of its own for it.
  const intent = kind === "custom" && !kinds.some((k) => k.intent === "custom") ? "imagery" : kind;
  const offered = kinds.find((k) => k.intent === intent);
  if (!offered) {
    return err(
      badRequest(
        `velloo-cloud doesn't draw "${kind}" ${listed ? "" : "(it lists no kinds of its own, so only the mood board and the mock) "}for a sketchbook; the kinds are ${quoted(kinds.map((k) => k.intent))}.`,
      ),
    );
  }
  if (body.aspect !== undefined && !offered.aspects.includes(body.aspect)) {
    return err(
      badRequest(
        `A ${kind} is drawn at ${quoted(offered.aspects)}, not "${body.aspect}"; leave \`aspect\` out for ${offered.defaultAspect}.`,
      ),
    );
  }
  if (body.focus !== undefined && kind !== "detail") {
    return err(badRequest('`focus` says what a close-up shows: send it with kind: "detail".'));
  }
  if (body.ask !== undefined && kind !== "custom") {
    return err(badRequest('`ask` says what a custom image shows: send it with kind: "custom".'));
  }
  // A kind whose intent takes no references is drawn from the direction's words.
  const takesReference = offered.reference !== "forbidden" && offered.maxReferences !== 0;
  const maxAttached = takesReference
    ? Math.min(MAX_ATTACHED, offered.maxReferences ?? MAX_ATTACHED)
    : 0;
  const revise = body.revise;
  const revisedOf = revise ? findSketchbookImage(sketchbook, revise.image) : undefined;
  if (revise && (!revisedOf || revisedOf.image.kind !== kind || !takesReference)) {
    return err(
      badRequest(
        !revisedOf
          ? `There is no image "${revise.image}"; read the sketchbook for the images it has.`
          : revisedOf.image.kind !== kind
            ? `"${revise.image}" is a ${revisedOf.image.kind}: send kind: "${revisedOf.image.kind}".`
            : `velloo-cloud draws a ${kind} without reference images, so it can't redraw one with a change: draw it again instead.`,
      ),
    );
  }
  const ask = (revisedOf?.image.ask ?? body.ask ?? sketchbook.inspiration.custom).trim();
  if (kind === "custom" && !ask) {
    return err(
      badRequest(
        'A custom image needs `ask`, what it shows in the direction\'s look ("the product on a desk at night").',
      ),
    );
  }
  const { directions: wanted, count: times } = sketchbookDrawPlan(sketchbook, body);
  const unknown = (body.directions ?? []).filter(
    (dir) => !sketchbook.directions.some((d) => d.id === dir),
  );
  if (unknown.length > 0) {
    return err(
      badRequest(`No direction ${unknown.map((u) => `"${u}"`).join(", ")} in the sketchbook.`),
    );
  }
  if (wanted.length === 0) {
    return err(
      badRequest(
        activeDirections(sketchbook).length === 0
          ? "There are no directions in the running; add some first."
          : kind === "mock" && activeDirections(sketchbook).some((d) => d.picked)
            ? "No direction is kept for mocks; keep one (update_sketchbook { directions: [{ id, toMocks: true }] })."
            : "No direction is picked; pick one (update_sketchbook { directions: [{ id, picked: true }] }).",
      ),
    );
  }
  const limit = offered.maxPromptChars ?? MAX_IMAGE_PROMPT;
  const jobs: Job[] = [];
  for (const d of wanted) {
    if (revise) {
      for (let i = 0; i < times; i++) {
        const fitted = promptWithin(brief, limit, (b) => revisePrompt(b, revise.instruction, kind));
        jobs.push({
          direction: d,
          prompt: fitted?.prompt ?? revisePrompt(brief, revise.instruction, kind),
          references: [revise.image],
          revise,
          ...(fitted?.cropped ? { cropped: fitted.cropped } : {}),
        });
      }
      continue;
    }
    const sent = attachmentsFor(
      sketchbook,
      d,
      kind,
      maxAttached,
      { focus: body.focus, ask },
      limit,
    );
    // A layout's words name no colour: the look it keeps goes with them.
    const drawn = keepsLook(sketchbook)
      ? withKeptLook(d, themeByName(ctx.folder, keptLook(sketchbook)))
      : d;
    const fitted = promptWithin(
      brief,
      limit,
      (b) => kindPrompt(kind, b, drawn, sent.options) as string,
    );
    const prompt = fitted?.prompt ?? (kindPrompt(kind, brief, drawn, sent.options) as string);
    for (let i = 0; i < times; i++) {
      jobs.push({
        direction: d,
        prompt,
        references: sent.paths,
        ...(sent.board ? { board: sent.board.path } : {}),
        ...(fitted?.cropped ? { cropped: fitted.cropped } : {}),
      });
    }
  }
  const tooLong = jobs.find((j) => j.prompt.length > limit);
  if (tooLong) {
    return err(
      badRequest(
        `The prompt for "${tooLong.direction.title}" would be ${tooLong.prompt.length} characters even with the brief's copy cropped away, and this model takes ${limit}. Shorten the direction's words or the brief's product line, or pick a model that takes longer prompts.`,
      ),
    );
  }

  const model = body.model ?? sketchbook.models[kind];
  let each = 0;
  let held = 0;
  if (opts.byAgent && sketchbook.agentDecides) {
    const offer = await fetchSketchbookOffer(cloud);
    if (offer.problem)
      return err(badRequest(`${offer.problem.replace(/\.$/, "")}. Nothing was drawn.`));
    const price = imagePrice(offer, sketchbook, intent, model);
    const hold = await holdCredits(ctx, id, price === undefined ? undefined : price * jobs.length);
    if (!hold.ok) return hold;
    held = hold.value;
    each = price ?? 0;
  }
  // Deleted while this was being checked: nothing has been sent, and from
  // here to the run being registered there is no await for a delete to slip into.
  if (deleted.has(keyOf(ctx.folder.root, id))) return err(sketchbookNotFound(id));
  const left = new Map(
    wanted.map((d) => [d.id, jobs.filter((j) => j.direction.id === d.id).length]),
  );
  const progress = new Map(
    wanted.map((d) => [
      d.id,
      track(ctx, id, { direction: d.id, kind, count: left.get(d.id) ?? 0 }),
    ]),
  );
  opts.onStart?.();
  const made: SketchbookGenerateResult["made"] = [];
  const failed: SketchbookGenerateResult["failed"] = [];
  let charged = 0;
  /** List price of the images that failed but may have been paid for. */
  let uncertain = 0;
  let balance: number | undefined;
  const root = ctx.folder.root;
  // A new draw of a kind replaces the failures it would have redrawn; a retry keeps the others.
  if (opts.retry !== undefined) {
    setFailures(
      ctx,
      id,
      failuresOf(root, id).filter((f) => f.id !== opts.retry),
    );
  } else {
    const before = failuresOf(root, id);
    const after = before.filter(
      (f) => !(f.kind === kind && wanted.some((d) => d.id === f.direction)),
    );
    if (after.length !== before.length) setFailures(ctx, id, after);
  }
  /** What draws one of a direction's images again, as it was asked for. */
  const retryOf = (job: Job): GenerateSketchbookBody => ({
    kind,
    count: 1,
    ...(job.revise ? { revise: job.revise } : { directions: [job.direction.id] }),
    ...(model ? { model } : {}),
    ...(body.aspect ? { aspect: body.aspect } : {}),
    ...(body.focus ? { focus: body.focus } : {}),
    ...(kind === "custom" && ask ? { ask } : {}),
  });
  const landed = (dir: string) => {
    const remaining = (left.get(dir) ?? 1) - 1;
    left.set(dir, remaining);
    progress.get(dir)?.left(remaining);
  };

  const draw = async (job: Job) => {
    const dir = job.direction.id;
    const storeAt = await claimName(root, id, job.direction, kind, sketchbook.retired);
    try {
      await drawAt(job, dir, storeAt);
    } finally {
      releaseName(root, storeAt);
    }
    landed(dir);
  };

  const drawAt = async (job: Job, dir: string, storeAt: string) => {
    const r = await generateSketchbookImage(root, cloud, {
      intent,
      prompt: job.prompt,
      model,
      aspect: body.aspect,
      ...(job.references.length > 0 ? { reference: job.references } : {}),
      storeAt,
    });
    if (r.ok && run.gone) {
      // Its sketchbook was deleted while the model drew it: nothing can show it.
      charged += r.value.chargedMicros;
      await rm(join(root, r.value.assetPath), { force: true }).catch(() => {});
      return;
    }
    if (!r.ok && run.gone) return;
    if (r.ok) {
      charged += r.value.chargedMicros;
      balance =
        balance === undefined ? r.value.balanceMicros : Math.min(balance, r.value.balanceMicros);
      const others = job.references.filter((p) => p !== job.board && p !== job.revise?.image);
      const image: SketchbookImage = {
        kind,
        path: r.value.assetPath,
        model: r.value.model,
        prompt: job.prompt,
        excluded: false,
        ...(job.revise
          ? { revisedFrom: job.revise.image, instruction: job.revise.instruction.trim() }
          : job.board
            ? { fromBoard: job.board }
            : {}),
        ...(others.length > 0 ? { sentWith: others } : {}),
        ...(body.focus?.trim() ? { focus: body.focus.trim() } : {}),
        ...(kind === "custom" ? { ask } : {}),
        ...(r.value.width && r.value.height
          ? { width: r.value.width, height: r.value.height }
          : {}),
        createdAt: new Date().toISOString(),
      };
      // Recorded as it lands, so the canvas shows it without waiting for the rest.
      const recorded = await change(ctx, id, (current) => {
        const directions = current.directions.map((d) =>
          d.id !== dir ? d : { ...d, images: [...d.images, image] },
        );
        const stage = atLeast(current.stage, MOCK_KINDS.includes(kind) ? "mocks" : "inspiration");
        return ok({ next: { ...current, directions, stage }, value: undefined });
      });
      // The image is paid for and on disk; a lost record is worth saying, not
      // worth failing the run over.
      if (recorded.ok) made.push({ direction: dir, kind, path: r.value.assetPath });
      else
        failed.push({
          direction: dir,
          message: "The image was made but the sketchbook couldn't record it.",
        });
    } else {
      const message = describeGenerateFailure(r.error);
      if (mayHaveBeenCharged(r.error)) uncertain += each;
      failed.push({ direction: dir, message });
      // Where the image would have been, until it is retried or dismissed.
      setFailures(ctx, id, [
        ...failuresOf(root, id),
        { id: `f${++failureSeq}`, direction: dir, kind, message, retry: retryOf(job) },
      ]);
    }
  };

  // Up to PARALLEL at a time; a stop drops the ones no worker has taken yet.
  let next = 0;
  const run: SketchbookRun = {
    gone: false,
    stop(gone = false) {
      if (gone) run.gone = true;
      const dropped = jobs.slice(next);
      next = jobs.length;
      for (const d of wanted) {
        const queued = dropped.filter((j) => j.direction.id === d.id).length;
        const remaining = (left.get(d.id) ?? 0) - queued;
        left.set(d.id, remaining);
        progress.get(d.id)?.left(remaining, true);
      }
    },
  };
  const runsKey = keyOf(root, id);
  const runs = runsByKey.get(runsKey) ?? new Set();
  runs.add(run);
  runsByKey.set(runsKey, runs);
  const all = Promise.all(
    Array.from({ length: Math.min(PARALLEL, jobs.length) }, async () => {
      for (let i = next++; i < jobs.length; i = next++) await draw(jobs[i] as Job);
    }),
  );
  const done = runDone.get(runsKey) ?? new Set<Promise<unknown>>();
  done.add(all);
  runDone.set(runsKey, done);
  try {
    await all;
  } finally {
    runs.delete(run);
    if (runs.size === 0) runsByKey.delete(runsKey);
    done.delete(all);
    if (done.size === 0) runDone.delete(runsKey);
    for (const p of progress.values()) p.left(0);
    if (held > 0) await settleCredits(ctx, id, held, charged + uncertain);
  }
  if (made.length > 0) emitActivity(ctx, "generate_sketchbook", {});
  const cropped = [
    ...new Map(
      jobs.flatMap((job) =>
        job.cropped
          ? [[job.direction.id, { direction: job.direction.id, characters: job.cropped }]]
          : [],
      ) as [string, { direction: string; characters: number }][],
    ).values(),
  ];
  return ok({
    made,
    failed,
    ...(cropped.length > 0 ? { cropped } : {}),
    ...(made.length > 0
      ? {
          cost: `cost ${formatCredits(charged)}${balance === undefined ? "" : `, balance ${formatCredits(balance)}`}`,
        }
      : {}),
  });
}

/** Delete one sketchbook image: its file and its record. */
export async function removeSketchbookImage(
  ctx: MutationContext,
  id: string,
  path: string,
): Promise<Result<SketchbookFile, MutationError>> {
  const r = await change(ctx, id, (current) => {
    let found = false;
    const directions = current.directions.map((d) => {
      const images = d.images.filter((i) => i.path !== path);
      if (images.length !== d.images.length) found = true;
      return { ...d, images };
    });
    if (!found) return err(badRequest(`"${path}" isn't a sketchbook image.`));
    const next = { ...current, directions, retired: retire(current.retired, [path]) };
    return ok({ next, value: next });
  });
  // Only once the record is gone: a failed write must not leave it pointing at nothing.
  if (r.ok && path.startsWith(`assets/${IMAGE_DIR}/`) && !path.includes("..")) {
    const root = ctx.folder.root;
    // A Look that shows it keeps the file; only the sketchbook's record goes.
    await lookImages(root)
      .then((kept) => (kept && !kept.has(path) ? rm(join(root, path), { force: true }) : null))
      .then(() => (drawing(root) ? false : pruneEmpty(join(root, "assets", IMAGE_DIR))))
      .catch(() => {});
  }
  return r;
}
