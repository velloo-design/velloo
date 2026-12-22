import type {
  BuildSketchbookBody,
  CreateSketchbookBody,
  GenerateSketchbookBody,
  ImageModels,
  IntentPrice,
  ReferencePatch,
  SketchbookChatResult,
  SketchbookFailure,
  SketchbookGenerateResult,
  SketchbookLinks,
  SketchbookState,
  SketchbookSummary,
  UpdateSketchbookBody,
} from "@velloo/protocol";
import type { AgentContextCard } from "@velloo/protocol/agent";
import {
  designDirections,
  type SketchbookFile,
  type SketchbookStage,
  sketchbookDrawPlan,
} from "@velloo/schema";
import type { StateCreator } from "zustand";
import { sketchbookCard } from "../agent-context.ts";
import { agent } from "../api/agent.ts";
import { sketchbook } from "../api/sketchbook.ts";
import type { StartKind, StartRequest } from "../components/start-kinds.ts";
import { pushToast, toastError } from "../toast.ts";
import { type AgentLaunch, liveAgentSession } from "./agent.ts";
import type { CanvasState } from "./index.ts";
import { revealPane } from "./modes.ts";

/**
 * How wide the Agent tab opens beside the sketchbook: the conversation is
 * half the work there, and its questions run long.
 */
const AGENT_WIDTH = 480;

/** Where an agent starts: a provider, or a session already started for it (to pick its model). */
/** A request the person takes to the chat their sketchbook began in. */
interface ChatHandoff {
  prompt: string;
  unconfirmed: boolean;
  /** The request waiting in the chat's own view for the person to press Send there. */
  waiting: { id: string; request: string } | null;
}

/** The sketchbook stage: the design's sketchbooks, the open one, the image models. */
export interface SketchbookSlice {
  /** Every sketchbook, the most recently changed first; null until read. */
  sketchbooks: SketchbookSummary[] | null;
  /** The one open on the stage; null is the home (or, with `sketchbookStart`, a start page). */
  sketchbookId: string | null;
  /**
   * While no sketchbook is open: the flow whose start page is shown, where
   * the person says what they want before an agent starts. Null is the home.
   */
  sketchbookStart: StartRequest | null;
  sketchbook: SketchbookState | null;
  /** Null until read, or while the daemon isn't signed in (then `sketchbookModelsProblem` says why). */
  sketchbookModels: ImageModels | null;
  sketchbookModelsProblem: string | null;
  /** The kinds of image the cloud draws for a sketchbook; empty until read. */
  sketchbookKinds: IntentPrice[];
  /** The models are missing because the daemon isn't signed in (rather than unavailable). */
  sketchbookSignedOut: boolean;
  /** The step the person is looking at; follows the sketchbook's stage until they pick one. */
  sketchbookStep: SketchbookStage | null;
  /**
   * Generations this canvas started and is waiting on, as `kind:direction`,
   * by sketchbook: a draw left running on one never shows on another.
   */
  sketchbookBusy: Record<string, string[]>;
  /** The Agent tab's width before the sketchbook widened it, to give back on close. */
  sketchbookPaneWidth: number | null;

  /** Open the stage on one sketchbook, or on the home with `null`/nothing. */
  openSketchbook(id?: string | null): Promise<void>;
  /**
   * Open the start page for a start (a page, something new, a component, a
   * capture, a Look), with what the entry point already knows filled in.
   * Nothing is created until the person picks an agent. From the language
   * stage it leaves the stage first, keeping its edits as Done does.
   */
  startSketchbook(start: StartKind | StartRequest): Promise<void>;
  closeSketchbook(): void;
  loadSketchbooks(): Promise<SketchbookSummary[]>;
  refreshSketchbook(): Promise<void>;
  /** A daemon event: one sketchbook changed, or one was added or deleted. */
  sketchbookChanged(id: string | undefined): Promise<void>;
  loadSketchbookModels(): Promise<void>;
  setSketchbookStep(step: SketchbookStage | null): void;
  /** `id`: one that may no longer be the open one, for a change that lands after a wait. */
  updateSketchbook(body: UpdateSketchbookBody, id?: string): Promise<void>;
  generateSketchbook(body: GenerateSketchbookBody): Promise<SketchbookGenerateResult>;
  /** Draw one failed image again (the server's `failures`), where it failed. */
  retrySketchbookFailure(failure: SketchbookFailure): Promise<SketchbookGenerateResult>;
  dismissSketchbookFailure(failure: string): Promise<void>;
  /** Stop the open sketchbook's draws: the ones the image model already has still land. */
  stopSketchbookDraws(): Promise<void>;
  /**
   * Begin a new sketchbook with the references picked on its start page, and
   * start `start` on it in the Agent tab — or, with no start, carry on in the
   * session already open.
   */
  beginSketchbook(
    body: CreateSketchbookBody,
    text: string,
    start: AgentLaunch | null,
    references?: ReferencePatch[],
  ): Promise<void>;
  /**
   * A message waiting for the person to pick which agent runs it: set when
   * they ask for something only an agent can do and no Agent-tab session is
   * open. The picker dialog reads it.
   */
  sketchbookAsk: string | null;
  sketchbookChatHandoff: ChatHandoff | null;
  /**
   * The cards a waiting ask goes with, when it isn't about the open sketchbook
   * (a Restyle or Recompose from a frame); null sends the sketchbook's card.
   */
  sketchbookAskCards: AgentContextCard[] | null;
  /**
   * Ask the agent for something only it can do (write the brief and the
   * directions, revise one, design screens from the kept directions). Sent straight to the Agent tab's
   * session when one is open; otherwise the person picks an agent first. The
   * message is one line: the sketchbook card sent with it carries the rest.
   */
  askSketchbookAgent(
    text: string,
    cards?: AgentContextCard[] | null,
    /** Taken back if the person dismisses the ask before any agent has it: the step it moved, say. */
    undo?: () => Promise<void>,
  ): Promise<void>;
  /**
   * Ask an agent for work on the boards (Restyle, Recompose): in the session
   * of the sketchbook the card names when it is running, else the one open in
   * the Agent tab, else the person picks one. The card carries the work; the text is the person's one line.
   */
  askAgentAbout(text: string, card: AgentContextCard): Promise<void>;
  /** Ask with `card` on the agent already picked: a new session, or null for the one open. */
  askAgentWith(text: string, card: AgentContextCard, start: AgentLaunch | null): Promise<void>;
  /** What each screen and board came from; null until read. */
  sketchbookLinks: SketchbookLinks | null;
  loadSketchbookLinks(): Promise<void>;
  /** Start an agent in the Agent tab on `text`, and show the tab. */
  runSketchbookAgent(start: AgentLaunch | null, text: string): Promise<boolean>;
  finishSketchbookAsk(): Promise<void>;
  cancelSketchbookAsk(): void;
  /**
   * Hand the kept directions to the agent to design screens from, then show
   * the board they land on, beside the conversation.
   */
  buildSketchbook(body: BuildSketchbookBody, text: string): Promise<void>;
  /**
   * Show a board the open sketchbook's screens are on (by default its first
   * kept direction's), keeping its conversation.
   */
  showSketchbookBuild(boardId?: string): Promise<void>;
  /** Delete the open sketchbook and its images, back to the list. */
  deleteSketchbook(): Promise<void>;
  /**
   * Opening a sketchbook's session brings back where it stands: the sketchbook
   * itself, or once it is built, the board it was built on.
   */
  followSketchbookSession(sessionId: string): Promise<void>;
}

const NO_MARKS: readonly string[] = [];

/** The open sketchbook's busy marks (`kind:direction`). */
export function openBusy(
  s: Pick<SketchbookSlice, "sketchbookBusy" | "sketchbookId">,
): readonly string[] {
  return (s.sketchbookId ? s.sketchbookBusy[s.sketchbookId] : undefined) ?? NO_MARKS;
}

/** The server's word for a sketchbook that isn't there (deleted, or a stale link). */
const GONE_TOAST = {
  kind: "info" as const,
  id: "sketchbook-gone",
  message: "That sketchbook isn't there any more: it was deleted.",
};

let visit = 0;
/** The sketchbook this canvas is deleting: its own delete is not news to announce. */
let deleting: string | null = null;
/** A build waiting on the person to pick an agent: its board is shown once one starts. */
let buildBoardAfterPick: string | null = null;
/** What a waiting ask changed before it was sent, put back if the person dismisses it. */
let undoIfDismissed: (() => Promise<void>) | null = null;
/** An agent that is mid-turn, or about to be: its conversation stays on screen. */
const WORKING = new Set(["starting", "running", "awaiting-approval"]);

/**
 * The board of a direction built since `before`, in the order the directions
 * are designed; undefined when the build made none (a rebuild reuses them).
 */
function newBuildBoard(before: SketchbookFile, after: SketchbookFile): string | undefined {
  const made = designDirections(after)
    .map((d) => after.buildBoards[d.id])
    .filter((b): b is string => b !== undefined);
  const had = new Set(Object.values(before.buildBoards));
  return made.find((b) => !had.has(b));
}

/** How often the canvas asks whether a request waiting in the chat was sent. */
const PRESS_POLL_MS = 1000;

/** A Build this canvas started, which shows its own board. */
let buildingHere = false;
/**
 * Refreshes started, and the newest applied. Two run at once when the canvas
 * changes the sketchbook and the daemon's broadcast follows; an older answer
 * landing last would put back boards already built, and the next one would
 * take them for new.
 */
let refreshes = 0;
let applied = 0;

export const createSketchbookSlice: StateCreator<CanvasState, [], [], SketchbookSlice> = (
  set,
  get,
) => {
  /** The step the person is on, as the card sent with every message names it. */
  const step = (): SketchbookStage =>
    get().sketchbookStep ?? get().sketchbook?.sketchbook.stage ?? "brief";

  const openId = (): string => {
    const id = get().sketchbookId;
    if (!id) throw new Error("No sketchbook is open.");
    return id;
  };

  /** Show the Agent tab, wider beside the sketchbook. */
  function showAgent() {
    const widen = get().view === "sketchbook";
    set((s) => ({
      rightTab: "agent",
      ...revealPane(s, "right"),
      ...(widen && s.rightPaneWidth < AGENT_WIDTH
        ? { rightPaneWidth: AGENT_WIDTH, sketchbookPaneWidth: s.rightPaneWidth }
        : {}),
    }));
  }

  /** Remember which session runs the sketchbook, so each can bring the other back. */
  async function link(sessionId: string) {
    const id = get().sketchbookId;
    if (!id || get().sketchbook?.sketchbook.agentSession === sessionId) return;
    await sketchbook.update(id, { agentSession: sessionId });
    await get().refreshSketchbook();
  }

  /**
   * The board the agent builds on, beside the conversation, so the screens are
   * seen landing. The sketchbook stays a click away in the Agent tab.
   */
  async function showBuild(boardId: string) {
    visit++;
    set({ view: "boards" });
    await get().selectBoard(boardId);
  }

  /**
   * Show the board an agent's build made, once it has loaded: a board that
   * didn't load would leave the person on another one, told it is this.
   */
  async function followBuild(boardId: string, session: string | null) {
    const mine = visit;
    const board = get().boards[boardId] ?? (await get().loadBoard(boardId));
    if (!board || mine !== visit || get().view !== "sketchbook") return;
    await showBuild(boardId);
    const inAgentTab = session !== null && get().agentSessions.some((a) => a.id === session);
    pushToast({
      id: "sketchbook-built",
      title: "Your agent is designing the screens",
      message: inAgentTab
        ? "They land on this board. The sketchbook is still in the Agent tab."
        : "They land on this board. Sketchbook, at the top, opens it again.",
    });
  }

  async function send(sessionId: string, text: string) {
    const cards = get().sketchbookAskCards;
    set({ sketchbookAskCards: null });
    if (!cards) await link(sessionId);
    await agent.prompt(sessionId, {
      text,
      context: cards ?? [sketchbookCard(step(), get().sketchbookId ?? undefined)],
    });
  }

  /** Close the ask once the person sends it from the chat; if the chat's view goes, leave them the copy. */
  async function followPress(waiting: NonNullable<ChatHandoff["waiting"]>) {
    const current = () => get().sketchbookChatHandoff?.waiting === waiting;
    while (current()) {
      await new Promise((resolve) => setTimeout(resolve, PRESS_POLL_MS));
      if (!current()) return;
      const answer = await sketchbook
        .chatRequest(waiting.id, waiting.request)
        .catch(() => ({ status: "press" as const }));
      if (!current() || answer.status === "press") continue;
      if (answer.status === "sent") {
        pushToast({ kind: "success", message: "Request passed to the Sketchbook chat." });
        await get().finishSketchbookAsk();
      } else {
        set((s) => ({
          sketchbookChatHandoff: s.sketchbookChatHandoff && {
            ...s.sketchbookChatHandoff,
            waiting: null,
          },
        }));
      }
    }
  }

  /** The ask is settled another way: the chat must not offer to send it too. */
  function withdrawWaiting() {
    const waiting = get().sketchbookChatHandoff?.waiting;
    if (waiting) void sketchbook.chatRequest(waiting.id, waiting.request, true).catch(() => {});
  }

  /**
   * Run a draw with its tiles marked busy until the server reports it
   * (`refreshSketchbook` then hands them to its `pending`).
   */
  async function track(
    id: string,
    marks: string[],
    run: () => Promise<SketchbookGenerateResult>,
  ): Promise<SketchbookGenerateResult> {
    set((s) => ({
      sketchbookBusy: { ...s.sketchbookBusy, [id]: [...(s.sketchbookBusy[id] ?? []), ...marks] },
    }));
    try {
      const result = await run();
      // The balance went down; the models' lock state can change with it.
      void get().loadSketchbookModels();
      return result;
    } finally {
      set((s) => {
        const busy = [...(s.sketchbookBusy[id] ?? [])];
        for (const m of marks) {
          const at = busy.indexOf(m);
          if (at >= 0) busy.splice(at, 1);
        }
        const { [id]: _done, ...rest } = s.sketchbookBusy;
        return { sketchbookBusy: busy.length > 0 ? { ...rest, [id]: busy } : rest };
      });
      await get().refreshSketchbook();
    }
  }

  return {
    sketchbooks: null,
    sketchbookId: null,
    sketchbookStart: null,
    sketchbook: null,
    sketchbookModels: null,
    sketchbookModelsProblem: null,
    sketchbookKinds: [],
    sketchbookSignedOut: false,
    sketchbookStep: null,
    sketchbookBusy: {},
    sketchbookPaneWidth: null,
    sketchbookAsk: null,
    sketchbookChatHandoff: null,
    sketchbookAskCards: null,
    sketchbookLinks: null,

    async openSketchbook(id = null) {
      // Leaving the language stage keeps its edits, as Done does.
      if (get().view === "language") await get().finishLanguage();
      const mine = ++visit;
      set({
        view: "sketchbook",
        sketchbookId: id,
        sketchbookStart: null,
        sketchbookStep: null,
        ...(id ? {} : { sketchbook: null }),
      });
      const [state] = await Promise.all([
        id ? sketchbook.fetch(id) : null,
        get().loadSketchbookModels(),
        get().loadSketchbooks(),
      ]);
      if (mine !== visit) return;
      if (id && !state) {
        // A stale link or Back to a deleted one: the home, not a spinner forever.
        set({ sketchbookId: null, sketchbook: null });
        pushToast(GONE_TOAST);
        return;
      }
      set({ sketchbook: state });
      // Its conversation comes back with it.
      const linked = state?.sketchbook.agentSession;
      if (!linked) return;
      if (get().agentProviders === null) await get().loadAgent();
      if (mine !== visit || !get().agentSessions.some((s) => s.id === linked)) return;
      if (get().agentActiveSessionId !== linked) await get().selectAgentSession(linked);
      showAgent();
    },

    async startSketchbook(start) {
      if (get().view === "language") await get().finishLanguage();
      visit++;
      set({
        view: "sketchbook",
        sketchbookId: null,
        sketchbook: null,
        sketchbookStart: typeof start === "string" ? { kind: start } : start,
        sketchbookStep: null,
      });
      await Promise.all([get().loadSketchbookModels(), get().loadSketchbooks()]);
    },

    closeSketchbook() {
      visit++;
      const linked = get().sketchbook?.sketchbook.agentSession;
      const working = WORKING.has(get().agentSessions.find((a) => a.id === linked)?.state ?? "");
      set((s) => ({
        view: "boards",
        // The Agent tab goes back to its list, as it was before the sketchbook,
        // unless the agent is still at work: closing the sketchbook doesn't stop it.
        ...(linked && !working && s.agentActiveSessionId === linked
          ? { agentActiveSessionId: null }
          : {}),
        ...(s.sketchbookPaneWidth !== null
          ? { rightPaneWidth: s.sketchbookPaneWidth, sketchbookPaneWidth: null }
          : {}),
      }));
    },

    async loadSketchbooks() {
      const { sketchbooks } = await sketchbook.list();
      set({ sketchbooks });
      return sketchbooks;
    },

    async refreshSketchbook() {
      const id = get().sketchbookId;
      if (!id) return;
      const mine = ++refreshes;
      const state = await sketchbook.fetch(id);
      if (get().sketchbookId !== id || mine < applied) return;
      applied = mine;
      if (!state) {
        // Deleted while open (by an agent, another tab): back to the home.
        set({ sketchbookId: null, sketchbook: null, sketchbookStep: null });
        if (id !== deleting) pushToast(GONE_TOAST);
        void get()
          .loadSketchbooks()
          .catch(() => {});
        return;
      }
      // A draw the server reports is the server's to end, direction by
      // direction; this canvas's own marker only bridges until it does, or
      // the first direction done would keep its tile spinning for the rest.
      const acknowledged = new Set(state.pending.map((p) => `${p.kind}:${p.direction}`));
      const before = get().sketchbook;
      set((s) => ({
        sketchbook: state,
        sketchbookBusy: {
          ...s.sketchbookBusy,
          [id]: (s.sketchbookBusy[id] ?? []).filter((b) => !acknowledged.has(b)),
        },
      }));
      // The agent built: its screens land on a board, not here. Following it there
      // keeps the conversation, and the sketchbook stays a click away in the Agent tab.
      const built =
        before?.id === id && !buildingHere && get().view === "sketchbook"
          ? newBuildBoard(before.sketchbook, state.sketchbook)
          : undefined;
      if (built) await followBuild(built, state.sketchbook.agentSession);
    },

    async sketchbookChanged(id) {
      if (get().sketchbookLinks !== null)
        void get()
          .loadSketchbookLinks()
          .catch(() => {});
      if (get().sketchbooks !== null) await get().loadSketchbooks();
      if (id && id === get().sketchbookId) await get().refreshSketchbook();
    },

    async loadSketchbookModels() {
      try {
        const r = await sketchbook.models();
        set({
          sketchbookModels: r.models,
          sketchbookModelsProblem: r.models ? null : (r.problem ?? null),
          sketchbookSignedOut: r.signedOut === true,
          ...(r.kinds ? { sketchbookKinds: r.kinds } : {}),
        });
      } catch (error) {
        set({
          sketchbookModels: null,
          sketchbookModelsProblem: (error as Error).message,
          sketchbookSignedOut: false,
        });
      }
    },

    setSketchbookStep(next) {
      set({ sketchbookStep: next });
    },

    async updateSketchbook(body, id = openId()) {
      await sketchbook.update(id, body);
      await get().refreshSketchbook();
    },

    async generateSketchbook(body) {
      const id = openId();
      const current = get().sketchbook?.sketchbook;
      const plan = current && sketchbookDrawPlan(current, body);
      // Not loaded yet: the named directions are all this canvas can know.
      const ids = plan ? plan.directions.map((d) => d.id) : (body.directions ?? []);
      const count = plan ? plan.count : (body.count ?? 1);
      const marks = ids.flatMap((d) => Array.from({ length: count }, () => `${body.kind}:${d}`));
      return track(id, marks, () => sketchbook.generate(id, body));
    },

    async retrySketchbookFailure(failure) {
      const id = openId();
      return track(id, [`${failure.kind}:${failure.direction}`], () =>
        sketchbook.retry(id, failure.id),
      );
    },

    async dismissSketchbookFailure(failure) {
      await sketchbook.dismissFailure(openId(), failure);
      await get().refreshSketchbook();
    },

    async stopSketchbookDraws() {
      await sketchbook.stop(openId());
      await get().refreshSketchbook();
    },

    async beginSketchbook(body, text, start, references = []) {
      const state = await sketchbook.create(body);
      set({
        sketchbookId: state.id,
        sketchbook: state,
        sketchbookStart: null,
        sketchbookStep: null,
      });
      if (references.length > 0) {
        // The sketchbook starts either way: the agent can be given a page that failed again.
        await sketchbook
          .update(state.id, { references })
          .catch((err) => toastError(err, "Could not add the references"));
        await get().refreshSketchbook();
      }
      void get().loadSketchbooks();
      if (start) await get().runSketchbookAgent(start, text);
      else await get().askSketchbookAgent(text);
    },

    async askSketchbookAgent(text, cards = null, undo) {
      undoIfDismissed = null;
      const state = get();
      const book = cards ? null : state.sketchbook;
      const inChat = book?.sketchbook.startedInChat ? book : null;
      const session = liveAgentSession(
        inChat ? { ...state, agentActiveSessionId: inChat.sketchbook.agentSession } : state,
      );
      if (inChat && !session) {
        const mine = visit;
        const prompt = `${text}\n\nVelloo sketchbook ${inChat.id}. Read it with get_sketchbook first.`;
        const { status, request }: SketchbookChatResult = await sketchbook
          .continueInChat(inChat.id, prompt)
          .catch(() => ({ status: "unconfirmed" as const }));
        if (mine !== visit) {
          // The person moved on: no dialog over another page, but an unsent request is said.
          if (status !== "sent") {
            pushToast({
              kind: "info",
              message:
                status === "press"
                  ? "Your sketchbook request is waiting in the chat. Press Send to chat there."
                  : "Your sketchbook request didn't reach the chat.",
            });
          }
          if (status === "unavailable" || status === "busy") await undo?.();
          return;
        }
        if (status === "sent") {
          pushToast({ kind: "success", message: "Request sent to the Sketchbook chat." });
          return;
        }
        undoIfDismissed = undo ?? null;
        const waiting = status === "press" && request ? { id: inChat.id, request } : null;
        set({
          sketchbookAsk: text,
          sketchbookAskCards: null,
          sketchbookChatHandoff: { prompt, unconfirmed: status === "unconfirmed", waiting },
        });
        if (waiting) void followPress(waiting);
        return;
      }

      set({ sketchbookAskCards: cards, sketchbookChatHandoff: null });
      if (!session) {
        if (get().agentProviders === null) await get().loadAgent();
        undoIfDismissed = undo ?? null;
        set({ sketchbookAsk: text });
        return;
      }
      set({ sketchbookAsk: null });
      if (state.agentActiveSessionId !== session) {
        await get().selectAgentSession(session, { follow: false });
      }
      showAgent();
      await send(session, text);
    },

    async askAgentAbout(text, card) {
      if (get().agentProviders === null) await get().loadAgent();
      const from = card.ref.sketchbook;
      const books = from ? (get().sketchbooks ?? (await get().loadSketchbooks())) : [];
      const session = books.find((b) => b.id === from)?.agentSession;
      const live =
        session && liveAgentSession({ ...get(), agentActiveSessionId: session }) === session;
      // The work is about the board on screen: stay on it rather than follow the
      // session back to its sketchbook.
      if (live && get().agentActiveSessionId !== session) {
        await get().selectAgentSession(session, { follow: false });
      }
      await get().askSketchbookAgent(text, [card]);
    },

    async askAgentWith(text, card, start) {
      if (!start) return get().askAgentAbout(text, card);
      set({ sketchbookAskCards: [card] });
      let sent = false;
      try {
        sent = await get().runSketchbookAgent(start, text);
      } finally {
        // A start that failed sent nothing: its card must not ride on a later message.
        if (!sent) set({ sketchbookAskCards: null });
      }
    },

    async loadSketchbookLinks() {
      set({ sketchbookLinks: await sketchbook.links() });
    },

    async runSketchbookAgent(start, text) {
      showAgent();
      const before = get().agentActiveSessionId;
      if (start) await get().launchAgent(start);
      const session = liveAgentSession(get());
      // A start that failed leaves whatever session was open before: never send it this.
      const chosen = start ? (start.session ?? (session !== before ? session : null)) : before;
      if (!session || session !== chosen) return false;
      const cards = get().sketchbookAskCards;
      try {
        await send(session, text);
      } catch (error) {
        // The picker is still open on it: another pick sends the same cards.
        if (get().sketchbookAsk === text) set({ sketchbookAskCards: cards });
        throw error;
      }
      await get().finishSketchbookAsk();
      return true;
    },

    async finishSketchbookAsk() {
      undoIfDismissed = null;
      withdrawWaiting();
      set({ sketchbookAsk: null, sketchbookChatHandoff: null, sketchbookAskCards: null });
      const board = buildBoardAfterPick;
      buildBoardAfterPick = null;
      if (board) await showBuild(board);
    },

    cancelSketchbookAsk() {
      buildBoardAfterPick = null;
      const undo = undoIfDismissed;
      undoIfDismissed = null;
      withdrawWaiting();
      if (undo) void undo().catch((err) => toastError(err, "Could not take that back"));
      set({ sketchbookAsk: null, sketchbookChatHandoff: null, sketchbookAskCards: null });
    },

    async buildSketchbook(body, text) {
      const id = openId();
      buildingHere = true;
      let boardId: string;
      try {
        ({ boardId } = await sketchbook.build(id, body));
        await get().refreshSketchbook();
      } finally {
        buildingHere = false;
      }
      set({ sketchbookStep: "screens" });
      const mine = visit;
      await get().askSketchbookAgent(text);
      // They left while the chat was being reached: the board isn't what they're looking at.
      if (mine !== visit) return;
      if (get().sketchbookAsk === null) await showBuild(boardId);
      else buildBoardAfterPick = boardId;
    },

    async showSketchbookBuild(boardId) {
      const file = get().sketchbook?.sketchbook;
      const board =
        boardId ??
        (file
          ? (file.buildBoards[designDirections(file)[0]?.id ?? ""] ??
            Object.values(file.buildBoards)[0])
          : undefined);
      if (board) await showBuild(board);
    },

    async deleteSketchbook() {
      const id = openId();
      // The daemon's change event can beat its answer here, and the refresh it
      // starts finds the sketchbook gone.
      deleting = id;
      try {
        await sketchbook.remove(id);
      } finally {
        deleting = null;
      }
      set({ sketchbookStep: null });
      await get().openSketchbook(null);
    },

    async followSketchbookSession(sessionId) {
      if (get().view === "sketchbook") return;
      const all =
        get().sketchbooks ??
        (await get()
          .loadSketchbooks()
          .catch(() => []));
      const linked = all.find((a) => a.agentSession === sessionId);
      if (!linked) return;
      // Once the screens are started, the conversation is about them: it goes with their board.
      const built = Object.values(linked.buildBoards).filter((b) => get().boards[b]);
      if (linked.stage === "screens" && built.length > 0) {
        const current = get().currentBoardId;
        if (!current || !built.includes(current)) await get().selectBoard(built[0] as string);
        return;
      }
      await get().openSketchbook(linked.id);
    },
  };
};
