import { sketchbookName } from "@velloo/schema";
import { screensOwed } from "./next.ts";
import { readSketchbooks } from "./sketchbook.ts";

/**
 * The sketchbooks with work left in them, for an agent listing the design's
 * boards or screens: there is nothing of a sketchbook in either until it is
 * built, so "the brief for our landing page" read as a design with no brief.
 * Empty when there are none, so a design without one pays nothing.
 */
export async function sketchbooksUnderWay(root: string) {
  const open = (await readSketchbooks(root))
    .filter(({ sketchbook: s }) => s.stage !== "screens" || screensOwed(s) > 0)
    .sort((a, b) => (b.sketchbook.updatedAt ?? "").localeCompare(a.sketchbook.updatedAt ?? ""))
    .slice(0, 3)
    .map(({ id, sketchbook }) => ({
      id,
      name: sketchbookName(sketchbook),
      stage: sketchbook.stage,
    }));
  if (open.length === 0) return {};
  return {
    sketchbooks: open,
    sketchbooksNote:
      "Under way: their briefs and directions are read with get_sketchbook { id }, not from a board, and its `next` says what to do.",
  };
}
