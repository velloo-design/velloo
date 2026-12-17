import { type RefObject, useEffect, useRef, useSyncExternalStore } from "react";

/**
 * Which frames may start loading their page now. Zooming in past the overview
 * puts a screenful of frames near the view at once, and starting them all
 * together made the one being zoomed into wait behind the rest: the daemon
 * renders them a few at a time and the browser opens six connections to it.
 * So a few load at once, the frame nearest the pointer first.
 *
 * At an overview no frame loads but the few nearest the pointer, so the one a
 * person is about to zoom into is ready when they do.
 */

/**
 * Below this zoom a frame that has no document yet doesn't start one, but the
 * few nearest the pointer: the whole board is in view, every frame is near, and
 * a page per frame is what made an overview of a large board crawl. A frame
 * already showing its page keeps it within the budget of recently seen ones
 * (live-frames.ts).
 */
export const OVERVIEW_ZOOM = 0.3;

/** Pages loading at once; under the browser's six connections, leaving room for pictures. */
const AT_ONCE = 4;
/** At an overview, how many frames nearest the pointer load ahead of a zoom in. */
const WARM = 3;

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

type State = "waiting" | "loading" | "loaded";

interface Entry {
  box: Box;
  near: boolean;
  state: State | null;
}

/** Where the board is looking: the point to load outward from, and whether it is at an overview. */
export interface LoadView {
  focus: { x: number; y: number } | null;
  overview: boolean;
}

export interface LoadQueue {
  /** Where a frame is on the board, and whether it is near the view. */
  update(id: string, box: Box, near: boolean): void;
  /** The frame's page drew, or it gave its page up. */
  setLoaded(id: string, loaded: boolean): void;
  remove(id: string): void;
  /** The pointer moved or the board crossed into or out of an overview. */
  refocus(): void;
  /** Whether a near frame may hold a page now. */
  mayLoad(id: string): boolean;
  subscribe(listener: () => void): () => void;
}

/** Squared distance from a point to a box; zero inside it. */
function distance(box: Box, p: { x: number; y: number }): number {
  const dx = Math.max(box.x - p.x, 0, p.x - (box.x + box.w));
  const dy = Math.max(box.y - p.y, 0, p.y - (box.y + box.h));
  return dx * dx + dy * dy;
}

export function createLoadQueue(view: () => LoadView, atOnce = AT_ONCE, warm = WARM): LoadQueue {
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let allowed = new Set<string>();
  let scheduled = false;

  // A board mounting registers hundreds of frames in one go; rank them once.
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      recompute();
    });
  };

  const recompute = () => {
    const { focus, overview } = view();
    // A frame that left the view mid-load gives its turn back; if its page
    // draws anyway, it reports that.
    for (const [, e] of entries) if (!e.near && e.state !== "loaded") e.state = null;
    const near = [...entries].filter(([, e]) => e.near);
    if (focus) near.sort(([, a], [, b]) => distance(a.box, focus) - distance(b.box, focus));
    // At an overview only the nearest few may hold a page as near frames;
    // the rest that have one keep it as recently seen, within that budget.
    const candidates = overview ? near.slice(0, warm) : near;
    let loading = 0;
    for (const [, e] of near) if (e.state === "loading") loading++;
    const next = new Set<string>();
    // A page already loading finishes, wherever the pointer has gone since.
    for (const [id, e] of near) if (e.state === "loading") next.add(id);
    for (const [id, e] of candidates) {
      if (e.state === null || e.state === "waiting") {
        if (loading >= atOnce) {
          e.state = "waiting";
          continue;
        }
        e.state = "loading";
        loading++;
      }
      next.add(id);
    }
    let changed = next.size !== allowed.size;
    if (!changed) for (const id of next) if (!allowed.has(id)) changed = true;
    allowed = next;
    if (changed) for (const listener of listeners) listener();
  };

  return {
    update(id, box, near) {
      const e = entries.get(id);
      if (e) {
        e.box = box;
        e.near = near;
      } else entries.set(id, { box, near, state: null });
      schedule();
    },
    setLoaded(id, loaded) {
      const e = entries.get(id);
      if (!e) return;
      if (loaded ? e.state === "loaded" : e.state !== "loaded") return;
      e.state = loaded ? "loaded" : null;
      schedule();
    },
    remove(id) {
      if (entries.delete(id)) schedule();
    },
    refocus: schedule,
    mayLoad: (id) => allowed.has(id),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** One board's loads: the queue, and where on the board to load outward from. */
export interface BoardLoads {
  queue: LoadQueue;
  /** The pointer moved over the board, or a pinch over a frame's page anchored somewhere; null when it left. */
  setPointer(p: { x: number; y: number } | null): void;
  /** How to find the middle of the view, for when the pointer is off the board. */
  setCenter(find: () => { x: number; y: number } | null): void;
  /** The board zoomed into or out of an overview. */
  refocus(): void;
}

/**
 * A board's loads, nearest the pointer first, else the middle of the view.
 * `overview` says whether the board is zoomed out past where pages load; a
 * board with nothing else to show there (no pictures) can answer false always.
 */
export function createBoardLoads(overview: () => boolean, atOnce = AT_ONCE): BoardLoads {
  let pointer: { x: number; y: number } | null = null;
  let center: () => { x: number; y: number } | null = () => null;
  const queue = createLoadQueue(
    () => ({ focus: pointer ?? center(), overview: overview() }),
    atOnce,
  );
  return {
    queue,
    setPointer(p) {
      pointer = p;
      queue.refocus();
    },
    setCenter(find) {
      center = find;
    },
    refocus: () => queue.refocus(),
  };
}

/** Whether this frame, near the view or not, may hold a page now. */
export function useLoadTurn(id: string, box: Box, near: boolean, queue: LoadQueue): boolean {
  const { x, y, w, h } = box;
  useEffect(() => queue.update(id, { x, y, w, h }, near), [queue, id, x, y, w, h, near]);
  useEffect(() => () => queue.remove(id), [queue, id]);
  return useSyncExternalStore(queue.subscribe, () => queue.mayLoad(id));
}

/** Tell the queue when the frame's page has drawn, freeing its turn for the next. */
export function useLoadedReport(id: string, painted: boolean, queue: LoadQueue): void {
  useEffect(() => queue.setLoaded(id, painted), [queue, id, painted]);
}

/**
 * Follow the pointer over a board, so frames load nearest it first; off the
 * board, the middle of its view. Over a loaded page the board never sees the
 * pointer: a pinch there reports its anchor through `setPointer` instead.
 */
export function useLoadFocus(
  wrapper: RefObject<HTMLElement | null>,
  toBoard: (clientX: number, clientY: number) => { x: number; y: number } | null,
  loads: BoardLoads,
): void {
  const toBoardRef = useRef(toBoard);
  toBoardRef.current = toBoard;
  useEffect(() => {
    const el = wrapper.current;
    if (!el) return;
    loads.setCenter(() => {
      const rect = el.getBoundingClientRect();
      return toBoardRef.current(rect.left + rect.width / 2, rect.top + rect.height / 2);
    });
    let raf = 0;
    const onMove = (e: PointerEvent) => {
      if (raf) return;
      const { clientX, clientY } = e;
      raf = requestAnimationFrame(() => {
        raf = 0;
        loads.setPointer(toBoardRef.current(clientX, clientY));
      });
    };
    const onLeave = () => {
      cancelAnimationFrame(raf);
      raf = 0;
      loads.setPointer(null);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerleave", onLeave);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", onLeave);
      loads.setPointer(null);
    };
  }, [wrapper, loads]);
}
