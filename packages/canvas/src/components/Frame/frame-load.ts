import type { RefObject } from "react";
import { type LiveFrames, useLiveFrame } from "./live-frames.ts";
import { type BoardLoads, useLoadTurn } from "./load-queue.ts";
import { useNearViewport } from "./useNearViewport.ts";

export interface FrameLoad {
  /** Near the board's visible area. */
  inView: boolean;
  /** Should hold its page: near and given its turn, or seen recently enough to keep it. */
  live: boolean;
}

/**
 * Whether a frame on a board holds its page, the one rule the canvas and a
 * share both follow: a frame loads once it is near the view, in its turn
 * (nearest the pointer first, a few at a time), and gives its page up once
 * enough others have been near since. `ready` is false while the frame can't
 * draw at all yet, so it takes no turn. Once its page draws, the frame says so
 * with `useLoadedReport`, which frees its turn for the next.
 */
export function useFrameLoad({
  id,
  box,
  root,
  ready,
  loads,
  liveFrames,
}: {
  id: string;
  box: { x: number; y: number; w: number; h: number };
  root: RefObject<HTMLElement | null>;
  ready: boolean;
  loads: BoardLoads;
  liveFrames?: LiveFrames;
}): FrameLoad {
  const inView = useNearViewport(root);
  const turn = useLoadTurn(id, box, inView && ready, loads.queue);
  const live = useLiveFrame(id, inView && turn, liveFrames);
  return { inView, live };
}

/** A frame with no page drawn yet that is getting one: loading now, or waiting its turn at a zoom where it will. */
export function frameWaiting(load: FrameLoad, painted: boolean, overview: boolean): boolean {
  return !painted && (load.live || (load.inView && !overview));
}
