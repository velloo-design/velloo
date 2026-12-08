import type { LookSummary, SketchbookPageOption } from "@velloo/protocol";
import type { AgentContextCard } from "@velloo/protocol/agent";
import type { SketchbookPage } from "@velloo/schema";
import { fetchBoard, mutate } from "../../api.ts";
import type { AgentLaunch } from "../../store/agent.ts";
import { useCanvas } from "../../store.ts";
import type { StartKind } from "../start-kinds.ts";
import { themeLabel } from "../theme-label.ts";

/**
 * The three ways a screen comes onto a board: a frame of a screen the design
 * already has, a new one an agent designs, or a sketchbook first.
 */
export type ScreenStart = "existing" | "new" | "sketchbook";

/**
 * Put the board on `look` and ask an agent to design a screen on it in that
 * Look. The card carries the how (read the Look, open its images, compose on
 * the board); the line is what the person asked for. `sketchbook`, the one the
 * Look was kept from, sends it to that sketchbook's conversation while it runs.
 */
export async function designInLook(
  boardId: string,
  look: string,
  what: string,
  sketchbook?: string,
): Promise<void> {
  await mutate.updateBoard({ boardId, patch: { theme: look === "default" ? null : look } });
  const s = useCanvas.getState();
  s.focusLook(null);
  const named = themeLabel(look);
  await s.askAgentAbout(
    what.trim()
      ? `Design this screen in the “${named}” look: ${what.trim()}`
      : `Design a new screen in the “${named}” look.`,
    {
      kind: "look",
      ref: { boardId, theme: look, ...(sketchbook ? { sketchbook } : {}) },
      label: `Design in ${named}`,
    },
  );
}

/** What a new screen is: something described, or a page of the app recreated; designed in a Look. */
export interface NewScreen {
  what: string;
  page: SketchbookPage | null;
  look: string;
}

/** The message and card that ask an agent for a new screen on `boardId`. */
export function newScreenAsk(
  boardId: string,
  screen: NewScreen,
): { text: string; card: AgentContextCard } {
  const named = themeLabel(screen.look);
  const { page } = screen;
  if (page) {
    return {
      text: `Port ${page.label} from the app onto this board, in the “${named}” look.`,
      card: {
        kind: "port",
        ref: {
          boardId,
          ...(page.route ? { route: page.route } : {}),
          ...(page.file ? { file: page.file } : {}),
          ...(page.captureId ? { captureId: page.captureId } : {}),
        },
        label: `Port · ${page.label}`,
      },
    };
  }
  return {
    text: `Design this screen in the “${named}” look: ${screen.what.trim()}`,
    card: { kind: "look", ref: { boardId, theme: screen.look }, label: `Design in ${named}` },
  };
}

/** A board's Look, from the board itself: one not opened yet isn't in the store. */
export async function boardLook(boardId: string): Promise<string> {
  const board = useCanvas.getState().boards[boardId] ?? (await fetchBoard(boardId));
  return board.theme ?? "default";
}

/**
 * Put the board on the screen's Look, then start the agent picked (null: the
 * session already open) on the ask, with the board on screen beside the
 * conversation.
 */
export async function designNewScreen(
  boardId: string,
  screen: NewScreen,
  start: AgentLaunch | null,
): Promise<void> {
  const s = useCanvas.getState();
  if ((await boardLook(boardId)) !== screen.look) {
    await mutate.updateBoard({
      boardId,
      patch: { theme: screen.look === "default" ? null : screen.look },
    });
    s.focusLook(null);
  }
  if (s.currentBoardId !== boardId) await s.selectBoard(boardId);
  const { text, card } = newScreenAsk(boardId, screen);
  await s.askAgentWith(text, card, start);
}

/** The page a board shows, for a sketchbook redesigning it: the screen its first frame shows. */
export async function boardPage(boardId: string): Promise<SketchbookPage | null> {
  const s = useCanvas.getState();
  const board = s.boards[boardId] ?? (await fetchBoard(boardId));
  const screenId = board.frames[0]?.screen;
  const screen = screenId ? s.design?.screens.find((x) => x.id === screenId) : undefined;
  if (!screen) return null;
  const route = s.screens[screen.id]?.route;
  return { label: screen.name, screenId: screen.id, ...(route ? { route } : {}) };
}

/**
 * A sketchbook start from a board: a page or component start opens on the
 * board's page (from `boardPage`), and every start follows the board's look
 * unless the person says otherwise.
 */
export async function sketchbookFromBoard(
  kind: StartKind,
  page: SketchbookPage | null,
  board: string,
): Promise<void> {
  const known = kind === "page" || kind === "component" ? page : null;
  await useCanvas.getState().startSketchbook({ kind, board, ...(known ? { page: known } : {}) });
}

/** The Looks to start from: those with imagery first, since a picture is what they offer over tokens. */
export function looksToStartFrom(looks: LookSummary[] | null): LookSummary[] {
  const all = looks ?? [];
  return [
    ...all.filter((l) => (l.look?.images.length ?? 0) > 0),
    ...all.filter((l) => (l.look?.images.length ?? 0) === 0),
  ];
}

/** Porting offers the app's pages: its routes and the pages captured from it, not the canvas's screens. */
export const PORTABLE: SketchbookPageOption["kind"][] = ["route", "capture"];
