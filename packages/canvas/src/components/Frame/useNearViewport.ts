import { type RefObject, useEffect, useState } from "react";

/**
 * How far past the board's visible area a frame starts loading, as a share of
 * the board's own size: one more screenful in every direction, so a pan lands
 * on frames that have already drawn.
 */
const LOAD_AHEAD = "100%";

/**
 * Whether a frame has come near the board's visible area — and, once it has,
 * true from then on: a loaded frame keeps its document, so panning back to it
 * neither reloads it nor moves the pins anchored on its nodes.
 *
 * A board can hold dozens of frames, each a full document with its own
 * runtime, so the far ones wait. Not the iframe's own `loading="lazy"`: that
 * measures against the window, and the board's `overflow-clip` pane clips the
 * margin away, so a frame only loaded once it was already on screen. This
 * observer is rooted at the board itself.
 */
export function useNearViewport(target: RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");

  useEffect(() => {
    if (near) return;
    const el = target.current;
    const root = el?.closest<HTMLElement>('[data-velloo-board="true"]');
    if (!el || !root) {
      setNear(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { root, rootMargin: LOAD_AHEAD },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [near, target]);

  return near;
}
