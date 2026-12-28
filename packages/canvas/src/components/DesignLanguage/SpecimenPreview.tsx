import { Maximize2 } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type SpecimenScheme, specimenSrc } from "../../api.ts";
import { backend } from "../../backend.ts";
import { IframeChannel } from "../../iframe-channel.ts";
import { useRenderOrigin } from "../../render-origin.ts";
import { useCanvas } from "../../store.ts";
import { type ScrollPos, useDoubleBuffer } from "../Frame/useDoubleBuffer.ts";
import { useIframeOverrides } from "../Frame/useIframeOverrides.ts";
import { LookImagery } from "../Looks/LookImagery.tsx";
import { PendingRender } from "../PendingRender.tsx";
import { Button } from "../ui/button.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog.tsx";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group.tsx";

type Show = SpecimenScheme | "both";

/** The width the specimen is laid out at; a narrower pane scales it down rather than reflowing it. */
const SPECIMEN_WIDTH = 1120;

/**
 * The narrowest a specimen frame gets: a phone's width, where the specimen is
 * still legible at a little under a third of its size. A narrower pane scrolls
 * sideways rather than squeezing the frame further, down to nothing.
 */
const SPECIMEN_MIN_WIDTH = 320;

/**
 * The specimen: the design language on the design's own components. It is the
 * stage's subject, not a board — nothing here can be selected or edited, and
 * it appears in no board list. What it shows is whatever the theme says now.
 */
export function SpecimenPreview() {
  const scheme = useCanvas((s) => s.languageScheme);
  const setScheme = useCanvas((s) => s.setLanguageScheme);
  const hasDark = useCanvas((s) => Boolean(s.theme?.colorsDark));
  // Which theme the stage is on is settled once it has its baseline. Before
  // that — a link straight to the stage — `languageTheme` is still whatever it
  // was, and a render of it would only be thrown away.
  const opened = useCanvas((s) => s.languageBaseline !== null);
  // "Both" is this pane's own; either single scheme is the stage's, shared
  // with the role editor so the palette on show is the one being edited.
  const [both, setBoth] = useState(false);
  const show: Show = both ? "both" : scheme;
  const schemes: SpecimenScheme[] = both ? ["light", "dark"] : [scheme];

  return (
    <div className="flex-1 min-w-0 flex flex-col">
      <div className="flex items-center gap-3 border-b bg-card px-4 py-2">
        <span className="text-xs font-medium">Specimen</span>
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          This design's own components, drawn with the language as it stands. Read-only.
        </span>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          className="ml-auto"
          value={show}
          onValueChange={(v) => {
            if (v === "both") setBoth(true);
            else if (v === "light" || v === "dark") {
              setBoth(false);
              setScheme(v);
            }
          }}
        >
          <ToggleGroupItem value="light" className="text-xs">
            Light
          </ToggleGroupItem>
          <ToggleGroupItem value="dark" className="text-xs">
            Dark
          </ToggleGroupItem>
          <ToggleGroupItem value="both" className="text-xs">
            Both
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      {!hasDark && show !== "light" ? (
        <p className="border-b bg-muted/40 px-4 py-1.5 text-xs text-muted-foreground">
          This theme has no dark palette yet, so dark renders as light. A starting point or a seed
          colour gives it one.
        </p>
      ) : null}
      <div className="flex-1 min-h-0 flex gap-4 overflow-x-auto p-4">
        {opened ? (
          schemes.map((scheme) => <StageSpecimen key={scheme} scheme={scheme} />)
        ) : (
          <div
            className="relative flex-1 rounded-md bg-white ring-1 ring-border"
            style={{ minWidth: SPECIMEN_MIN_WIDTH }}
          >
            <PendingRender />
          </div>
        )}
        <LookColumn />
      </div>
    </div>
  );
}

/**
 * The images the Look on the stage came from, beside its specimen: what its
 * tokens are being set to match. Nothing for a Look without images.
 */
function LookColumn() {
  const themeName = useCanvas((s) => s.languageTheme);
  const looks = useCanvas((s) => s.looks);
  const refreshLooks = useCanvas((s) => s.refreshLooks);
  useEffect(() => {
    if (looks === null) void refreshLooks().catch(() => {});
  }, [looks, refreshLooks]);
  const look = looks?.find((l) => l.name === themeName)?.look;
  if (!look || look.images.length === 0) return null;
  return (
    <aside
      aria-label="The theme look's imagery"
      className="w-[220px] shrink-0 overflow-y-auto flex flex-col gap-2"
    >
      <span className="text-xs font-medium">Imagery</span>
      <LookImagery images={look.images} columns={1} />
      {look.imagery ? <p className="text-[11px] text-muted-foreground">{look.imagery}</p> : null}
    </aside>
  );
}

/** The stage's specimen: the theme it is on, re-rendered with every theme write. */
function StageSpecimen({ scheme }: { scheme: SpecimenScheme }) {
  useRenderOrigin();
  const themeVersion = useCanvas((s) => s.themeVersion);
  const themeName = useCanvas((s) => s.languageTheme);
  return (
    <SpecimenFrame
      scheme={scheme}
      src={specimenSrc(scheme, themeVersion, themeName)}
      rev={themeVersion}
    />
  );
}

/**
 * One specimen render, scaled to its box. `src` says which theme it draws:
 * the stage's, or a sketchbook direction's proposed tokens over it.
 */
export function SpecimenFrame({
  scheme,
  src,
  rev,
  expand,
}: {
  scheme: SpecimenScheme;
  src: string;
  /** Bumped when what `src` renders changed without the url changing. */
  rev: number;
  /** A title to open it full screen under; without one it has no such button. */
  expand?: string;
}) {
  const [open, setOpen] = useState(false);
  const origin = useRenderOrigin();
  const savedScroll = useRef<ScrollPos | null>(null);
  const { srcs, urls, front, painted, slotRefs, settleSlot } = useDoubleBuffer(src, savedScroll);
  // The same live previews a board frame gets: a face being browsed or a
  // rhythm control mid-drag paints here before it is committed.
  const channelRef = useRef<IframeChannel | null>(null);
  const replayOverrides = useIframeOverrides({
    channelRef,
    screenRev: rev,
    frontIsCurrent: srcs[front] === src,
  });
  // A channel to the visible document, for the overrides and for its scroll
  // offset — remembered so a re-render after a theme edit opens where this one
  // was scrolled.
  const frontSrc = srcs[front];
  const [slotA, slotB] = slotRefs;
  useEffect(() => {
    void frontSrc;
    void origin; // the iframes mount once the render origin is known
    const iframe = (front === 0 ? slotA : slotB).current;
    if (!iframe) return;
    const channel = new IframeChannel(iframe, {
      onReady: () => replayOverrides(channel),
      // The runtime turns a wheel into a pan request instead of scrolling. A
      // preview in a list moves the list; one with nothing around it to scroll
      // (full screen, the stage) scrolls its own page.
      onParentPan: (dx, dy) => {
        const pane = scrollingAncestor(box.current, dy);
        if (pane) pane.scrollBy({ left: dx, top: dy });
        else channel.send({ type: "scrollBy", x: dx, y: dy });
      },
      onScrollPos: (x, y) => {
        savedScroll.current = { x, y };
      },
    });
    channelRef.current = channel;
    channel.attach();
    return () => {
      channel.destroy();
      channelRef.current = null;
    };
  }, [front, frontSrc, origin, slotA, slotB, replayOverrides]);

  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: SPECIMEN_WIDTH, h: 800 });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const report = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    report();
    const observer = new ResizeObserver(report);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // The frame is held at its minimum width, but a pane not laid out yet (or
  // hidden) still measures 0 — and a scale of 0 sizes the iframe at 0/0.
  const width = Math.max(size.w, SPECIMEN_MIN_WIDTH);
  const scale = Math.min(1, width / SPECIMEN_WIDTH);

  return (
    <div
      ref={box}
      data-specimen={scheme}
      className="relative flex-1 overflow-hidden rounded-md bg-white ring-1 ring-border"
      style={{ minWidth: SPECIMEN_MIN_WIDTH }}
    >
      {([0, 1] as const).map((slot) =>
        srcs[slot] === null || origin === null ? null : (
          <iframe
            sandbox={backend.frameSandbox}
            key={slot}
            ref={slotRefs[slot]}
            title={`Specimen, ${scheme}${slot === front ? "" : " — loading"}`}
            src={urls[slot] as string}
            aria-hidden={slot === front ? undefined : true}
            onLoad={() => {
              if (settleSlot(slot)) channelRef.current?.attach();
            }}
            className={`absolute left-0 top-0 origin-top-left border-0${slot === front ? "" : " invisible"}`}
            style={{
              width: width / scale,
              height: size.h / scale,
              transform: scale === 1 ? undefined : `scale(${scale})`,
            }}
          />
        ),
      )}
      {painted ? null : <PendingRender />}
      {expand ? (
        <>
          <ExpandButton onClick={() => setOpen(true)} />
          <FullScreen title={expand} open={open} onOpenChange={setOpen}>
            <SpecimenFrame scheme={scheme} src={src} rev={rev} />
          </FullScreen>
        </>
      ) : null}
    </div>
  );
}

/** The nearest box around `el` that a wheel's `dy` would still move. */
function scrollingAncestor(el: HTMLElement | null, dy: number): HTMLElement | null {
  // A sideways swipe is for the preview itself: nothing around it scrolls sideways.
  if (dy === 0) return null;
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY !== "auto" && overflowY !== "scroll") continue;
    const room = dy > 0 ? node.scrollHeight - node.clientHeight - node.scrollTop : node.scrollTop;
    if (room > 0) return node;
  }
  return null;
}

/** Opens a preview full screen; it sits over the preview's top-right corner. */
export function ExpandButton({ onClick }: { onClick: () => void }) {
  return (
    <Button
      type="button"
      variant="secondary"
      size="icon-sm"
      aria-label="Open full screen"
      title="Open full screen"
      data-open-full-screen
      onClick={onClick}
      className="absolute right-2 top-2 shadow-sm opacity-70 hover:opacity-100 focus-visible:opacity-100"
    >
      <Maximize2 aria-hidden />
    </Button>
  );
}

/** A preview at the size of the window, to inspect it whole. */
function FullScreen({
  title,
  open,
  onOpenChange,
  children,
}: {
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-none sm:max-w-none w-[96vw] h-[94vh] flex flex-col gap-3 p-4 bg-card">
        <DialogHeader className="pr-10">
          <DialogTitle className="text-sm truncate">{title}</DialogTitle>
          <DialogDescription className="sr-only">Full-screen preview</DialogDescription>
        </DialogHeader>
        {open ? <div className="flex flex-1 min-h-0">{children}</div> : null}
      </DialogContent>
    </Dialog>
  );
}
