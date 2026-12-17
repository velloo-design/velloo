import { useEffect, useSyncExternalStore } from "react";

/**
 * How many frames keep a document once they have left the board's view. Every
 * frame near the view is live whatever this says; past it, the frames left
 * longest ago give their documents up. Each one is a whole page with its own
 * stylesheet and runtime, and a board of hundreds that kept every frame it had
 * ever shown spent its memory and every pan's paint on pages nobody could see.
 */
const LIVE_FRAME_BUDGET = 24;

/**
 * Which frames hold a live document: all the near ones, then the most recently
 * near up to the budget. Ids are frame ids, which are unique across a design.
 */
export function createLiveFrames(budget: number) {
  const near = new Map<string, boolean>();
  /** When each frame was last near, on a counter rather than a clock. */
  const seen = new Map<string, number>();
  let tick = 0;
  let live = new Set<string>();
  const listeners = new Set<() => void>();

  const recompute = () => {
    const next = new Set<string>();
    const away: string[] = [];
    for (const [id, isNear] of near) {
      if (isNear) next.add(id);
      else if (seen.has(id)) away.push(id);
    }
    away.sort((a, b) => (seen.get(b) ?? 0) - (seen.get(a) ?? 0));
    for (const id of away) {
      if (next.size >= budget) break;
      next.add(id);
    }
    let changed = next.size !== live.size;
    if (!changed) for (const id of next) if (!live.has(id)) changed = true;
    live = next;
    if (changed) for (const listener of listeners) listener();
  };

  return {
    /** A frame's nearness changed. A frame never near holds nothing. */
    set(id: string, isNear: boolean) {
      const was = near.get(id);
      if (was === isNear) return;
      near.set(id, isNear);
      // Leaving counts as being seen: the one that left last is kept longest.
      if (isNear || was === true) seen.set(id, ++tick);
      recompute();
    },
    remove(id: string) {
      if (!near.delete(id)) return;
      seen.delete(id);
      recompute();
    },
    isLive: (id: string) => live.has(id),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

type LiveFrames = ReturnType<typeof createLiveFrames>;

const boardLiveFrames = createLiveFrames(LIVE_FRAME_BUDGET);

/**
 * Whether this frame should hold a document, given whether it is near now.
 * With `holdNew`, a near frame keeps a document it already has but starts none:
 * at an overview zoom every frame on the board is near, and loading them all
 * is the cost the budget exists to avoid.
 */
export function useLiveFrame(
  id: string,
  near: boolean,
  holdNew = false,
  frames: LiveFrames = boardLiveFrames,
): boolean {
  const live = useSyncExternalStore(frames.subscribe, () => frames.isLive(id));
  const wanted = near && (!holdNew || live);
  useEffect(() => frames.set(id, wanted), [frames, id, wanted]);
  useEffect(() => () => frames.remove(id), [frames, id]);
  // Near is live on the render it turns near, not one effect later.
  return wanted || live;
}
