import { parseSocketFrame } from "@velloo/protocol";
import { parseAgentFrame } from "@velloo/protocol/agent";
import { setApiConnected } from "./api/connection.ts";
import { fetchSnippet } from "./api.ts";
import { backend } from "./backend.ts";
import { announceCommentArrival } from "./comment-arrivals.ts";
import { announceLanguageChange } from "./language-notice.ts";
import { refreshRenderOrigin } from "./render-origin.ts";
import { announceSketchbookChange } from "./sketchbook-notice.ts";
import { parseActivityEntry } from "./store/activity.ts";
import { useCanvas } from "./store.ts";
import { pushToast } from "./toast.ts";

/**
 * Socket frames are the server's `WatchEvent` union plus the presentation-only
 * `activity` metadata that rides the same channel. Both the union and
 * its runtime validator come from `@velloo/protocol` — this file used to carry
 * a hand-typed copy of the server's declaration with nothing checking the two
 * agreed, and validated a frame by asserting `as ServerEvent` after testing
 * only that `type` was a string.
 */

/**
 * A board that arrives while none is open is opened: the first board in a new
 * design is usually the agent's, and the canvas would otherwise go on saying
 * "No board selected" beside an agent describing what it just drew there.
 */
function openIfNoBoard(boardId: string): void {
  const s = useCanvas.getState();
  if (s.currentBoardId || !s.design?.boards.some((b) => b.id === boardId)) return;
  void s.selectBoard(boardId);
}

/** What the live-update loop needs from a connection, whichever transport carries it. */
interface LiveSocket {
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  close(): void;
  /** Whether it is still connected: it can drop while a handler awaits. */
  isOpen(): boolean;
}

/** `WebSocket.OPEN`, spelled out: tests stand a fake in for the global. */
const OPEN = 1;

/**
 * Server-sent events, shaped like the socket: a host serving the canvas over
 * plain HTTP (Velloo cloud) sends the same frames this way. An error ends the
 * stream and hands reconnection to the loop below, as a closed socket does.
 */
function sseSocket(url: string): LiveSocket {
  const source = new EventSource(url, { withCredentials: true });
  let closed = false;
  const socket: LiveSocket = {
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    isOpen: () => !closed,
    close() {
      if (closed) return;
      closed = true;
      source.close();
      socket.onclose?.();
    },
  };
  source.onopen = () => socket.onopen?.();
  source.onmessage = (ev) => socket.onmessage?.({ data: ev.data });
  source.onerror = () => socket.close();
  return socket;
}

function openLiveSocket(): LiveSocket {
  const events = backend.events;
  if (events.kind === "sse") return sseSocket(events.url);
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
  const socket: LiveSocket = {
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    isOpen: () => ws.readyState === OPEN,
    close: () => ws.close(),
  };
  ws.onopen = () => socket.onopen?.();
  ws.onmessage = (ev) => socket.onmessage?.({ data: ev.data });
  ws.onclose = () => socket.onclose?.();
  ws.onerror = () => socket.onerror?.();
  return socket;
}

export function connectWs(): () => void {
  let socket: LiveSocket | null = null;
  let stopped = false;
  let retryDelay = 250;

  function open() {
    if (stopped) return;
    const ws = openLiveSocket();
    socket = ws;

    ws.onopen = async () => {
      retryDelay = 250;
      // A restarted daemon serves frames from a new port. Ask before saying
      // the canvas is connected again, so frames recompute their src against
      // the new one rather than reloading on the dead one first.
      await refreshRenderOrigin();
      // The daemon may have dropped again while we asked, or the canvas let
      // go of it. Calling a dead socket connected would leave the next one
      // thinking nothing was missed, and skip the resync that refetches it.
      if (stopped || socket !== ws || !ws.isOpen()) return;
      setApiConnected(true);
      const state = useCanvas.getState();
      const wasDisconnected = state.wsEverConnected && !state.wsConnected;
      state.setWsConnected(true);
      // Comments the sync pulled while no canvas was open are still on offer.
      void state.loadCommentArrivals();
      void state.refreshPlaceThreads();
      // So is a publish an agent asked for while none was.
      void state.loadPublishRequest();
      // Recover automatically: a failed boot retries in full; an established
      // session refetches everything that may have changed while away.
      if (state.design === null) {
        if (state.bootError !== null) void state.loadDesign();
      } else if (wasDisconnected) {
        void state.resyncAfterReconnect();
        // Frames sent while away are gone; the daemon's snapshot is whole.
        if (state.agentProviders !== null) void state.loadAgent();
      }
    };

    ws.onmessage = (ev) => {
      backend.onEvent?.(ev.data);
      const payload = parseSocketFrame(ev.data);
      if (!payload) return;
      // Activity events are presentation-only metadata riding the same
      // channel — they never trigger refreshes; WatchEvents do.
      if (payload.type === "activity") {
        const entry = parseActivityEntry(payload);
        if (entry) {
          useCanvas.getState().recordActivity(entry);
          announceLanguageChange(entry);
          announceSketchbookChange(entry);
        }
        return;
      }
      if (payload.type === "comments-arrived") {
        const arrival = {
          boardId: payload.boardId,
          threadIds: payload.threadIds,
          messageIds: payload.messageIds,
        };
        useCanvas.getState().receiveCommentArrival(arrival);
        announceCommentArrival(arrival);
        return;
      }
      if (payload.type === "publish-request-changed") {
        void useCanvas.getState().loadPublishRequest();
        return;
      }
      if (payload.type === "sketchbook-changed") {
        void useCanvas
          .getState()
          .sketchbookChanged(payload.id)
          .catch(() => {});
        // A deleted image detaches the threads on it.
        if (useCanvas.getState().placeThreads.length > 0) {
          void useCanvas.getState().refreshPlaceThreads();
        }
        return;
      }
      // Agent sessions are their own presentation stream: an agent's design
      // edits reach the canvas through the watcher like anyone else's.
      if (payload.type === "agent") {
        const frame = parseAgentFrame(payload);
        if (frame) useCanvas.getState().applyAgentFrame(frame);
        return;
      }
      const {
        currentScreenId,
        currentBoardId,
        refreshScreen,
        refreshBoard,
        refreshDesignSummary,
        refreshHistory,
        refreshTheme,
        refreshAnnotations,
        refreshNotes,
        refreshComments,
        screens,
        boards,
      } = useCanvas.getState();
      void refreshHistory();
      // A board's chip follows its frames and its Look, as well as the sketchbooks.
      if (
        (payload.type === "board-changed" || payload.type === "theme-changed") &&
        useCanvas.getState().sketchbookLinks !== null
      ) {
        void useCanvas
          .getState()
          .loadSketchbookLinks()
          .catch(() => {});
      }
      if (payload.type === "screen-changed") {
        if (payload.screenId in screens) void refreshScreen(payload.screenId);
        else void refreshDesignSummary();
      } else if (payload.type === "board-changed") {
        if (payload.boardId in boards) void refreshBoard(payload.boardId);
        else void refreshDesignSummary().then(() => openIfNoBoard(payload.boardId));
      } else if (payload.type === "theme-changed") {
        void refreshTheme();
        // A Look is its theme's sidecar, so it rides the same event.
        if (useCanvas.getState().looks !== null) {
          void useCanvas
            .getState()
            .refreshLooks()
            .catch(() => {});
        }
        // A Look gone (or an image off it) detaches the threads on it.
        if (useCanvas.getState().placeThreads.length > 0) {
          void useCanvas.getState().refreshPlaceThreads();
        }
        // The rules in words ride the same event: an agent's proposal landing
        // is how the empty-design screen knows to open it.
        void useCanvas
          .getState()
          .refreshLanguage()
          .catch(() => {});
      } else if (payload.type === "snippet-changed") {
        void refreshDesignSummary();
        if (currentScreenId) void refreshScreen(currentScreenId);
        // Re-pull the body into its synthetic screen when this snippet is the
        // one being edited — either in the editor view, or in place on a board.
        const state = useCanvas.getState();
        if (
          state.editingSnippetId === payload.snippetId ||
          state.snippetFocus === payload.snippetId
        ) {
          void (async () => {
            try {
              const s = await fetchSnippet(payload.snippetId);
              useCanvas.getState().setSyntheticScreen(`snippet:${payload.snippetId}`, {
                id: `snippet:${payload.snippetId}`,
                name: s.name,
                tree: s.tree,
                ...(s.library ? { library: s.library } : {}),
              });
            } catch {
              /* the snippet may have been deleted; ignore */
            }
          })();
        }
      } else if (payload.type === "annotations-changed") {
        // Board-scoped annotations: refresh when any frame on the current
        // board hosts the changed screen (not only currentScreenId).
        const board = currentBoardId ? boards[currentBoardId] : null;
        if (board?.frames.some((f) => f.screen === payload.screenId)) void refreshAnnotations();
        else if (!board && payload.screenId === currentScreenId) void refreshAnnotations();
      } else if (payload.type === "notes-changed") {
        if (payload.boardId === currentBoardId) void refreshNotes();
      } else if (payload.type === "comments-changed") {
        if (payload.boardId === undefined) void useCanvas.getState().refreshPlaceThreads();
        else if (payload.boardId === currentBoardId) void refreshComments();
        // Any board's badge can move, not just the open one's.
        void useCanvas.getState().refreshCommentCounts();
      } else if (payload.type === "config-changed") {
        // Extensions / library config changed — the Library tab reads
        // from the design summary.
        void refreshDesignSummary();
        // An agent (or a second tab) can edit config while the settings
        // dialog is open; reload it so the dialog isn't showing stale values.
        if (useCanvas.getState().folderConfig) void useCanvas.getState().loadFolderConfig();
        // Host apps, repo overrides and the folder's libraries live in config.
        void useCanvas.getState().reloadRepoCatalog();
        useCanvas.getState().resetLibraryStatus();
      } else if (payload.type === "folder-reloaded") {
        // Host component source changed under every frame: drop every
        // cache and boot again.
        void useCanvas.getState().reloadAll();
        void useCanvas.getState().reloadRepoCatalog();
        useCanvas.getState().resetLibraryStatus();
      } else if (payload.type === "reload-error") {
        pushToast({
          kind: "error",
          title: "File change not applied",
          message: `${payload.source}: ${payload.message}`,
          ttl: 8000,
        });
      }
    };

    ws.onclose = () => {
      setApiConnected(false);
      useCanvas.getState().setWsConnected(false);
      if (stopped) return;
      setTimeout(open, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 5000);
    };

    ws.onerror = () => {
      ws.close();
    };
  }

  open();
  return () => {
    stopped = true;
    socket?.close();
  };
}
