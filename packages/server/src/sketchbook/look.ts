import { ok, type Result } from "@velloo/result";
import {
  designsScreens,
  imagesOf,
  inUse,
  type Look,
  type LookImage,
  type LookReference,
  latestOf,
  normalizeThemeName,
  referencesOf,
  type Theme,
  themeNameProblem,
} from "@velloo/schema";
import { emitActivity } from "../activity.ts";
import { themeByName } from "../design-folder.ts";
import { persistNamedTheme } from "../mutations/persist.ts";
import type { ThemeError } from "../theme/errors.ts";
import { type ThemeContext, withThemeLock } from "../theme/index.ts";
import {
  EMPTY_LOOK,
  fail,
  imageProblem,
  type LookPatch,
  lookOf,
  writeLook,
} from "../theme/looks.ts";
import { applyProposal, describeProposalError } from "../theme/proposal.ts";
import { readSketchbook } from "./sketchbook.ts";

/** A theme name made from a direction's title, kept clear of the names already taken. */
function nameFor(title: string, taken: string[]): string {
  const base =
    normalizeThemeName(title.replace(/[^A-Za-z0-9 _-]+/g, " "))
      .slice(0, 40)
      .replace(/^[ _-]+|[ _-]+$/g, "") || "Look";
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base} ${n}`;
    if (themeNameProblem(name, taken) === null) return name;
  }
}

/** The direction's description cut to its first sentence: a Look's one line until someone writes it. */
function firstSentence(text: string): string {
  const sentence = text.trim().split(/(?<=[.!?])\s/)[0] ?? "";
  return sentence.length > 160 ? `${sentence.slice(0, 159)}…` : sentence;
}

/**
 * Make a Look from a sketchbook direction: a theme, a copy of `from`, and its
 * sidecar holding the direction's current mood board, its mocks and the latest
 * image of each other kind (none, for a direction kept from its words and
 * tokens alone), with the direction as its origin. Named after the direction unless `name` is given.
 * A new Look takes the direction's proposed tokens when it has them; otherwise the
 * tokens stay the copy's until someone sets them from the images.
 *
 * A name that is already a theme's (a Look or not) puts the images on that
 * theme and leaves its tokens alone: `proposalSkipped` says when the direction
 * proposed tokens that were therefore not applied, so the caller can say so.
 *
 * Takes the theme lock: it makes the Look's theme too, and the two must land together.
 */
export async function lookFromSketchbook(
  ctx: ThemeContext,
  source: { sketchbook: string; direction: string; from?: string | undefined },
  name?: string,
  patch: LookPatch = {},
): Promise<
  Result<{ name: string; look: Look; created: boolean; proposalSkipped: boolean }, ThemeError>
> {
  const read = await readSketchbook(ctx.folder.root, source.sketchbook);
  if (!read) return fail(`There's no sketchbook "${source.sketchbook}".`);
  if (read.problem) return fail(read.problem);
  const found = read.sketchbook.directions.find((d) => d.id === source.direction);
  // The images the person left out of the set stay out of the Look.
  const direction = found ? inUse(found) : undefined;
  if (!direction) {
    return fail(
      `The sketchbook has no direction "${source.direction}"; its directions are ${read.sketchbook.directions.map((d) => d.id).join(", ") || "none yet"}.`,
    );
  }
  const origin = { sketchbook: source.sketchbook, direction: direction.id };
  // The current mood board, every page image, and the latest of each other kind.
  const kinds = [...new Set(direction.images.map((i) => i.kind))];
  const drawn: LookImage[] = kinds
    .flatMap((kind) =>
      kind !== "moodboard" && designsScreens(kind)
        ? imagesOf(direction, kind)
        : [latestOf(direction, kind)].filter((i) => i !== undefined),
    )
    .sort((a, b) => (a.kind === "moodboard" ? -1 : b.kind === "moodboard" ? 1 : 0))
    .map((i) => ({ path: i.path, kind: i.kind, source: origin }));
  // An image deleted by hand is left out rather than failing the Look.
  const images: LookImage[] = [];
  for (const image of drawn) {
    if ((await imageProblem(ctx.folder.root, image.path)) === null) images.push(image);
  }
  for (const image of patch.images ?? []) {
    const problem = await imageProblem(ctx.folder.root, image.path);
    if (problem) return fail(problem);
  }
  const references: (LookReference & { path: string })[] = [];
  for (const ref of referencesOf(read.sketchbook, direction)) {
    if ((await imageProblem(ctx.folder.root, ref.path)) !== null) continue;
    references.push({
      path: ref.path,
      ...(ref.url ? { url: ref.url } : {}),
      ...(ref.captureId ? { captureId: ref.captureId } : {}),
      ...(ref.note ? { note: ref.note } : {}),
    });
  }
  if (images.length === 0 && !direction.proposal) {
    return fail(
      `"${direction.title}" has no images and no proposed tokens yet: propose its tokens (update_sketchbook { directions: [{ id, proposal }] }) or draw its mood board first.`,
    );
  }
  if (source.from !== undefined && !ctx.folder.themes.has(source.from)) {
    return fail(`There's no Look "${source.from}" to copy.`);
  }
  return withThemeLock(ctx.folder, async () => {
    const known = [...ctx.folder.themes.keys()];
    const wanted = name === undefined ? undefined : normalizeThemeName(name);
    const existing = wanted === undefined ? undefined : known.find((k) => k === wanted);
    let target = existing;
    if (target === undefined) {
      if (wanted !== undefined) {
        const problem = themeNameProblem(wanted, known);
        if (problem) return fail(`The Look can't be called "${wanted}": ${problem}`);
      }
      target = wanted ?? nameFor(direction.title, known);
      const copy = JSON.parse(JSON.stringify(themeByName(ctx.folder, source.from))) as Theme;
      // A direction comes with its tokens proposed.
      let tokens = copy;
      if (direction.proposal) {
        const applied = applyProposal(copy, direction.proposal);
        if (!applied.ok) {
          return fail(
            `"${direction.title}"'s proposed tokens don't apply: ${describeProposalError(applied.error)}.`,
          );
        }
        tokens = applied.value;
      }
      await persistNamedTheme(ctx.folder, target, tokens);
      emitActivity(ctx, "add_theme", { themeName: target });
    }
    const current = lookOf(ctx, target) ?? EMPTY_LOOK;
    const written = await writeLook(
      ctx,
      target,
      {
        ...current,
        origin,
        description: current.description || firstSentence(direction.description),
      },
      {
        ...patch,
        images: [...images, ...(patch.images ?? [])],
        references: [...references, ...(patch.references ?? [])],
      },
    );
    if (!written.ok) return written;
    return ok({
      name: target,
      look: written.value,
      created: existing === undefined,
      proposalSkipped: existing !== undefined && direction.proposal !== undefined,
    });
  });
}
