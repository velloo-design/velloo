import { type RefObject, useEffect, useRef, useState } from "react";

export type ScrollPos = { x: number; y: number };

type Slot = 0 | 1;

/**
 * Double-buffered iframes: a src change is a full navigation, and a single
 * iframe blanks white while the new document loads — every edit flickered.
 * Instead the new src loads in a hidden back buffer and the slots swap on
 * its `load`, so the previous render stays painted throughout.
 */
function scrollHint(saved: ScrollPos | null): string {
  if (!saved || (saved.x <= 0 && saved.y <= 0)) return "";
  return `#velloo-scroll=${Math.round(Math.max(0, saved.x))},${Math.round(Math.max(0, saved.y))}`;
}

export function useDoubleBuffer(
  src: string,
  savedScrollRef: RefObject<ScrollPos | null>,
  /** False while the frame holds no document; it comes back where it was. */
  live = true,
) {
  const slotARef = useRef<HTMLIFrameElement>(null);
  const slotBRef = useRef<HTMLIFrameElement>(null);
  const [buffers, setBuffers] = useState<{
    srcs: [string | null, string | null];
    /** Each slot's scroll fragment, fixed when its src was: see `urls`. */
    hints: [string, string];
    front: Slot;
  }>(() => ({ srcs: [src, null], hints: ["", ""], front: 0 }));
  const buffersRef = useRef(buffers);
  buffersRef.current = buffers;
  const front = buffers.front;
  // First paint, and the first after the frame gave its document up: between
  // them a reload lands in the back buffer with the previous render still on
  // screen, so there is nothing to cover.
  const [painted, setPainted] = useState(false);

  // Set from the moment a live frame gives its document up until the one it
  // comes back with has loaded: no render on screen to keep painted.
  const awayRef = useRef(false);
  const wasLiveRef = useRef(live);

  useEffect(() => {
    setBuffers((b) => {
      const back = (1 - b.front) as Slot;
      if (awayRef.current) {
        // Nothing on screen to keep painted: one slot, the newest src, so
        // coming back loads one document rather than the old and the new.
        if (b.srcs[b.front] === src && b.srcs[back] === null) return b;
        const srcs: [string | null, string | null] = [null, null];
        srcs[b.front] = src;
        const hints: [string, string] = [...b.hints];
        hints[b.front] = scrollHint(savedScrollRef.current);
        return { ...b, srcs, hints };
      }
      if (b.srcs[b.front] === src) {
        // Desired src already visible — drop any stale in-flight back load.
        if (b.srcs[back] === null) return b;
        const srcs: [string | null, string | null] = [...b.srcs];
        srcs[back] = null;
        return { ...b, srcs };
      }
      if (b.srcs[back] === src) return b;
      const srcs: [string | null, string | null] = [...b.srcs];
      srcs[back] = src;
      const hints: [string, string] = [...b.hints];
      hints[back] = scrollHint(savedScrollRef.current);
      return { ...b, srcs, hints };
    });
  }, [src, savedScrollRef]);

  // A frame that gave its document up comes back scrolled where it was left:
  // the visible slot's next load carries the offset, set while no iframe is
  // mounted so the fragment change navigates nothing. One slot survives: the
  // newest src, so a reload that was still in flight is not lost. With
  // nothing left on screen there is no render to keep painted, so the pending
  // state covers the reload.
  useEffect(() => {
    const left = wasLiveRef.current && !live;
    wasLiveRef.current = live;
    if (left) awayRef.current = true;
    if (live) return;
    setPainted(false);
    setBuffers((b) => {
      const back = (1 - b.front) as Slot;
      const keep = b.srcs[back] === null ? b.front : back;
      const hint = scrollHint(savedScrollRef.current);
      if (keep === b.front && b.srcs[back] === null && b.hints[keep] === hint) return b;
      const srcs: [string | null, string | null] = [null, null];
      srcs[keep] = b.srcs[keep];
      const hints: [string, string] = [...b.hints];
      hints[keep] = hint;
      return { srcs, hints, front: keep };
    });
  }, [live, savedScrollRef]);

  /**
   * A slot's `load`. Returns true when it was the visible slot's first paint
   * (initial mount) — the caller's cue to start the channel handshake; a back
   * buffer's load instead promotes it to the front.
   */
  const settleSlot = (slot: Slot): boolean => {
    const b = buffersRef.current;
    awayRef.current = false;
    setPainted(true);
    if (slot === b.front) return true;
    if (b.srcs[slot] === null) return false;
    setBuffers(
      slot === 0
        ? { srcs: [b.srcs[0], null], hints: b.hints, front: 0 }
        : { srcs: [null, b.srcs[1]], hints: b.hints, front: 1 },
    );
    return false;
  };

  return {
    srcs: buffers.srcs,
    /**
     * What each slot's iframe loads: its src, plus — for a reload into the
     * back buffer — the offset the visible document was scrolled to, which the
     * frame's runtime applies before its load lets the slots swap. The canvas
     * can't scroll the document itself: it is on another origin.
     */
    urls: [0, 1].map((slot) => {
      const s = buffers.srcs[slot as Slot];
      return s === null ? null : s + buffers.hints[slot as Slot];
    }) as [string | null, string | null],
    front,
    painted,
    frontRef: front === 0 ? slotARef : slotBRef,
    slotRefs: [slotARef, slotBRef] as const,
    settleSlot,
  };
}
