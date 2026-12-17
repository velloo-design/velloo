/**
 * Below this zoom a frame that has no document yet doesn't start one: the
 * whole board is in view, every frame is near, and a page per frame is what
 * made an overview of a large board crawl. A frame already showing its page
 * keeps it.
 */
export const OVERVIEW_ZOOM = 0.3;

/**
 * What a frame without a document shows: a quiet card the size of the frame.
 * Not the loading mark — nothing is loading, and a board of them animating at
 * once repaints continuously. The frame's name is in its header.
 */
export function FrameStandIn() {
  return (
    <div
      aria-hidden="true"
      data-frame-stand-in
      // Transparent to the pointer, like the pending cover: a frame without a
      // page behaves as one with it for panning and marquee.
      className="absolute inset-0 rounded-md border bg-card pointer-events-none"
    />
  );
}
