import { afterEach, beforeEach, expect, test } from "bun:test";
import type { AgentSessionSummary } from "@velloo/protocol/agent";
import { type SketchbookFile, SketchbookFileSchema } from "@velloo/schema";
import { useCanvas } from "../store.ts";

/**
 * When the agent builds (`build_sketchbook`, as "Decide for me" has it do),
 * the screens land on a board: the canvas follows it there, as it does for its
 * own Build, and the conversation stays open beside it.
 */

const realFetch = globalThis.fetch;

const base = SketchbookFileSchema.parse({
  version: 1,
  stage: "directions",
  brief: { origin: "new", product: "Trailhead", page: "the landing page" },
  directions: [
    { id: "a", title: "A", description: "a", picked: true, images: [] },
    { id: "b", title: "B", description: "b", picked: true, images: [] },
  ],
  agentSession: "s1",
});
const built = (boards: Record<string, string>): SketchbookFile => ({
  ...base,
  stage: "screens",
  buildBoards: boards,
});

let file: SketchbookFile;

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const session = (state: AgentSessionSummary["state"]) =>
  ({ id: "s1", provider: "claude", state }) as AgentSessionSummary;

beforeEach(async () => {
  file = base;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/sketchbook/state")) {
      return json({ id: "sb1", sketchbook: file, pending: [], promptChars: {} });
    }
    if (url.includes("/api/sketchbook/build")) {
      file = built({ a: "board-a" });
      return json({ boardId: "board-a" });
    }
    return json({});
  }) as typeof fetch;
  const board = (id: string) => ({ id, name: id, frames: [] });
  useCanvas.setState({
    view: "sketchbook",
    sketchbookId: "sb1",
    sketchbook: null,
    sketchbookBusy: {},
    currentBoardId: null,
    boards: { "board-a": board("board-a"), "board-b": board("board-b") } as never,
    agentSessions: [session("running")],
    agentActiveSessionId: "s1",
  });
  await useCanvas.getState().refreshSketchbook();
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("the agent's build takes the canvas to the board its screens land on, the conversation kept", async () => {
  file = built({ a: "board-a" });
  await useCanvas.getState().refreshSketchbook();
  const s = useCanvas.getState();
  expect(s.view).toBe("boards");
  expect(s.currentBoardId).toBe("board-a");
  expect(s.agentActiveSessionId).toBe("s1");
});

test("a build that makes no new board leaves the sketchbook where it is", async () => {
  file = built({ a: "board-a" });
  await useCanvas.getState().refreshSketchbook();
  useCanvas.setState({ view: "sketchbook", currentBoardId: null });
  // Built again: the same board, nothing new to follow.
  file = { ...built({ a: "board-a" }), screenCount: 2 };
  await useCanvas.getState().refreshSketchbook();
  expect(useCanvas.getState().view).toBe("sketchbook");
  // A direction built later gets its board shown.
  file = built({ a: "board-a", b: "board-b" });
  await useCanvas.getState().refreshSketchbook();
  expect(useCanvas.getState().currentBoardId).toBe("board-b");
});

test("the canvas's own Build still shows its board, once", async () => {
  useCanvas.setState({ agentSessions: [session("idle")] });
  await useCanvas.getState().buildSketchbook({ directions: ["a"] }, "Design a screen from A.");
  const s = useCanvas.getState();
  expect(s.view).toBe("boards");
  expect(s.currentBoardId).toBe("board-a");
});

test("nobody watching the sketchbook is moved", async () => {
  useCanvas.setState({ view: "boards", currentBoardId: "board-b" });
  file = built({ a: "board-a" });
  await useCanvas.getState().sketchbookChanged("sb1");
  expect(useCanvas.getState().currentBoardId).toBe("board-b");
});

test("closing the sketchbook keeps a working agent's conversation, and lets an idle one go", async () => {
  useCanvas.getState().closeSketchbook();
  expect(useCanvas.getState().agentActiveSessionId).toBe("s1");
  useCanvas.setState({ view: "sketchbook", agentSessions: [session("idle")] });
  useCanvas.getState().closeSketchbook();
  expect(useCanvas.getState().agentActiveSessionId).toBeNull();
});
