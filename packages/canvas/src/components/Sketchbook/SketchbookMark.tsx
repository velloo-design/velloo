/**
 * The sketchbook's mark, drawn as a Lucide icon so it sits with the ones
 * around it: on a 24 grid, stroked in the text colour, 2 wide, round ends.
 * Velloo's rounded frame split at the corners into two halves, with a brush
 * laid across the gap. It takes its size the same way a Lucide icon does,
 * 24 by default and otherwise from its slot or a size class.
 */
const FRAME_TOP = "M3 12V6a3 3 0 0 1 3-3h6";
const FRAME_BOTTOM = "M21 12v6a3 3 0 0 1-3 3h-6";
const HANDLE = "M4.5 19.5 13 11";
const BRISTLES = "M13 11c.8-3.2 3.6-6 7.5-7.5C19 7.4 16.2 10.2 13 11Z";

/**
 * The mark at work, for a wait of a few seconds or more: the brush paints the
 * frame in, one half and then the other, holds, and the frame lets go before
 * it starts over. Slow on purpose, so it reads as calm rather than as a
 * spinner; with reduced motion it is the still mark.
 *
 * Each half is one dash of a normalised `pathLength`, with the gap pushed a
 * little past either end so the round caps leave no dot while it is hidden.
 */
const WORKING_CSS = `
@keyframes sketchbook-mark-top {
  0% { stroke-dashoffset: 1.1; }
  22%, 82% { stroke-dashoffset: 0; }
  100% { stroke-dashoffset: -1.1; }
}
@keyframes sketchbook-mark-bottom {
  0%, 22% { stroke-dashoffset: 1.1; }
  44%, 86% { stroke-dashoffset: 0; }
  100% { stroke-dashoffset: -1.1; }
}
@keyframes sketchbook-mark-brush {
  0%, 44%, 100% { transform: rotate(0deg); }
  11%, 33% { transform: rotate(-7deg); }
  22% { transform: rotate(7deg); }
}
.sketchbook-mark-top, .sketchbook-mark-bottom {
  stroke-dasharray: 1 2;
  animation: 6s ease-in-out infinite backwards;
}
.sketchbook-mark-top { animation-name: sketchbook-mark-top; }
.sketchbook-mark-bottom { animation-name: sketchbook-mark-bottom; }
.sketchbook-mark-brush {
  transform-origin: 4.5px 19.5px;
  animation: sketchbook-mark-brush 6s ease-in-out infinite;
}
@media (prefers-reduced-motion: reduce) {
  .sketchbook-mark-top, .sketchbook-mark-bottom, .sketchbook-mark-brush {
    animation: none;
    stroke-dashoffset: 0;
  }
}
`;

export function SketchbookMark({
  className,
  animated = false,
}: {
  className?: string | undefined;
  /** At work: for a wait, such as the agent writing the brief. */
  animated?: boolean;
}) {
  // Outside the svg: React hoists and dedupes a <style href> only in HTML.
  return (
    <>
      {animated ? (
        <style href="sketchbook-mark-working" precedence="default">
          {WORKING_CSS}
        </style>
      ) : null}
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden
        data-sketchbook-mark={animated ? "animated" : ""}
      >
        <path
          d={FRAME_TOP}
          pathLength={1}
          className={animated ? "sketchbook-mark-top" : undefined}
        />
        <path
          d={FRAME_BOTTOM}
          pathLength={1}
          className={animated ? "sketchbook-mark-bottom" : undefined}
        />
        <g className={animated ? "sketchbook-mark-brush" : undefined}>
          <path d={HANDLE} />
          <path d={BRISTLES} />
        </g>
      </svg>
    </>
  );
}
