import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { LookSummary, UpdateLookBody } from "@velloo/protocol";
import { err, ok, type Result } from "@velloo/result";
import { type Look, LookSchema, type Theme } from "@velloo/schema";
import { emitActivity } from "../activity.ts";
import { type ThemeError, themeBadRequest } from "./errors.ts";
import { type ThemeContext, withThemeLock } from "./index.ts";
import { persistLook } from "./look-files.ts";

/**
 * Looks: a theme's tokens plus its sidecar (`looks/<name>.json`) of imagery,
 * rules and origin. Making one from a sketchbook direction is the daemon's
 * (`sketchbook/look.ts`): sketchbooks draw and capture, which a host serving
 * only the design can't.
 */

export const EMPTY_LOOK: Look = LookSchema.parse({});

/** A theme's sidecar; null for a plain Look (tokens and no imagery). */
export function lookOf(ctx: Pick<ThemeContext, "folder">, name: string): Look | null {
  return ctx.folder.looks.get(name) ?? null;
}

/** Every Look the design has, the default first, as the Looks rail lists them. */
export function listLooks(ctx: Pick<ThemeContext, "folder">): LookSummary[] {
  const names = [...ctx.folder.themes.keys()].sort((a, b) =>
    a === "default" ? -1 : b === "default" ? 1 : a.localeCompare(b),
  );
  return names.map((name) => {
    const theme = ctx.folder.themes.get(name) as Theme;
    return {
      name,
      look: lookOf(ctx, name),
      usedByBoards: [...ctx.folder.boards.values()]
        .filter((b) => (b.theme ?? "default") === name)
        .map((b) => b.id),
      swatch: [theme.colors.background, theme.colors.primary, theme.colors.accent]
        .map((c) => (typeof c === "object" ? c.DEFAULT : c))
        .filter((c): c is string => typeof c === "string"),
    };
  });
}

export const fail = (message: string): Result<never, ThemeError> => err(themeBadRequest(message));

/** An image path a Look may record: an asset of this folder that is there. */
export async function imageProblem(root: string, path: string): Promise<string | null> {
  if (!path.startsWith("assets/") || path.includes("..")) {
    return `"${path}" isn't one of this design's assets (a folder-relative path under assets/).`;
  }
  const found = await stat(join(root, path)).catch(() => null);
  return found?.isFile() ? null : `"${path}" isn't on disk.`;
}

export type LookPatch = Omit<UpdateLookBody, "theme" | "fromSketchbook">;

/** Merge `adds` into `list` by path, after taking out the paths `removed` names. */
function byPath<T extends { path?: string | undefined }>(
  list: T[],
  adds: readonly T[] | undefined,
  removed: readonly string[] | undefined,
): T[] {
  const gone = new Set(removed ?? []);
  const out = list.filter((i) => !(i.path && gone.has(i.path)));
  for (const add of adds ?? []) {
    const at = out.findIndex((i) => i.path === add.path);
    if (at < 0) out.push(add);
    else out[at] = { ...out[at], ...add } as T;
  }
  return out;
}

/** Apply a patch to a Look: lists given replace, images and references merge by path. */
function patched(current: Look, patch: LookPatch): Look {
  return {
    ...current,
    images: byPath(current.images, patch.images, patch.removeImages),
    references: byPath(current.references, patch.references, patch.removeReferences),
    ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
    ...(patch.imagery !== undefined ? { imagery: patch.imagery.trim() } : {}),
    rules: {
      dos: patch.rules?.dos ?? current.rules.dos,
      donts: patch.rules?.donts ?? current.rules.donts,
    },
  };
}

export async function writeLook(
  ctx: ThemeContext,
  name: string,
  current: Look,
  patch: LookPatch,
): Promise<Result<Look, ThemeError>> {
  for (const image of [...(patch.images ?? []), ...(patch.references ?? [])]) {
    const problem = await imageProblem(ctx.folder.root, image.path);
    if (problem) return fail(problem);
  }
  const look = await persistLook(ctx.folder, name, {
    ...patched(current, patch),
    createdAt: current.createdAt ?? new Date().toISOString(),
  });
  ctx.broadcast({ type: "theme-changed" });
  emitActivity(ctx, "update_look", name === "default" ? {} : { themeName: name });
  return ok(look);
}

/** Change a Look's imagery, rules or description. Its tokens are `set_theme`'s. */
export function updateLook(
  ctx: ThemeContext,
  name: string,
  patch: LookPatch,
): Promise<Result<Look, ThemeError>> {
  return withThemeLock(ctx.folder, async () => {
    if (!ctx.folder.themes.has(name)) {
      return fail(
        `There's no Look "${name}". Known: ${[...ctx.folder.themes.keys()].join(", ")}. Make one with add_theme, or from a sketchbook direction (fromSketchbook).`,
      );
    }
    return writeLook(ctx, name, lookOf(ctx, name) ?? EMPTY_LOOK, patch);
  });
}
