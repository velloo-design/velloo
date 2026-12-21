import { type RefObject, useEffect, useState } from "react";
import { boardGesturing, onBoardGesture } from "../../board-gesture.ts";

/**
 * How far past the board's visible area a frame counts as near, as a share of
 * the board's own size: a quarter of a screenful each way, so a pan lands on
 * frames that have already drawn. It is in screen pixels, which is what a pan
 * moves by, and it stays small because at a low zoom one screenful of board
 * already holds dozens of frames.
 */
const LOAD_AHEAD = "25%";

/**
 * How long a pan or zoom has to stay near a frame before it loads mid-gesture.
 * A flick across the board passes dozens of frames, and starting a page in each
 * stalls the very gesture that is passing them; one it slows down on loads.
 */
const GESTURE_DWELL_MS = 250;

/**
 * Whether a frame is near the board's visible area right now. What a frame
 * that has left keeps is `useLiveFrame`'s decision, not this one's.
 *
 * Not the iframe's own `loading="lazy"`: that measures against the window, and
 * the board's `overflow-clip` pane clips the margin away, so a frame only
 * loaded once it was already on screen. This observer is rooted at the board.
 */
export function useNearViewport(target: RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const el = target.current;
    const root = el?.closest<HTMLElement>('[data-velloo-board="true"]');
    if (!el || !root) {
      setNear(true);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe: (() => void) | undefined;
    const cancel = () => {
      if (timer !== undefined) clearTimeout(timer);
      unsubscribe?.();
      timer = undefined;
      unsubscribe = undefined;
    };
    const arrive = () => {
      cancel();
      setNear(true);
    };
    const io = new IntersectionObserver(
      (entries) => {
        const last = entries.at(-1);
        if (!last) return;
        cancel();
        if (!last.isIntersecting) setNear(false);
        else if (!boardGesturing()) setNear(true);
        else {
          timer = setTimeout(arrive, GESTURE_DWELL_MS);
          unsubscribe = onBoardGesture((active) => {
            if (!active) arrive();
          });
        }
      },
      { root, rootMargin: LOAD_AHEAD },
    );
    io.observe(el);
    return () => {
      cancel();
      io.disconnect();
    };
  }, [target]);

  return near;
}
