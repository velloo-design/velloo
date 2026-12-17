import type { Board as BoardT } from "@velloo/schema";
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { fitToContent, wheelZoomFactor, zoomAtPoint } from "../board-geometry.ts";
import { boardGesturing, noteBoardGesture, onBoardGesture } from "../board-gesture.ts";
import { readBoardView, writeBoardView } from "../board-memory.ts";
import { useCanvas } from "../store.ts";
import { useViewportPresets } from "../viewport-presets.ts";
import { CommentPinsLayer } from "./CommentPinsLayer.tsx";
import { FlowLayer } from "./FlowLayer.tsx";
import { FrameDialogs } from "./Frame/FrameDialogs.tsx";
import { OVERVIEW_ZOOM } from "./Frame/FrameStandIn.tsx";
import { refocusLoads, setLoadCenter, setLoadPointer } from "./Frame/load-queue.ts";
import { Frame } from "./Frame.tsx";
import { NodeHud } from "./hud/NodeHud.tsx";
import { SelectionLayer } from "./hud/SelectionLayer.tsx";
import { NotesLayer } from "./NotesLayer.tsx";
import { PendingCommentComposer } from "./PendingCommentComposer.tsx";

interface BoardProps {
  board: BoardT;
}

/**
 * The infinite canvas for one board. Frames are absolutely positioned in
 * board coords; a pan+zoom transform wraps the world.
 *
 * Pan in hand-tool / Space-hold mode; zoom on Cmd/Ctrl+wheel. Frames disable
 * their iframe pointer-events when the cursor is in hand/note mode so
 * dragging works seamlessly across the whole surface.
 */
export function Board({ board }: BoardProps) {
  // Deliberately NOT subscribed to pan/zoom: wheel/drag ticks must not
  // re-render the whole board. The transform lives in BoardWorld; handlers
  // read pan/zoom via useCanvas.getState().
  const setZoom = useCanvas((s) => s.setCanvasZoom);
  const setPan = useCanvas((s) => s.setPan);
  const cursorMode = useCanvas((s) => s.cursorMode);
  const presets = useViewportPresets();
  const [panning, setPanning] = useState(false);
  // Note mode: where a drag that will become a note started, and where it is now.
  const [noteRect, setNoteRect] = useState<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);

  const wrapperRef = useRef<HTMLDivElement>(null);
  const panRef = useRef<{
    startX: number;
    startY: number;
    startPan: { x: number; y: number };
  } | null>(null);

  const bounds = useMemo(() => {
    let maxX = 800;
    let maxY = 600;
    for (const f of board.frames) {
      if (f.x + f.w > maxX) maxX = f.x + f.w;
      if (f.y + f.h > maxY) maxY = f.y + f.h;
    }
    return { w: maxX + 600, h: maxY + 400 };
  }, [board.frames]);

  const sharedScreenCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const f of board.frames) counts[f.screen] = (counts[f.screen] ?? 0) + 1;
    return counts;
  }, [board.frames]);

  /**
   * On board mount (or board switch): restore the user's saved pan +
   * zoom for this board from localStorage. If there's no saved view
   * (first time seeing this board), fall back to fit-to-content so the
   * board's frames center in the visible area.
   *
   * Only runs once per board id — once the user pans/zooms, we don't
   * yank the view back, and we persist their changes via the
   * pan/zoom watcher effect below.
   */
  const restoredRef = useRef<string | null>(null);
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    if (restoredRef.current === board.id) return;

    const saved = readBoardView(board.id);
    if (saved) {
      setZoom(saved.zoom);
      setPan(saved.pan);
      restoredRef.current = board.id;
      return;
    }

    // First-time view: compute fit-to-content (shared with the cloud viewer).
    if (board.frames.length === 0) {
      restoredRef.current = board.id;
      return;
    }
    const apply = () => {
      const fit = fitToContent(board.frames, el.clientWidth, el.clientHeight);
      if (!fit) return false;
      // Reset native scroll so the transform alone positions content.
      setZoom(fit.zoom);
      setPan(fit.pan);
      restoredRef.current = board.id;
      return true;
    };

    // Try right now; retry on the next frame for the common "wrapper
    // not laid out yet" case. If neither attempt works (slow first
    // paint, fonts loading, sidebar still expanding), watch the
    // wrapper with ResizeObserver and re-apply as soon as it gets
    // real dimensions — then disconnect.
    if (apply()) return;
    let ro: ResizeObserver | null = null;
    const rafId = requestAnimationFrame(() => {
      if (apply()) return;
      ro = new ResizeObserver(() => {
        if (apply()) ro?.disconnect();
      });
      ro.observe(el);
    });
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [board.id, board.frames, setZoom, setPan]);

  // Bound once: the handler reads pan/zoom through getState() so it never
  // goes stale, instead of re-adding the listener on every pan/zoom tick.
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const state = useCanvas.getState();
      noteBoardGesture();
      if (e.metaKey || e.ctrlKey) {
        // Cmd/Ctrl + wheel → zoom anchored on the cursor. Keeps
        // the world coordinate under the cursor pinned across the
        // zoom step so the user doesn't have to re-pan after each
        // zoom in/out.
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const cx = e.clientX - rect.left;
        const cy = e.clientY - rect.top;
        const next = zoomAtPoint(cx, cy, wheelZoomFactor(e.deltaY), {
          zoom: state.canvasZoom,
          pan: state.pan,
        });
        state.setCanvasZoom(next.zoom);
        state.setPan(next.pan);
        return;
      }
      // Plain wheel → pan via transform. We don't use native overflow
      // scrolling because transform changes don't affect scroll size,
      // which made the canvas feel like it had a "wrong-sized" world
      // depending on zoom. Now pan is the only movement axis.
      e.preventDefault();
      state.setPan({ x: state.pan.x - e.deltaX, y: state.pan.y - e.deltaY });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // While the board moves under a still cursor, every frame it crosses would
  // take the pointer: hover reports from each document, and a frame still
  // loading swallows the wheel outright. Frames ignore the pointer until the
  // gesture settles, so the whole gesture lands on the board. Set on the
  // element rather than through state: a gesture must not re-render the board.
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    return onBoardGesture((active) => {
      el.toggleAttribute("data-board-gesture", active);
      if (active && useCanvas.getState().hover !== null) useCanvas.getState().setHover(null);
    });
  }, []);

  // Frames load nearest the pointer first, or the middle of the view when the
  // pointer is off the board. Over a loaded page the board never sees the
  // pointer; a pinch there reports its anchor instead (useFrameChannel).
  // biome-ignore lint/correctness/useExhaustiveDependencies: clientToBoard reads only the ref and the store
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    setLoadCenter(() => {
      const rect = el.getBoundingClientRect();
      return clientToBoard(rect.left + rect.width / 2, rect.top + rect.height / 2);
    });
    let raf = 0;
    const onMove = (e: PointerEvent) => {
      if (raf) return;
      const { clientX, clientY } = e;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setLoadPointer(clientToBoard(clientX, clientY));
      });
    };
    const onLeave = () => {
      cancelAnimationFrame(raf);
      raf = 0;
      setLoadPointer(null);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerleave", onLeave);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", onLeave);
      setLoadPointer(null);
    };
  }, []);

  // Crossing into an overview stops new loads but the nearest few; crossing out
  // lets the rest load, nearest first.
  const overview = useCanvas((s) => s.canvasZoom < OVERVIEW_ZOOM);
  useEffect(() => {
    void overview;
    refocusLoads();
  }, [overview]);

  /** Translate a client-space pointer event to world (board) coords. */
  const clientToBoard = (clientX: number, clientY: number): { x: number; y: number } => {
    const el = wrapperRef.current;
    if (!el) return { x: 0, y: 0 };
    const { canvasZoom: zoom, pan } = useCanvas.getState();
    const rect = el.getBoundingClientRect();
    // The world is `translate(pan) scale(zoom)` of the wrapper's content.
    // Reverse it: subtract the wrapper's top-left and pan, divide by
    // zoom. (No scroll offsets — the wrapper is `overflow-clip`, so pan is
    // the only movement mechanism.)
    return {
      x: (clientX - rect.left - pan.x) / zoom,
      y: (clientY - rect.top - pan.y) / zoom,
    };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (cursorMode === "hand") {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      panRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        startPan: { ...useCanvas.getState().pan },
      };
      setPanning(true);
      return;
    }
    // Note and comment mode both split the same way: a click that lands on
    // board chrome is about the board, and one that lands inside a frame is
    // about a node — the latter arrives via the iframe's select channel, not
    // here, so this branch only ever handles the free-placement half.
    const onBoardChrome =
      e.target === e.currentTarget || Boolean((e.target as HTMLElement).dataset?.vellooBoardWorld);
    if (cursorMode === "note" && onBoardChrome) {
      const where = clientToBoard(e.clientX, e.clientY);
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      setNoteRect({ x0: where.x, y0: where.y, x1: where.x, y1: where.y });
      return;
    }
    if (cursorMode === "comment" && onBoardChrome) {
      const where = clientToBoard(e.clientX, e.clientY);
      e.preventDefault();
      useCanvas.getState().beginComment({ kind: "board", boardId: board.id, ...where });
      return;
    }
    // Select: clicking the board chrome (not a frame/note/card) clears the
    // current node selection.
    if (onBoardChrome) useCanvas.getState().setSelection(null);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (noteRect) {
      const where = clientToBoard(e.clientX, e.clientY);
      setNoteRect({ ...noteRect, x1: where.x, y1: where.y });
      return;
    }
    const p = panRef.current;
    if (!p) return;
    setPan({
      x: p.startPan.x + (e.clientX - p.startX),
      y: p.startPan.y + (e.clientY - p.startY),
    });
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (noteRect) {
      setNoteRect(null);
      useCanvas.getState().createNote(noteFromDrag(noteRect, useCanvas.getState().canvasZoom));
      return;
    }
    if (!panRef.current) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // The captured element may already be detached; ignore.
    }
    panRef.current = null;
    setPanning(false);
  };

  // Safety net: if a pan starts and the pointer is released outside the
  // wrapper (e.g. browser dispatches the up to a foreign iframe or the
  // capture is lost on an unrelated re-render), the wrapper never gets
  // pointerup and `panRef` stays set — every subsequent mousemove drags
  // the world. A window-level pointerup catches every release and clears
  // the ref so the pointer tool can never get permanently wedged.
  useEffect(() => {
    const onWindowUp = () => {
      panRef.current = null;
      setPanning(false);
    };
    window.addEventListener("pointerup", onWindowUp);
    window.addEventListener("pointercancel", onWindowUp);
    window.addEventListener("blur", onWindowUp);
    return () => {
      window.removeEventListener("pointerup", onWindowUp);
      window.removeEventListener("pointercancel", onWindowUp);
      window.removeEventListener("blur", onWindowUp);
    };
  }, []);

  // When cursor mode changes (e.g. user Esc'd out of hand or note),
  // clear any in-flight pan state defensively. Stops "tool sometimes
  // doesn't work" wedges where panRef survived a mode flip.
  useEffect(() => {
    if (cursorMode !== "hand") {
      panRef.current = null;
      setPanning(false);
    }
  }, [cursorMode]);

  return (
    <div
      ref={wrapperRef}
      data-velloo-board="true"
      // Clip, not hidden: a hidden overflow is still a scroll container, and
      // an element focusing inside a frame (a login page's autofocus) scrolls
      // it — offsetting the whole board from the pan every pointer maps by.
      // Clip isn't a scroll container, so as a flex item it would grow to its
      // content; min-h-0/min-w-0 hold it to the space it's given.
      className="flex-1 min-h-0 min-w-0 overflow-clip bg-muted/30 relative"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      style={{
        cursor:
          cursorMode === "hand"
            ? panning
              ? "grabbing"
              : "grab"
            : cursorMode === "note"
              ? "crosshair"
              : cursorMode === "comment"
                ? "cell"
                : "default",
      }}
    >
      <BoardWorld boardId={board.id} restoredRef={restoredRef} w={bounds.w} h={bounds.h}>
        {board.frames.map((frame) => (
          <Frame
            key={frame.id}
            boardId={board.id}
            frame={frame}
            frames={board.frames}
            presets={presets}
            sharedCount={sharedScreenCounts[frame.screen] ?? 1}
          />
        ))}
        {/* Over the frames they join, under everything a person reads or grabs. */}
        <FlowLayer />
        {/* Under the markup: a resize box must never cover a pin or a note. */}
        <SelectionLayer />
        <NotesLayer />
        {noteRect ? <NoteDragPreview rect={noteRect} /> : null}
        <PendingCommentComposer />
        <CommentPinsLayer />
      </BoardWorld>
      <NodeHud />
      <FrameDialogs />
    </div>
  );
}

/**
 * The pan/zoom transform wrapper — the only place that subscribes to
 * pan/zoom, so wheel/drag ticks re-render just this div. `children` are
 * built by Board (which doesn't subscribe), so their element identity is
 * stable across ticks and React skips reconciling the frame subtree.
 */
function BoardWorld({
  boardId,
  restoredRef,
  w,
  h,
  children,
}: {
  boardId: string;
  /** Set by Board's restore effect; persistence must wait for it. */
  restoredRef: RefObject<string | null>;
  w: number;
  h: number;
  children: ReactNode;
}) {
  const zoom = useCanvas((s) => s.canvasZoom);
  const pan = useCanvas((s) => s.pan);
  // The zoom the frame chrome counter-scales against holds still through a
  // wheel or pinch: changing it restyles every header on the board, 6ms a
  // tick on a board of 400 frames, while the transform alone costs nothing.
  // The chrome scales with the board for the length of the gesture and
  // settles at its readable size when it ends.
  const chromeZoomRef = useRef(zoom);
  if (!boardGesturing()) chromeZoomRef.current = zoom;
  const [, settle] = useState(0);
  useEffect(
    () =>
      onBoardGesture((active) => {
        if (!active) settle((n) => n + 1);
      }),
    [],
  );

  // Persist pan + zoom whenever they change, scoped per board. A
  // small debounce keeps localStorage writes off the wheel/drag hot
  // path — we only write 150ms after the user stops manipulating.
  useEffect(() => {
    if (restoredRef.current !== boardId) return;
    const t = setTimeout(() => writeBoardView(boardId, { pan, zoom }), 150);
    return () => clearTimeout(t);
  }, [boardId, pan, zoom, restoredRef]);

  return (
    <div
      data-velloo-board-world="true"
      className="relative origin-top-left"
      style={
        {
          width: w,
          height: h,
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          // Frame chrome (headers, preset chips) counter-scales against this
          // so labels stay readable at any zoom — pure CSS, so zoom ticks
          // still re-render only this wrapper, never the frames.
          "--canvas-zoom": chromeZoomRef.current,
        } as React.CSSProperties
      }
    >
      {children}
    </div>
  );
}

/** Below this many screen px, a note-mode drag was a click. */
const NOTE_CLICK_SLOP = 4;
const NOTE_MIN = { w: 120, h: 32 };

/**
 * The note a note-mode gesture asks for: a click places one at the default
 * size; a drag gives it the rectangle the user drew, held to a legible minimum.
 */
export function noteFromDrag(
  rect: { x0: number; y0: number; x1: number; y1: number },
  zoom: number,
): { x: number; y: number; width?: number; height?: number } {
  const x = Math.min(rect.x0, rect.x1);
  const y = Math.min(rect.y0, rect.y1);
  const w = Math.abs(rect.x1 - rect.x0);
  const h = Math.abs(rect.y1 - rect.y0);
  const slop = NOTE_CLICK_SLOP / (zoom || 1);
  if (w < slop && h < slop) return { x: rect.x0, y: rect.y0 };
  return { x, y, width: Math.max(NOTE_MIN.w, w), height: Math.max(NOTE_MIN.h, h) };
}

function NoteDragPreview({ rect }: { rect: { x0: number; y0: number; x1: number; y1: number } }) {
  const x = Math.min(rect.x0, rect.x1);
  const y = Math.min(rect.y0, rect.y1);
  const w = Math.abs(rect.x1 - rect.x0);
  const h = Math.abs(rect.y1 - rect.y0);
  return (
    <div
      aria-hidden="true"
      data-note-drag-preview
      className="pointer-events-none absolute rounded-sm border border-dashed border-primary bg-primary/5"
      style={{ left: x, top: y, width: w, height: h }}
    />
  );
}
