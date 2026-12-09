import type { SketchbookSummary } from "@velloo/protocol";
import type { SketchbookPage } from "@velloo/schema";
import { useEffect, useState } from "react";
import { useCanvas } from "../../store.ts";
import { boardLook } from "../AddScreen/ways.ts";

/** A board a sketchbook can follow: its look is the one every direction keeps. */
export interface FollowBoard {
  id: string;
  name: string;
  /** The board's Look ("default" for the design's theme). */
  look: string;
}

/** The boards sketchbooks hold their layout sketches on: never a board to follow. */
export function sketchBoards(sketchbooks: SketchbookSummary[] | null): Set<string> {
  return new Set((sketchbooks ?? []).flatMap((b) => (b.sketchBoard ? [b.sketchBoard] : [])));
}

/**
 * The board a start follows unless the person picks another: the one it was
 * started from, else a board already showing the page, else the board on
 * screen, else the design's default board. Null for a design with no board.
 */
export function followCandidate(
  board: string | undefined,
  page: SketchbookPage | null,
): string | null {
  const s = useCanvas.getState();
  const sketches = sketchBoards(s.sketchbooks);
  const live = (s.design?.boards ?? []).filter((b) => !sketches.has(b.id));
  const has = (id: string | null | undefined): id is string =>
    Boolean(id) && live.some((b) => b.id === id);
  if (has(board)) return board;
  const showing = page?.screenId
    ? Object.values(s.boards).find(
        (b) => has(b.id) && b.frames.some((f) => f.screen === page.screenId),
      )
    : undefined;
  if (showing) return showing.id;
  if (has(s.currentBoardId)) return s.currentBoardId;
  const fallback = s.design?.defaultBoard;
  if (has(fallback)) return fallback;
  return live.find((b) => b.frameCount > 0)?.id ?? null;
}

/**
 * The board `id` with its Look, read from the board itself (one not opened
 * yet isn't in the store): undefined while it is read, null for none.
 */
export function useFollowBoard(id: string | null): FollowBoard | null | undefined {
  const name = useCanvas((s) => s.design?.boards.find((b) => b.id === id)?.name);
  const [look, setLook] = useState<{ id: string; look: string } | null>(null);
  useEffect(() => {
    if (!id) return;
    let alive = true;
    boardLook(id)
      .then((found) => alive && setLook({ id, look: found }))
      .catch(() => alive && setLook({ id, look: "default" }));
    return () => {
      alive = false;
    };
  }, [id]);
  if (!id || name === undefined) return null;
  if (look?.id !== id) return undefined;
  return { id, name, look: look.look };
}
