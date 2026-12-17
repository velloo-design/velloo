import { LoadingMark } from "../Loading.tsx";

/**
 * Below this zoom a frame that has no document yet doesn't start one, but the
 * few nearest the pointer (load-queue.ts): the whole board is in view, every
 * frame is near, and a page per frame is what made an overview of a large
 * board crawl. A frame already showing its page keeps it within the budget of
 * recently seen ones (live-frames.ts).
 */
export const OVERVIEW_ZOOM = 0.3;

/**
 * What a frame without its page shows: the daemon's picture of the screen
 * where it can take one, else a quiet card the size of the frame. With
 * `loading` the page is on its way, and the picture dims under the loading
 * mark; without it nothing is loading, so nothing animates — a board of them
 * animating at once repaints continuously. The frame's name is in its header.
 */
export function FrameStandIn({
  picture = null,
  loading = false,
}: {
  picture?: string | null;
  loading?: boolean;
}) {
  return (
    <div
      aria-hidden={loading ? undefined : true}
      role={loading ? "status" : undefined}
      data-frame-stand-in
      // Transparent to the pointer, like the pending cover: a frame without a
      // page behaves as one with it for panning and marquee.
      className="absolute inset-0 z-10 overflow-hidden rounded-md border bg-card pointer-events-none"
    >
      {picture ? (
        <img
          src={picture}
          alt=""
          draggable={false}
          className={
            "size-full object-cover object-top transition-[opacity,filter] duration-200" +
            (loading ? " opacity-50 grayscale" : "")
          }
        />
      ) : null}
      {loading ? (
        <div className="absolute inset-0 grid place-items-center">
          <div style={{ transform: "scale(calc(1 / var(--canvas-zoom, 1)))" }}>
            <LoadingMark size={28} />
            <span className="sr-only">Loading</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
