import type { BuildSketchbookBody, DirectionPatch } from "@velloo/protocol";
import { err, ok, type Result } from "@velloo/result";
import {
  designDirections,
  keepsLook,
  keptLook,
  type SketchbookDirection,
  type SketchbookFile,
  sketchbookName,
} from "@velloo/schema";
import { addBoard } from "../mutations/api/boards.ts";
import { badRequest, type MutationError, sketchbookNotFound } from "../mutations/errors.ts";
import type { MutationContext } from "../mutations/index.ts";
import { lookFromSketchbook } from "../theme/looks.ts";
import { readSketchbook, recordBuild, recordBuildBoards, updateSketchbook } from "./sketchbook.ts";

/** Board names are short; the sketchbook's name and the direction's title are cut to fit. */
function boardName(name: string, d: SketchbookDirection): string {
  const cut = (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);
  return `${cut(name, 28)} · ${cut(d.title, 28)}`;
}

/** The Look a direction is kept as: the one made from it before, else a new one from its proposal. */
async function lookOf(
  ctx: MutationContext,
  id: string,
  direction: string,
): Promise<Result<string, MutationError>> {
  for (const [name, look] of ctx.folder.looks) {
    if (look.origin?.sketchbook === id && look.origin.direction === direction) return ok(name);
  }
  const made = await lookFromSketchbook(ctx, { sketchbook: id, direction });
  if (made.ok) return ok(made.value.name);
  const e = made.error;
  return err(badRequest("message" in e ? e.message : "reason" in e ? e.reason : e.kind));
}

/**
 * Where a sketchbook that keeps the look builds: the board it was started
 * from, else the one an earlier build made, else a new board on the kept Look,
 * one for every direction since they share a look.
 */
async function keptBoard(
  ctx: MutationContext,
  sketchbook: SketchbookFile,
  name: string,
): Promise<Result<string, MutationError>> {
  if (sketchbook.board && ctx.folder.boards.has(sketchbook.board)) return ok(sketchbook.board);
  const held = Object.values(sketchbook.buildBoards).find((b) => ctx.folder.boards.has(b));
  if (held) return ok(held);
  const look = keptLook(sketchbook);
  const made = await addBoard(ctx, {
    name: name.length > 60 ? `${name.slice(0, 59)}…` : name,
    ...(look === "default" ? {} : { theme: look }),
  });
  return made.ok ? ok(made.value.boardId) : made;
}

/**
 * Hand the directions kept on the screens step to the agent to design screens
 * from: record how many and what the person said, keep each direction as a Look (the one made from it
 * before, or a new one from its proposal) and give it a board pinned to that
 * Look (again, if theirs was deleted), so the canvas can show the boards while
 * the agent works. A sketchbook that keeps the look makes no Look: its
 * screens go on its own board ({@link keptBoard}).
 */
type Built = Result<
  { boardId: string; boards: Record<string, string>; looks: Record<string, string> },
  MutationError
>;

/** Builds in flight, by design root and sketchbook id. */
const building = new Map<string, Promise<unknown>>();

export function buildSketchbook(
  ctx: MutationContext,
  id: string,
  body: BuildSketchbookBody,
): Promise<Built> {
  // One build of a sketchbook at a time: two at once (the person's Build and
  // an agent's) each read no boards yet and made a set apiece. The second
  // runs after the first and reuses the boards it recorded.
  const key = `${ctx.folder.root}\0${id}`;
  const next = (building.get(key) ?? Promise.resolve()).then(
    () => build(ctx, id, body),
    () => build(ctx, id, body),
  );
  const settled = next.catch(() => {});
  building.set(key, settled);
  void settled.then(() => {
    if (building.get(key) === settled) building.delete(key);
  });
  return next;
}

/** Naming the directions to build keeps those, through every step, and sets the rest aside. */
function keepOnly(sketchbook: SketchbookFile, ids: readonly string[]): DirectionPatch[] {
  const kept = { dropped: false, picked: true, toMocks: true, toScreens: true, toDesign: true };
  return [
    ...ids.map((id) => ({ id, ...kept })),
    ...designDirections(sketchbook)
      .filter((d) => !ids.includes(d.id))
      .map((d) => ({ id: d.id, toDesign: false })),
  ];
}

async function build(ctx: MutationContext, id: string, body: BuildSketchbookBody): Promise<Built> {
  const before = await readSketchbook(ctx.folder.root, id);
  if (!before) return err(sketchbookNotFound(id));
  const named = body.directions;
  const unknown = named?.find((n) => !before.sketchbook.directions.some((d) => d.id === n));
  if (!before.problem && unknown !== undefined) {
    const known = before.sketchbook.directions.map((d) => `"${d.id}"`).join(", ");
    return err(
      badRequest(
        `There's no direction "${unknown}"; the sketchbook's are ${known || "none yet (write them with update_sketchbook { directions })"}.`,
      ),
    );
  }
  const updated = await updateSketchbook(ctx, id, {
    ...(body.generateImages === undefined ? {} : { generateImages: body.generateImages }),
    ...(body.count ? { screenCount: body.count } : {}),
    ...(named ? { directions: keepOnly(before.sketchbook, named) } : {}),
  });
  if (!updated.ok) return updated;
  const read = await readSketchbook(ctx.folder.root, id);
  if (!read) return err(sketchbookNotFound(id));
  if (read.problem) return err(badRequest(read.problem));
  const sketchbook = read.sketchbook;
  const name = sketchbookName(sketchbook);
  const boards: Record<string, string> = {};
  const looks: Record<string, string> = {};
  const directions = designDirections(sketchbook);
  if (directions.length === 0) {
    return err(
      badRequest(
        "No direction is kept for screens; keep one (update_sketchbook { directions: [{ id, toDesign: true }] }).",
      ),
    );
  }
  if (keepsLook(sketchbook)) {
    // Every direction keeps one Look: no Look is made, and the screens go
    // beside the page they redesign.
    const board = await keptBoard(ctx, sketchbook, name);
    if (!board.ok) return board;
    for (const d of directions) {
      boards[d.id] = board.value;
      looks[d.id] = keptLook(sketchbook);
    }
    const recorded = await recordBuild(ctx, id, { boards, notes: body.instructions });
    if (!recorded.ok) return recorded;
    return ok({ boardId: board.value, boards, looks });
  }
  // Every Look before any board: a direction that can't become one yet fails
  // the build before a board exists that the sketchbook wouldn't record, and
  // a retry reuses the Looks already made (they are found by their origin).
  for (const d of directions) {
    const look = await lookOf(ctx, id, d.id);
    if (!look.ok) return look;
    looks[d.id] = look.value;
  }
  for (const d of directions) {
    const look = looks[d.id] as string;
    const held = sketchbook.buildBoards[d.id];
    if (held && ctx.folder.boards.has(held)) {
      boards[d.id] = held;
      continue;
    }
    const made = await addBoard(ctx, {
      name: boardName(name, d),
      ...(look === "default" ? {} : { theme: look }),
    });
    if (!made.ok) {
      // The boards made so far are the sketchbook's: a retry reuses them
      // rather than making a second of each.
      if (Object.keys(boards).length > 0) await recordBuildBoards(ctx, id, boards);
      return made;
    }
    boards[d.id] = made.value.boardId;
  }
  const recorded = await recordBuild(ctx, id, { boards, notes: body.instructions });
  if (!recorded.ok) return recorded;
  const first = boards[directions[0]?.id ?? ""] ?? "";
  return ok({ boardId: first, boards, looks });
}
