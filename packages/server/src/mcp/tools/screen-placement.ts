import type { Viewport } from "@velloo/schema";
import type { MutationContext } from "../../mutations/context.ts";

/**
 * Where a screen sits on the canvas: its default capture size and whether any
 * board shows it. Kept apart from the capture helpers so the tools that only
 * need these (compose, the tree mutations) don't load a browser.
 */

export function defaultViewport(folder: {
  config: { viewportPresets: Array<{ name: string; w: number; h: number }> };
}): Viewport {
  // Prefer Desktop, fall back to first preset.
  const presets = folder.config.viewportPresets;
  const desktop = presets.find((p) => p.name.toLowerCase().includes("desktop"));
  const pick = desktop ?? presets[0] ?? { w: 1440, h: 900 };
  return { w: pick.w, h: pick.h };
}

/**
 * What to say about a screen no board has a frame for. It renders for a
 * capture like any other, which is what hides it: an agent can compose it,
 * score it and call it done while the canvas and a share — both of which show
 * boards — have nothing to show.
 */
export function notOnBoardNote(
  ctx: { folder: Pick<MutationContext["folder"], "boards"> },
  screenId: string,
): string | null {
  const boards = [...ctx.folder.boards.values()];
  if (boards.some((board) => board.frames.some((frame) => frame.screen === screenId))) return null;
  const place = `add_frame { boardId, screenId: ${JSON.stringify(screenId)} } places it`;
  return `No board has a frame for this screen, so the canvas and a published share do not show it. ${
    boards.length === 0 ? `The folder has no board yet: add_board, then ${place}` : place
  }.`;
}
