import { afterEach, beforeEach, expect, test } from "bun:test";
import type { AgentContextCard, AgentSessionSummary } from "@velloo/protocol/agent";
import { EMPTY_SKETCHBOOK } from "@velloo/schema";
import { useCanvas } from "../store.ts";

/**
 * Restyle and Recompose hand the work to an agent the way the sketchbook's
 * Build does: the card goes with a one-line message to the session that is
 * running, or waits for the person to pick an agent — never to the sketchbook
 * the canvas last had open.
 */

const realFetch = globalThis.fetch;
let posts: { path: string; body: unknown }[];
let chatStatus: "sent" | "press" | "unavailable" | "busy";
let pressed: "sent" | "press" | "unavailable";

const session = (id: string): AgentSessionSummary => ({
  id,
  provider: "codex",
  title: id,
  state: "idle",
  resumable: true,
  createdAt: "2026-11-13",
  updatedAt: "2026-11-13",
});

const card: AgentContextCard = {
  kind: "restyle",
  ref: { boardId: "main", screenId: "home" },
  label: "Restyle · Home",
};

beforeEach(() => {
  posts = [];
  chatStatus = "sent";
  pressed = "press";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (init?.method === "POST") {
      posts.push({ path: url.pathname, body: JSON.parse(String(init.body ?? "null")) });
    }
    if (url.pathname === "/api/sketchbook/continue-in-chat") {
      return Response.json({
        status: chatStatus,
        ...(chatStatus === "press" ? { request: "r1" } : {}),
      });
    }
    if (url.pathname === "/api/sketchbook/chat-request") {
      return Response.json({ status: pressed });
    }
    return new Response(JSON.stringify({ mode: "started" }), {
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  useCanvas.setState({
    agentProviders: [],
    agentSessions: [session("s1")],
    agentActiveSessionId: "s1",
    sketchbookId: "earlier",
    sketchbook: null,
    sketchbookChatHandoff: null,
    sketchbookAsk: null,
    sketchbookAskCards: null,
    view: "boards",
  });
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("with an agent running, the card goes to it and the open sketchbook is left alone", async () => {
  await useCanvas.getState().askAgentAbout("Restyle “Home” with this board's Look.", card);
  expect(posts).toEqual([
    {
      path: "/api/agent/sessions/s1/turns",
      body: { text: "Restyle “Home” with this board's Look.", context: [card] },
    },
  ]);
  expect(useCanvas.getState().rightTab).toBe("agent");
  expect(useCanvas.getState().sketchbookAskCards).toBeNull();
});

test("with none, the ask and its card wait for the person to pick an agent", async () => {
  useCanvas.setState({ agentActiveSessionId: null });
  await useCanvas.getState().askAgentAbout("Recompose it.", card);
  expect(posts).toEqual([]);
  expect(useCanvas.getState().sketchbookAsk).toBe("Recompose it.");
  expect(useCanvas.getState().sketchbookAskCards).toEqual([card]);
  useCanvas.getState().cancelSketchbookAsk();
  expect(useCanvas.getState().sketchbookAskCards).toBeNull();
});

function openChatSketchbook() {
  useCanvas.setState({
    sketchbookId: "from-chat",
    sketchbook: {
      id: "from-chat",
      sketchbook: { ...EMPTY_SKETCHBOOK, startedInChat: true },
      pending: [],
      failures: [],
      promptChars: {},
    },
  });
}

test("an MCP-started sketchbook sends to chat even with an unrelated Agent-tab session open", async () => {
  openChatSketchbook();
  await useCanvas.getState().askSketchbookAgent("Propose two directions.");
  expect(posts).toEqual([
    {
      path: "/api/sketchbook/continue-in-chat",
      body: {
        id: "from-chat",
        text: "Propose two directions.\n\nVelloo sketchbook from-chat. Read it with get_sketchbook first.",
      },
    },
  ]);
  expect(useCanvas.getState().sketchbookAsk).toBeNull();
  expect(useCanvas.getState().sketchbookChatHandoff).toBeNull();
});

test("an unavailable chat leaves a copyable handoff instead of sending to the open Agent tab", async () => {
  openChatSketchbook();
  chatStatus = "unavailable";
  await useCanvas.getState().askSketchbookAgent("Propose two directions.");
  expect(posts.map((post) => post.path)).toEqual(["/api/sketchbook/continue-in-chat"]);
  expect(useCanvas.getState().sketchbookAsk).toBe("Propose two directions.");
  expect(useCanvas.getState().sketchbookChatHandoff?.prompt).toContain(
    "Velloo sketchbook from-chat",
  );
  await useCanvas.getState().finishSketchbookAsk();
  expect(useCanvas.getState().sketchbookChatHandoff).toBeNull();
});

test("a busy chat leaves the unsent revision available to copy", async () => {
  openChatSketchbook();
  chatStatus = "busy";
  const revision = "Make the second direction more compact.";
  await useCanvas.getState().askSketchbookAgent(revision);
  expect(posts.map((post) => post.path)).toEqual(["/api/sketchbook/continue-in-chat"]);
  expect(useCanvas.getState().sketchbookAsk).toBe(revision);
  expect(useCanvas.getState().sketchbookChatHandoff?.prompt).toContain(revision);
});

test("dismissing an ask no agent got takes back what it moved, and a sent one doesn't", async () => {
  openChatSketchbook();
  let undone = 0;
  const undo = async () => {
    undone++;
  };
  chatStatus = "unavailable";
  await useCanvas.getState().askSketchbookAgent("Propose two directions.", null, undo);
  useCanvas.getState().cancelSketchbookAsk();
  await Promise.resolve();
  expect(undone).toBe(1);

  await useCanvas.getState().askSketchbookAgent("Propose two directions.", null, undo);
  await useCanvas.getState().finishSketchbookAsk();
  useCanvas.getState().cancelSketchbookAsk();
  chatStatus = "sent";
  await useCanvas.getState().askSketchbookAgent("Propose two directions.", null, undo);
  useCanvas.getState().cancelSketchbookAsk();
  await Promise.resolve();
  expect(undone).toBe(1);
});

const handoff = () => useCanvas.getState().sketchbookChatHandoff;
async function until(done: () => boolean) {
  for (let i = 0; i < 100 && !done(); i++) await Bun.sleep(50);
  expect(done()).toBe(true);
}

test("a request waiting for a press in the chat closes itself once it is sent there", async () => {
  openChatSketchbook();
  chatStatus = "press";
  await useCanvas.getState().askSketchbookAgent("Propose two directions.");
  expect(handoff()?.waiting).toEqual({ id: "from-chat", request: "r1" });
  pressed = "sent";
  await until(() => handoff() === null);
  expect(useCanvas.getState().sketchbookAsk).toBeNull();
});

test("when the chat's view goes away, the request is left to copy", async () => {
  openChatSketchbook();
  chatStatus = "press";
  await useCanvas.getState().askSketchbookAgent("Propose two directions.");
  pressed = "unavailable";
  await until(() => handoff()?.waiting === null);
  expect(handoff()?.prompt).toContain("Propose two directions.");
});

test("dismissing a waiting request takes it back from the chat", async () => {
  openChatSketchbook();
  chatStatus = "press";
  await useCanvas.getState().askSketchbookAgent("Propose two directions.");
  useCanvas.getState().cancelSketchbookAsk();
  await until(() => posts.length === 2);
  expect(posts[1]).toEqual({
    path: "/api/sketchbook/chat-request",
    body: { id: "from-chat", request: "r1", withdraw: true },
  });
});
