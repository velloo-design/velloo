import type { ComponentProvider } from "@velloo/provider";
import type { Screen } from "@velloo/schema";
import type { ActivityEvent } from "../activity.ts";
import type { DesignFolder } from "../design-folder.ts";
import type { FrameFitter } from "../frame-fit.ts";
import type { FramePictures } from "../frame-pictures.ts";
import type { CanvasBundler } from "../live/canvas-bundler.ts";
import { createLockMap } from "../locks.ts";
import type { RepoComponents } from "../repo/catalog.ts";
import type { WatchEvent } from "../watcher.ts";
import { isSnippetTreeId, snippetIdFromTreeId } from "./lookup.ts";

/**
 * Per-design-folder server state. Multi-library: every
 * library registered in `folder.config.libraries` resolves to a
 * provider in `providers` keyed by the same id; `defaultProvider`
 * is `providers[folder.config.defaultLibrary]` for fast access.
 */
export interface MutationContext {
  folder: DesignFolder;
  /**
   * One provider per registered library, keyed by `libraryId`. A
   * screen with `library: "marketing"` resolves through
   * `providers["marketing"]`.
   */
  providers: Record<string, ComponentProvider>;
  /** Provider used when a screen / snippet doesn't declare a `library`. */
  defaultProvider: ComponentProvider;
  /** Repo-backed component bundle + fidelity diagnostics for MCP/setup flows. */
  canvasBundler?: CanvasBundler;
  /**
   * The app's components, by `repoKey`, known not to render here. A host with
   * no bundler to find out (Velloo cloud) gives what setup's build recorded.
   */
  cantRender?: ReadonlySet<string>;
  /** Draws a screen as a publish will, to learn what can't be drawn. Absent where nothing can. */
  screenCheck?: ScreenCheck;
  /**
   * Components the host app renders, laid over the providers (see
   * `repo/catalog.ts`). The daemon builds this from the repository; a host
   * without one (Velloo cloud) backs it with the catalog setup uploaded.
   */
  repo?: RepoComponentsView;
  /**
   * Keeps the frames that follow their screen (`fit: "content"`) at its height.
   * One per folder, so an edit is measured once whoever made it — an agent, or
   * a person in the canvas. Absent where nothing can measure a render.
   */
  frames?: FrameFitter;
  /** Small pictures of screens for a zoomed-out board. Absent where nothing can take one. */
  pictures?: FramePictures;
  /** WatchEvents drive refresh; activity events are presentation metadata. */
  broadcast: (e: WatchEvent | ActivityEvent) => void;
}

interface ScreenCheck {
  /** Whether the browser a publish draws app components with is installed. */
  browserInstalled(): Promise<boolean>;
  /** What the user runs to install it. */
  installCommand: string;
  /** The components (`repoKey`) that failed on this screen; null when it couldn't be drawn. */
  run(screen: Screen): Promise<string[] | null>;
}

/**
 * What mutations and the frame render ask of the app's own components. The
 * daemon's `RepoComponents` provides it from source; another host implements
 * these four from uploaded data.
 */
export type RepoComponentsView = Pick<
  RepoComponents,
  "catalog" | "resolveName" | "host" | "preview"
>;

/**
 * The daemon's context: the same, with the repository's full component index
 * behind `repo` for the MCP tools and routes that inspect the app's source.
 */
export interface DaemonContext extends MutationContext {
  repo?: RepoComponents;
}

/**
 * Broadcast the right event for a screenId that may be either a real
 * screen or a snippet-body virtualization. Tree mutations call this
 * instead of `ctx.broadcast({ type: "screen-changed", ... })` so the
 * canvas's WS handler refreshes the correct surface.
 */
export function broadcastTreeChange(ctx: MutationContext, screenId: string): void {
  if (isSnippetTreeId(screenId)) {
    ctx.broadcast({ type: "snippet-changed", snippetId: snippetIdFromTreeId(screenId) });
  } else {
    ctx.broadcast({ type: "screen-changed", screenId });
  }
}

const locks = createLockMap();

/** Only `root` is read — a stable folder identity that survives folder reloads. */
export type LockFolder = Pick<DesignFolder, "root">;

// Keys carry the folder root + a resource kind so two design folders served
// by one daemon never contend, and a screen/board sharing an id never collide.
// NUL separators can't appear in a path or resource id.
const lockKey = (folder: LockFolder, kind: "screen" | "snippet" | "board" | "config", id: string) =>
  `${folder.root}\u0000${kind}\u0000${id}`;

export function withScreenLock<T>(
  folder: LockFolder,
  screenId: string,
  fn: () => Promise<T>,
): Promise<T> {
  // Virtualized snippet bodies (`snippet:<id>`) need to share the same
  // lock as direct snippet writes, otherwise an `update_snippet` and a
  // `update_props` against the body could interleave.
  if (isSnippetTreeId(screenId)) {
    return locks.run(lockKey(folder, "snippet", snippetIdFromTreeId(screenId)), fn);
  }
  return locks.run(lockKey(folder, "screen", screenId), fn);
}

export function withSnippetLock<T>(
  folder: LockFolder,
  snippetId: string,
  fn: () => Promise<T>,
): Promise<T> {
  return locks.run(lockKey(folder, "snippet", snippetId), fn);
}

/** Serializes writes for a specific board (frame moves, group ops). */
/**
 * Serializes writes to the folder's `config.json`. Config mutations are
 * read-modify-write on one shared object, so two of them landing at once
 * would let the later write drop the earlier one's field.
 */
export function withConfigLock<T>(folder: LockFolder, fn: () => Promise<T>): Promise<T> {
  return locks.run(lockKey(folder, "config", "config"), fn);
}

export function withBoardLock<T>(
  folder: LockFolder,
  boardId: string,
  fn: () => Promise<T>,
): Promise<T> {
  return locks.run(lockKey(folder, "board", boardId), fn);
}

/**
 * Hold several board locks at once, for a mutation that writes two boards as
 * one act (moving a frame between them). Acquisition is sorted by id so two
 * moves crossing the same pair in opposite directions can't deadlock each
 * other.
 */
export function withBoardLocks<T>(
  folder: LockFolder,
  boardIds: string[],
  fn: () => Promise<T>,
): Promise<T> {
  const [head, ...rest] = [...new Set(boardIds)].sort();
  if (head === undefined) return fn();
  return withBoardLock(folder, head, () => withBoardLocks(folder, rest, fn));
}
