import { afterEach, beforeEach, expect, test } from "bun:test";
import type { SketchbookPending } from "@velloo/protocol";
import { SketchbookFileSchema } from "@velloo/schema";
import { openBusy } from "../store/sketchbook.ts";
import { useCanvas } from "../store.ts";

/**
 * One draw covers every picked direction, but the server ends each
 * direction's pending entry as that direction's images land. The canvas's
 * own busy marker must not outlive the server's, or the direction that
 * finished first shows another loading tile while the rest are drawn.
 */

const realFetch = globalThis.fetch;

const sketchbook = SketchbookFileSchema.parse({
  version: 1,
  stage: "mocks",
  brief: { origin: "new", product: "Trailhead", page: "the landing page" },
  directions: [
    { id: "a", title: "A", description: "a", picked: true, images: [] },
    { id: "b", title: "B", description: "b", picked: true, images: [] },
  ],
});

let pending: SketchbookPending[];
/** What the state route answers: the sketchbook, or 404 once it is deleted. */
let gone: boolean;
let signedOut: boolean;
let finishDraw: () => void;

function json(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(async () => {
  pending = [];
  gone = false;
  signedOut = false;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/sketchbook/state")) {
      if (gone)
        return new Response(JSON.stringify({ error: "There's no such sketchbook." }), {
          status: 404,
        });
      return json({ id: "sb1", sketchbook, pending, promptChars: {} });
    }
    if (url.includes("/api/sketchbook/generate")) {
      await new Promise<void>((resolve) => {
        finishDraw = resolve;
      });
      return json({ made: [], failed: [] });
    }
    if (url.includes("/api/sketchbook/models")) {
      return json({
        models: null,
        kinds: [],
        signedOut,
        problem: "Not signed in to velloo-cloud.",
      });
    }
    return json({});
  }) as typeof fetch;
  useCanvas.setState({ sketchbookId: "sb1", sketchbookBusy: {} });
  await useCanvas.getState().refreshSketchbook();
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("a direction whose mocks landed stops loading while another is still drawn", async () => {
  const run = useCanvas.getState().generateSketchbook({ kind: "mock" });
  expect(openBusy(useCanvas.getState())).toEqual(["mock:a", "mock:a", "mock:b", "mock:b"]);

  // The server tracks both directions as the draw starts.
  pending = [
    { direction: "a", kind: "mock", count: 2 },
    { direction: "b", kind: "mock", count: 2 },
  ];
  await useCanvas.getState().refreshSketchbook();
  expect(openBusy(useCanvas.getState())).toEqual([]);

  // Direction a's two mocks land; b's second is still being drawn.
  pending = [{ direction: "b", kind: "mock", count: 2 }];
  await useCanvas.getState().refreshSketchbook();
  const state = useCanvas.getState();
  const busy = (d: string) =>
    openBusy(state).includes(`mock:${d}`) ||
    Boolean(state.sketchbook?.pending.some((p) => p.direction === d));
  expect(busy("a")).toBe(false);
  expect(busy("b")).toBe(true);

  pending = [];
  finishDraw();
  await run;
  expect(openBusy(useCanvas.getState())).toEqual([]);
});

test("a one-mock draw only marks the kept direction before the server answers", async () => {
  const state = useCanvas.getState().sketchbook;
  if (!state) throw new Error("expected an open sketchbook");
  useCanvas.setState({
    sketchbook: {
      ...state,
      sketchbook: SketchbookFileSchema.parse({
        ...sketchbook,
        mockCount: 1,
        directions: [
          ...sketchbook.directions,
          { id: "c", title: "C", description: "c", picked: false },
        ].map((direction) => (direction.id === "b" ? { ...direction, toMocks: false } : direction)),
      }),
    },
  });

  const run = useCanvas.getState().generateSketchbook({ kind: "mock" });
  try {
    expect(openBusy(useCanvas.getState())).toEqual(["mock:a"]);
  } finally {
    finishDraw();
    await run;
  }
});

test("ending a draw the server already ended leaves other draws' markers alone", async () => {
  const run = useCanvas.getState().generateSketchbook({
    kind: "mock",
    directions: ["a"],
    count: 1,
  });
  pending = [{ direction: "a", kind: "mock", count: 1 }];
  await useCanvas.getState().refreshSketchbook();
  useCanvas.setState({ sketchbookBusy: { sb1: ["moodboard:b"] } });

  pending = [];
  finishDraw();
  await run;
  expect(openBusy(useCanvas.getState())).toEqual(["moodboard:b"]);
});

test("a draw with no directions named marks only the ones the server draws", async () => {
  const withDropped = SketchbookFileSchema.parse({
    ...sketchbook,
    directions: [
      ...sketchbook.directions,
      { id: "c", title: "C", description: "c", picked: true, dropped: true, images: [] },
    ],
  });
  useCanvas.setState({
    sketchbook: { id: "sb1", sketchbook: withDropped, pending: [], failures: [], promptChars: {} },
  });
  const run = useCanvas.getState().generateSketchbook({ kind: "mock" });
  expect(openBusy(useCanvas.getState())).toEqual(["mock:a", "mock:a", "mock:b", "mock:b"]);
  finishDraw();
  await run;
});

test("a draw left running on one sketchbook doesn't show on another", async () => {
  const run = useCanvas
    .getState()
    .generateSketchbook({ kind: "mock", directions: ["a"], count: 1 });
  expect(openBusy(useCanvas.getState())).toEqual(["mock:a"]);
  useCanvas.setState({ sketchbookId: "sb2" });
  expect(openBusy(useCanvas.getState())).toEqual([]);
  useCanvas.setState({ sketchbookId: "sb1" });
  finishDraw();
  await run;
});

test("the open sketchbook deleted elsewhere goes back to the home", async () => {
  gone = true;
  await useCanvas.getState().refreshSketchbook();
  expect(useCanvas.getState().sketchbookId).toBeNull();
  expect(useCanvas.getState().sketchbook).toBeNull();
});

test("opening a sketchbook that isn't there shows the home, not a spinner", async () => {
  gone = true;
  await useCanvas.getState().openSketchbook("sb1");
  expect(useCanvas.getState().sketchbookId).toBeNull();
  expect(useCanvas.getState().view).toBe("sketchbook");
});

test("signed out is said as signed out, so the sign-in button shows", async () => {
  signedOut = true;
  await useCanvas.getState().loadSketchbookModels();
  expect(useCanvas.getState().sketchbookSignedOut).toBe(true);
  signedOut = false;
  await useCanvas.getState().loadSketchbookModels();
  expect(useCanvas.getState().sketchbookSignedOut).toBe(false);
});

test("work about a board sent to a sketchbook's session leaves the person on the board", async () => {
  const followed: string[] = [];
  const real = useCanvas.getState().followSketchbookSession;
  useCanvas.setState({
    view: "boards",
    agentProviders: [],
    agentSessions: [
      { id: "s1", provider: "claude-code", state: "idle" } as never,
      { id: "s2", provider: "codex", state: "idle" } as never,
    ],
    agentActiveSessionId: "s2",
    sketchbooks: [{ id: "sb1", agentSession: "s1" } as never],
    followSketchbookSession: async (id: string) => {
      followed.push(id);
    },
  });
  await useCanvas.getState().askAgentAbout("Design a new screen in the “Kiln” look.", {
    kind: "look",
    ref: { boardId: "kiln", theme: "Kiln", sketchbook: "sb1" },
    label: "Design in Kiln",
  });
  expect(useCanvas.getState().agentActiveSessionId).toBe("s1");
  expect(followed).toEqual([]);
  expect(useCanvas.getState().view).toBe("boards");
  useCanvas.setState({ followSketchbookSession: real });
});
