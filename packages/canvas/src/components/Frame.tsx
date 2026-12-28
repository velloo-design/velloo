import type { Frame as FrameT, ViewportPreset } from "@velloo/schema";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { backend } from "../backend.ts";
import { frameRenderSrc } from "../frame-render-src.ts";
import type { IframeChannel } from "../iframe-channel.ts";
import { useRenderOrigin } from "../render-origin.ts";
import { useCanvas } from "../store.ts";
import { useAnchoredPaths } from "./Frame/anchored-paths.ts";
import { boardLoads } from "./Frame/board-loads.ts";
import { FlowHandle } from "./Frame/FlowHandle.tsx";
import { FrameHeader, isCompactChrome } from "./Frame/FrameHeader.tsx";
import { FrameStandIn } from "./Frame/FrameStandIn.tsx";
import { FrameViewportPresets } from "./Frame/FrameViewportPresets.tsx";
import { frameWaiting, useFrameLoad } from "./Frame/frame-load.ts";
import { pictureUrl, useFramePicture } from "./Frame/frame-pictures.ts";
import { OVERVIEW_ZOOM, useLoadedReport } from "./Frame/load-queue.ts";
import { useChannelSync } from "./Frame/useChannelSync.ts";
import { type ScrollPos, useDoubleBuffer } from "./Frame/useDoubleBuffer.ts";
import { useFrameActions } from "./Frame/useFrameActions.ts";
import { useFrameChannel } from "./Frame/useFrameChannel.ts";
import { useFrameInteractions } from "./Frame/useFrameInteractions.ts";
import { useIframeOverrides } from "./Frame/useIframeOverrides.ts";
import { useSketchbookActions } from "./Frame/useSketchbookActions.ts";
import { Loading } from "./Loading.tsx";
import { PendingRender } from "./PendingRender.tsx";

/** The header and preset rows' height, about, for a skipped frame's size. */
const FRAME_CHROME_ALLOWANCE = 60;
/** Past any frame chrome at MIN_ZOOM (0.1), where a 40px row reaches 400px. */
const FRAME_CLIP_MARGIN = "1000px";
/**
 * Skipping off-screen frames needs that margin: without it (Safari has none)
 * the paint containment clips the header off every frame below the top row.
 */
const SKIP_OFFSCREEN =
  typeof CSS !== "undefined" && CSS.supports("overflow-clip-margin", FRAME_CLIP_MARGIN);

interface FrameProps {
  boardId: string;
  frame: FrameT;
  /**
   * The board's full frame list (stable per design refresh). The collision
   * set is derived here rather than passed pre-filtered so Board's props stay
   * referentially stable and `memo` can skip Frames on pan/zoom ticks.
   */
  frames: FrameT[];
  presets: ViewportPreset[];
  sharedCount: number;
}

/**
 * One placement on the Board: an iframe at the frame's chosen size, rendering
 * the referenced screen. Grab the header to drag; pull the edge handles to
 * resize. Resize clamps against neighboring frames so they never overlap.
 *
 * When the canvas cursor is in `hand` or `note` mode, the iframe's
 * pointer-events are disabled so the parent can capture drag/click through
 * the frame.
 *
 * Memoized: pan/zoom ticks re-render only Board's transform wrapper, so a
 * Frame reconciles only when its own props or store subscriptions change.
 */
export const Frame = memo(function Frame({
  boardId,
  frame,
  frames,
  presets,
  sharedCount,
}: FrameProps) {
  const otherFrames = useMemo(() => frames.filter((f) => f.id !== frame.id), [frames, frame.id]);
  const chromeHostRef = useRef<HTMLDivElement>(null);
  const frameRootRef = useRef<HTMLDivElement>(null);
  // Far frames wait to load until a pan brings them near, and give their
  // document up once enough others have been near since (live-frames.ts).
  // A boolean, not the zoom, as with compactChrome below.
  const overview = useCanvas((s) => s.canvasZoom < OVERVIEW_ZOOM);
  const screen = useCanvas((s) => s.screens[frame.screen]);
  // A near frame loads in its turn, nearest the pointer first (load-queue.ts);
  // one still waiting on its screen can't draw, so it takes no turn.
  const load = useFrameLoad({
    id: frame.id,
    box: frame,
    root: frameRootRef,
    ready: screen !== undefined,
    loads: boardLoads,
  });
  const { inView, live: near } = load;
  // No render origin yet (or the daemon is between ports): no document at all,
  // never one on the canvas's own origin. The frame shows as pending.
  const renderOrigin = useRenderOrigin();
  const live = near && renderOrigin !== null;
  const boardTheme = useCanvas((s) => s.boards[boardId]?.theme);
  // Per-screen version for the iframe cache-buster — editing another screen
  // must not reload this frame's iframe (only its own screen's edits should).
  const screenRev = useCanvas((s) => s.screenVersions[frame.screen] ?? 0);
  const themeVersion = useCanvas((s) => s.themeVersion);
  const designMode = useCanvas((s) => s.designMode);
  const cursorMode = useCanvas((s) => s.cursorMode);
  const wsConnected = useCanvas((s) => s.wsConnected);
  const setFrameInset = useCanvas((s) => s.setFrameInset);
  const glowNonce = useCanvas((s) => s.frameGlow[frame.id]);
  const [glowing, setGlowing] = useState(false);

  const sketchbookActions = useSketchbookActions(boardId, frame.id, screen);
  const { draftPos, draftSize, startDrag, startResize } = useFrameInteractions({
    boardId,
    frame,
    otherFrames,
  });

  const w = draftSize?.w ?? frame.w;
  const h = draftSize?.h ?? frame.h;
  const x = draftPos?.x ?? frame.x;
  const y = draftPos?.y ?? frame.y;
  const hasScreen = Boolean(screen);
  // A boolean, not the zoom: a zoom tick re-renders only the frames whose
  // header crosses the compact line, never all of them.
  const compactChrome = useCanvas((s) => isCompactChrome(w, s.canvasZoom));
  const { anchoredPaths, snippetPaths, anchoredPathsRef, snippetPathsRef } =
    useAnchoredPaths(frame);

  // The iframe src embeds only *committed* frame size — draft (mid-drag)
  // sizes stretch the element visually via width/height styling, so a resize
  // gesture doesn't navigate the iframe on every pointer-move tick; the one
  // reload happens on commit. While the daemon is unreachable the
  // src is frozen entirely: recomputing it (theme toggle, version bumps,
  // attempted resizes) would point the iframe at an unreachable /api/render
  // URL and blank the frame to gray.
  const computedSrc = frameRenderSrc({
    frame,
    canvasDefault: designMode,
    ...(boardTheme ? { boardTheme } : {}),
    screenRevision: screenRev,
    themeVersion,
  });
  const frozenSrcRef = useRef(computedSrc);
  if (wsConnected) frozenSrcRef.current = computedSrc;
  const src = frozenSrcRef.current;

  // Last scroll offset the iframe reported — restored after a reload so
  // theme toggles/edits and resize commits keep the user's place.
  const savedScrollRef = useRef<ScrollPos | null>(null);
  const { srcs, urls, front, painted, frontRef, slotRefs, settleSlot } = useDoubleBuffer(
    src,
    savedScrollRef,
    live,
  );
  // At an overview a frame without its page shows the daemon's picture of it;
  // one shown there also covers the page loading after a zoom back in.
  const picture = useFramePicture(
    overview && inView && !painted && renderOrigin !== null ? pictureUrl(src) : null,
  );
  useLoadedReport(frame.id, painted, boardLoads.queue);
  // On its way: loading now, or waiting its turn at a zoom where it will load.
  const loading = renderOrigin === null ? !painted : frameWaiting(load, painted, overview);

  // Measure the frame chrome instead of hardcoding its layout: the iframe's
  // offset from the frame origin (header row above) feeds annotation
  // anchoring, and the total vertical chrome feeds frame collision. The
  // ResizeObserver keeps the numbers true through chrome edits — label
  // wrapping, new badges, restyled headers.
  useEffect(() => {
    void hasScreen; // the measured host only exists once the screen loaded
    const host = chromeHostRef.current;
    if (!host) return;
    const column = host.parentElement;
    const report = () => {
      setFrameInset(frame.id, {
        x: host.offsetLeft,
        y: host.offsetTop,
        chromeH: (column?.offsetHeight ?? host.offsetHeight) - host.offsetHeight,
      });
    };
    report();
    const ro = new ResizeObserver(report);
    if (column) ro.observe(column);
    ro.observe(host);
    return () => {
      ro.disconnect();
      setFrameInset(frame.id, null);
    };
  }, [frame.id, hasScreen, setFrameInset]);

  const onReadyRef = useRef<((channel: IframeChannel) => void) | null>(null);
  const channelRef = useFrameChannel({
    boardId,
    frame,
    iframeRef: frontRef,
    // The iframe mounts once the screen has loaded and the frame is near.
    hasScreen: hasScreen && live,
    savedScrollRef,
    anchoredPathsRef,
    snippetPathsRef,
    onReadyRef,
  });
  useChannelSync(channelRef, frame, anchoredPaths, snippetPaths);
  onReadyRef.current = useIframeOverrides({
    channelRef,
    screenRev,
    frontIsCurrent: srcs[front] === src,
  });

  // Frame-level glow for screen-, frame-, and theme-level agent ops.
  useEffect(() => {
    if (!glowNonce) return;
    setGlowing(true);
    const timer = setTimeout(() => setGlowing(false), 1400);
    return () => clearTimeout(timer);
  }, [glowNonce]);

  const frameLabel = frame.label ?? screen?.name ?? frame.screen;
  const actions = useFrameActions({ boardId, frame, frameLabel, boardTheme });
  const passThrough = cursorMode === "hand";

  return (
    <div
      className="absolute group"
      style={{
        left: x,
        top: y,
        // Off-screen frames skip style and layout. Their chrome reads
        // `--canvas-zoom`, so without this every zoom tick restyled every
        // frame's header on the board — tens of thousands of nodes. The
        // intrinsic size is the frame's own, since the board's load-ahead
        // observes this box while its content is skipped.
        // `auto` brings paint containment, which clips to this box — and the
        // counter-scaled header and preset row reach past it, by their own
        // height × (1 / zoom). A fixed margin: Chrome computes one built from
        // `var(--canvas-zoom)` as 0.
        ...(SKIP_OFFSCREEN && {
          contentVisibility: "auto",
          containIntrinsicSize: `auto ${w}px auto ${h + FRAME_CHROME_ALLOWANCE}px`,
          overflowClipMargin: FRAME_CLIP_MARGIN,
        }),
      }}
      ref={frameRootRef}
      data-frame-id={frame.id}
      data-group-id={frame.group ?? ""}
    >
      <div className="flex flex-col gap-1">
        {/*
          Counter-scale the chrome against the board zoom so the title, size
          inputs, and menu render at a constant, readable size. The layout box
          is sized to w×zoom and scaled back by 1/zoom, so the visual width
          always matches the frame; origin bottom-left grows the row upward,
          away from the iframe.
        */}
        <div
          style={{
            width: `calc(${w}px * var(--canvas-zoom, 1))`,
            transform: "scale(calc(1 / var(--canvas-zoom, 1)))",
            transformOrigin: "bottom left",
          }}
        >
          <FrameHeader
            label={frameLabel}
            w={w}
            h={h}
            sharedCount={sharedCount}
            library={screen?.library ?? null}
            presets={presets}
            scheme={frame.scheme}
            fit={frame.fit === "content"}
            canvasDefault={designMode}
            compact={compactChrome}
            onPointerDownGrip={startDrag}
            onRemove={actions.requestRemove}
            onExport={actions.onExport}
            onResize={actions.onResize}
            onPreview={actions.onPreview}
            onAddSibling={actions.onAddSibling}
            onSchemeChange={actions.onSchemeChange}
            onFitChange={actions.onFitChange}
            onRename={actions.onRename}
            moveTargets={actions.moveTargets}
            onMoveToBoard={actions.onMoveToBoard}
            onMoveToNewBoard={actions.requestMoveToNewBoard}
            sketchbook={sketchbookActions}
          />
        </div>

        {!screen ? (
          <div
            style={{ width: w, height: h }}
            className="border border-dashed border-muted-foreground/30 rounded-md grid place-items-center text-xs text-muted-foreground"
          >
            <Loading size={28} label={frame.screen} className="flex-col" />
          </div>
        ) : (
          <div
            ref={chromeHostRef}
            className={
              "relative" +
              (glowing
                ? " rounded-md ring-2 ring-primary/70 shadow-[0_0_18px_2px] shadow-primary/25 transition-shadow duration-300"
                : "")
            }
            style={{ width: w, height: h }}
          >
            {([0, 1] as const).map((slot) =>
              srcs[slot] === null || !live ? null : (
                <iframe
                  sandbox={backend.frameSandbox}
                  key={slot}
                  ref={slotRefs[slot]}
                  title={`${screen.name} (${frame.id})${slot === front ? "" : " — loading"}`}
                  src={urls[slot] as string}
                  width={w}
                  height={h}
                  onLoad={() => {
                    // First paint of the visible slot (initial mount) — start the handshake.
                    if (settleSlot(slot)) channelRef.current?.attach();
                  }}
                  aria-hidden={slot === front ? undefined : true}
                  className={
                    "velloo-frame-iframe absolute inset-0 rounded-md bg-white ring-1 ring-border" +
                    (slot === front ? "" : " invisible")
                  }
                  style={{
                    width: w,
                    height: h,
                    // Until the visible document has drawn, Velloo's runtime
                    // isn't in it to forward the wheel, and a page mid-load
                    // swallows a pan that starts over it. Left unset when it
                    // takes the pointer, so the board's gesture rule can win.
                    ...(slot === front && painted && !passThrough
                      ? {}
                      : { pointerEvents: "none" as const }),
                  }}
                />
              ),
            )}
            {painted ? null : picture !== null || !loading ? (
              <FrameStandIn picture={picture} loading={loading} />
            ) : (
              <PendingRender counterZoom />
            )}
            {/*
              Resize handles. Faint dashed edge by default; firms up on
              hover but stays accent/40 rather than full accent so the
              frame's content isn't drowned out.
            */}
            <div
              onPointerDown={startResize("e")}
              className="absolute top-0 right-0 h-full w-0.5 cursor-ew-resize opacity-0 group-hover:opacity-100 transition-opacity border-r border-dashed border-primary/40 hover:border-solid hover:border-r-2 hover:border-primary/70"
              role="presentation"
            />
            <div
              onPointerDown={startResize("s")}
              className="absolute bottom-0 left-0 w-full h-0.5 cursor-ns-resize opacity-0 group-hover:opacity-100 transition-opacity border-b border-dashed border-primary/40 hover:border-solid hover:border-b-2 hover:border-primary/70"
              role="presentation"
            />
            <div
              onPointerDown={startResize("se")}
              className="absolute bottom-0 right-0 h-2 w-2 cursor-nwse-resize opacity-0 group-hover:opacity-100 transition-opacity bg-primary/50 hover:bg-primary rounded-br"
              role="presentation"
            />
            <FlowHandle frameId={frame.id} />
          </div>
        )}

        <div
          style={{
            width: `calc(${w}px * var(--canvas-zoom, 1))`,
            transform: "scale(calc(1 / var(--canvas-zoom, 1)))",
            transformOrigin: "top left",
          }}
        >
          <FrameViewportPresets frame={frame} presets={presets} onPick={actions.onPickPreset} />
        </div>
      </div>
    </div>
  );
});
