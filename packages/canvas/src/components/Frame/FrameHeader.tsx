import type { FrameScheme, ViewportPreset } from "@velloo/schema";
import {
  Check,
  Copy,
  Download,
  FolderInput,
  FolderPlus,
  GripVertical,
  LayoutDashboard,
  Library as LibraryIcon,
  Link2,
  Maximize2,
  Moon,
  MoreHorizontal,
  MoveVertical,
  Paintbrush,
  Pencil,
  Plus,
  RefreshCw,
  Sun,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { backend } from "../../backend.ts";
import { ICON_MENU_WIDTH } from "../../lib/utils.ts";
import { SketchbookMark } from "../Sketchbook/SketchbookMark.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx";
import { FrameSchemeMenu } from "./FrameSchemeMenu.tsx";
import type { SketchbookFrameActions } from "./useSketchbookActions.ts";

interface FrameHeaderProps {
  label: string;
  w: number;
  h: number;
  sharedCount: number;
  /**
   * The library id this frame's screen pins. When unset we
   * skip rendering the badge — a single-library folder doesn't need
   * the extra chrome.
   */
  library?: string | null | undefined;
  /** Viewport presets offered by the "new frame of this screen" menu. */
  presets: ViewportPreset[];
  /** Persisted frame pin; absent means follow canvasDefault. */
  scheme?: FrameScheme | undefined;
  canvasDefault: FrameScheme;
  /** The frame's height follows its screen's content (`fit: "content"`). */
  fit?: boolean | undefined;
  /** Shed everything but the name and the menu: see `isCompactChrome`. */
  compact: boolean;
  onPointerDownGrip: (e: React.PointerEvent<HTMLDivElement>) => void;
  onRemove: () => void;
  /** Open the export dialog for this frame (PNG / PDF / standalone HTML). */
  onExport: () => void;
  /** Commit a new size from the header's inline w/h inputs. */
  onResize: (next: { w?: number; h?: number }) => void;
  /** Open the full-screen preview modal for this frame's screen. */
  onPreview: () => void;
  /** Place a sibling frame of the same screen at the given size. */
  onAddSibling: (size: { w: number; h: number }) => void;
  onSchemeChange: (scheme: FrameScheme | null) => void;
  /** Start or stop the height following the screen's content. */
  onFitChange: (fit: boolean) => void;
  /** Commit a new name for what the header shows: the frame's label, else its screen's name. */
  /** Resolves false when the rename didn't happen. */
  onRename: (name: string) => Promise<boolean>;
  /** Live boards this frame can move to — every board but the one it's on. */
  moveTargets: { id: string; name: string }[];
  onMoveToBoard: (boardId: string) => void;
  /** Open the "name a new board" dialog; the move follows once it's created. */
  onMoveToNewBoard: () => void;
  /** Where the screen came from and the agent work on it; absent offers none. */
  sketchbook?: SketchbookFrameActions | undefined;
}

const MIN_SIZE = 120;
const MAX_SIZE = 4096;

/**
 * Below this on-screen width the header sheds everything but the name and the
 * actions menu. The fixed parts — grip, size inputs, badges, menu — need about
 * 135px between them, so anything narrower left the label no room and the row
 * spilled across the neighbouring frames.
 */
const COMPACT_WIDTH = 190;

/**
 * Whether a frame `w` wide has too little chrome at `zoom` for the full row.
 * The row counter-scales against the zoom, so its on-screen width — not `w` —
 * is the space it has. A boolean on purpose: the frame subscribes to this, not
 * to the zoom, so a zoom tick re-renders only the frames that cross the line.
 */
export function isCompactChrome(w: number, zoom: number): boolean {
  return w * zoom < COMPACT_WIDTH;
}

function clamp(n: number): number {
  return Math.max(MIN_SIZE, Math.min(MAX_SIZE, Math.round(n)));
}

/**
 * Top row of a frame: drag grip, label + editable size inputs,
 * shared-screen badge, and the remove button (visible on hover).
 *
 * A frame that pins its own colour scheme says so with a sun/moon badge — the
 * pin is otherwise only visible by opening the menu, or by noticing the frame
 * didn't follow when the canvas default changed. A frame whose height follows
 * its screen says so the same way, beside the height it currently has: typing
 * a height there (or dragging the frame's edge) is how it stops.
 *
 * The row is as wide as the frame is on screen, so zooming out shrinks it
 * until only the name and the actions menu still fit — see `COMPACT_WIDTH`.
 *
 * The size readout is a pair of `<input type="number">` so power users
 * can type an exact size or press ↑/↓ to nudge the frame by 1px (or
 * step=10 with Shift). Commits on Enter or blur — typing doesn't
 * roundtrip to the server every keystroke.
 */
export function FrameHeader({
  label,
  w,
  h,
  sharedCount,
  library,
  presets,
  scheme,
  canvasDefault,
  fit,
  compact,
  onPointerDownGrip,
  onRemove,
  onExport,
  onResize,
  onPreview,
  onAddSibling,
  onSchemeChange,
  onFitChange,
  onRename,
  moveTargets,
  onMoveToBoard,
  onMoveToNewBoard,
  sketchbook,
}: FrameHeaderProps) {
  const [renaming, setRenaming] = useState(false);
  // The committed name, shown until the saved one arrives as `label` — without
  // it the old name flashes back for the length of the round trip.
  const [pendingName, setPendingName] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new label is what ends the wait
  useEffect(() => setPendingName(null), [label]);
  const shownLabel = pendingName ?? label;
  // Set by the Rename item so the menu, on closing, leaves focus with the
  // name input instead of handing it back to its trigger.
  const renameFromMenu = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const stale = sketchbook?.inspiration?.stale ? sketchbook.inspiration : undefined;
  return (
    <div className="flex items-center justify-between gap-2 overflow-hidden text-xs text-muted-foreground">
      <div className="flex items-center gap-1 min-w-0">
        <div
          onPointerDown={onPointerDownGrip}
          className="shrink-0 h-4 w-4 grid place-items-center rounded cursor-grab active:cursor-grabbing text-muted-foreground hover:text-foreground hover:bg-card"
          title="Drag to move"
          role="presentation"
        >
          <GripVertical size={12} strokeWidth={2} />
        </div>
        {renaming ? (
          <NameInput
            ref={nameInput}
            focusOnMount={!renameFromMenu.current}
            value={label}
            onCommit={(name) => {
              setRenaming(false);
              setPendingName(name);
              void onRename(name).then((ok) => {
                if (!ok) setPendingName(null);
              });
            }}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          // biome-ignore lint/a11y/noStaticElementInteractions: a mouse shortcut for the menu's Rename, which is the keyboard path
          <span
            className="font-medium truncate"
            title={shownLabel}
            onDoubleClick={() => setRenaming(true)}
          >
            {shownLabel}
          </span>
        )}
        {compact ? null : (
          <span className="inline-flex shrink-0 items-center gap-0.5 opacity-60 tabular-nums">
            <SizeInput
              value={w}
              ariaLabel="frame width"
              onCommit={(v) => onResize({ w: clamp(v) })}
            />
            <span className="opacity-60">×</span>
            <SizeInput
              value={h}
              ariaLabel="frame height"
              onCommit={(v) => onResize({ h: clamp(v) })}
            />
          </span>
        )}
        {fit && !compact ? (
          <span
            className="inline-flex shrink-0 items-center rounded px-1 py-0.5 text-[10px] bg-muted text-muted-foreground"
            title="Height follows the screen's content. Type a height or drag the frame's edge to set your own."
            role="img"
            aria-label="height fits content"
          >
            <MoveVertical size={10} strokeWidth={2} />
          </span>
        ) : null}
        {scheme && !compact ? (
          <span
            className="inline-flex shrink-0 items-center rounded px-1 py-0.5 text-[10px] bg-muted text-muted-foreground"
            title={`Pinned to ${scheme} — this frame ignores the canvas default (${canvasDefault}).`}
            role="img"
            aria-label={`pinned to ${scheme}`}
          >
            {scheme === "dark" ? (
              <Moon size={10} strokeWidth={2} />
            ) : (
              <Sun size={10} strokeWidth={2} />
            )}
          </span>
        ) : null}
        {library && !compact ? (
          <span
            className="inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-0.5 text-[10px] bg-muted text-muted-foreground"
            title={`This screen renders against library "${library}".`}
          >
            <LibraryIcon size={10} strokeWidth={2} />
            {library}
          </span>
        ) : null}
        {stale ? (
          <button
            type="button"
            className="inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-0.5 text-[10px] bg-amber-500/15 text-amber-700 hover:bg-amber-500/25 dark:text-amber-300"
            title={`“${stale.directionTitle}” has a newer image than the one this screen was built from. Recompose it from the new image.`}
            data-stale-screen
            onClick={sketchbook?.onRecompose}
          >
            <RefreshCw size={10} strokeWidth={2} />
            {compact ? null : "Redrawn"}
          </button>
        ) : null}
        {sharedCount > 1 && !compact ? (
          <span
            className="inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-0.5 text-[10px] bg-primary/10 text-primary"
            title={`${sharedCount} frames share this screen — edits sync across all of them.`}
          >
            <Link2 size={10} />
            {sharedCount}
          </span>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="opacity-0 group-hover:opacity-100 data-[state=open]:opacity-100 transition-opacity h-4 w-5 grid place-items-center rounded hover:bg-card text-muted-foreground hover:text-foreground"
              title="Frame actions"
            >
              <MoreHorizontal size={12} />
            </button>
          </DropdownMenuTrigger>
          {/* Radix portals this to document.body — outside the board's
              pan/zoom transform, so the menu always renders at chrome size. */}
          <DropdownMenuContent
            align="end"
            className={ICON_MENU_WIDTH}
            onCloseAutoFocus={(e) => {
              if (!renameFromMenu.current) return;
              renameFromMenu.current = false;
              e.preventDefault();
              // The menu's focus trap took focus back from the input while it
              // was closing, so hand it over once the trap is gone — a frame
              // later if the input hasn't mounted yet, since an input that is
              // never focused can't be left with Enter, Esc or a click away.
              const focusName = (retry: boolean) => {
                const input = nameInput.current;
                if (input) {
                  input.focus();
                  input.select();
                } else if (retry) requestAnimationFrame(() => focusName(false));
              };
              focusName(true);
            }}
          >
            <DropdownMenuItem
              onSelect={() => {
                renameFromMenu.current = true;
                setRenaming(true);
              }}
            >
              <Pencil />
              Rename
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onPreview}>
              <Maximize2 />
              Full-screen preview
            </DropdownMenuItem>
            <FrameSchemeMenu
              frameLabel={label}
              scheme={scheme}
              canvasDefault={canvasDefault}
              onChange={onSchemeChange}
            />
            <DropdownMenuItem
              aria-label={fit ? "Stop fitting height to content" : "Fit height to content"}
              onSelect={() => onFitChange(!fit)}
            >
              <MoveVertical />
              Fit height to content
              {fit ? <Check className="ml-auto" /> : null}
            </DropdownMenuItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Plus />
                New frame of this screen
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {presets.map((p) => (
                  <DropdownMenuItem key={p.name} onSelect={() => onAddSibling({ w: p.w, h: p.h })}>
                    {p.name}
                    <span className="ml-auto pl-3 text-xs text-muted-foreground tabular-nums">
                      {p.w}×{p.h}
                    </span>
                  </DropdownMenuItem>
                ))}
                <DropdownMenuItem onSelect={() => onAddSibling({ w, h })}>
                  <Copy />
                  Duplicate at current size
                  <span className="ml-auto pl-3 text-xs text-muted-foreground tabular-nums">
                    {w}×{h}
                  </span>
                </DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <FolderInput />
                Move to board
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-[60vh] overflow-y-auto">
                {moveTargets.map((b) => (
                  <DropdownMenuItem key={b.id} onSelect={() => onMoveToBoard(b.id)}>
                    <LayoutDashboard />
                    <span className="truncate">{b.name}</span>
                  </DropdownMenuItem>
                ))}
                {moveTargets.length > 0 ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem onSelect={onMoveToNewBoard}>
                  <FolderPlus />
                  New board…
                </DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            {backend.capabilities.export ? (
              <DropdownMenuItem onSelect={onExport}>
                <Download />
                Export…
              </DropdownMenuItem>
            ) : null}
            {sketchbook && backend.capabilities.sketchbook ? (
              <>
                <DropdownMenuSeparator />
                {sketchbook.onRestyle ? (
                  <DropdownMenuItem onSelect={sketchbook.onRestyle}>
                    <Paintbrush />
                    Restyle with the board's theme look
                  </DropdownMenuItem>
                ) : null}
                {sketchbook.onRecompose ? (
                  <DropdownMenuItem onSelect={sketchbook.onRecompose}>
                    <RefreshCw />
                    Recompose from the newest image
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem onSelect={sketchbook.onRedesign}>
                  <SketchbookMark className="size-4" />
                  Redesign in a sketchbook…
                </DropdownMenuItem>
              </>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={onRemove}>
              <Trash2 />
              Remove frame
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

/**
 * The frame's name, editable in place. Enter or blur commits, Esc cancels; an
 * empty or unchanged name commits nothing.
 */
function NameInput({
  ref,
  focusOnMount,
  value,
  onCommit,
  onCancel,
}: {
  ref: React.RefObject<HTMLInputElement | null>;
  /** False when a closing menu will hand focus over instead. */
  focusOnMount: boolean;
  value: string;
  onCommit: (next: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const cancelled = useRef(false);
  useEffect(() => {
    if (!focusOnMount) return;
    ref.current?.focus();
    ref.current?.select();
  }, [focusOnMount, ref]);

  return (
    <input
      ref={ref}
      value={draft}
      aria-label="frame name"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (cancelled.current) return onCancel();
        const next = draft.trim();
        if (next && next !== value) onCommit(next);
        else onCancel();
      }}
      onKeyDown={(e) => {
        // Keep the canvas's own shortcuts (delete, undo, tools) out of the field.
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
        if (e.key === "Escape") {
          e.preventDefault();
          cancelled.current = true;
          e.currentTarget.blur();
        }
      }}
      onPointerDown={(e) => e.stopPropagation()}
      className="min-w-0 w-40 font-medium text-foreground bg-card outline-none ring-1 ring-ring rounded-sm px-1"
    />
  );
}

interface SizeInputProps {
  value: number;
  ariaLabel: string;
  onCommit: (next: number) => void;
}

/**
 * Inline numeric input wired to commit on blur or Enter. Tracks local
 * draft state so typing doesn't fight the prop value mid-edit. Esc
 * cancels back to the current frame size; ↑/↓ uses the browser's
 * step=1 default (Shift+↑/↓ steps by 10 via the size attribute).
 */
function SizeInput({ value, ariaLabel, onCommit }: SizeInputProps) {
  const [draft, setDraft] = useState<string>(String(value));
  // Keep draft in sync when the frame is resized via drag-handle.
  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = () => {
    const next = Number(draft);
    if (!Number.isFinite(next)) {
      setDraft(String(value));
      return;
    }
    if (next === value) return;
    onCommit(next);
  };

  return (
    <input
      type="number"
      value={draft}
      min={MIN_SIZE}
      max={MAX_SIZE}
      step={1}
      aria-label={ariaLabel}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          (e.currentTarget as HTMLInputElement).blur();
        }
        if (e.key === "Escape") {
          setDraft(String(value));
          (e.currentTarget as HTMLInputElement).blur();
        }
      }}
      onPointerDown={(e) => e.stopPropagation()}
      className="w-10 bg-transparent text-right tabular-nums outline-none hover:bg-card focus:bg-card rounded-sm px-0.5 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
    />
  );
}
