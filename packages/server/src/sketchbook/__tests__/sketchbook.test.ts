import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  BriefBodySchema,
  describeSketchbookFailures,
  REVISION_NUDGES,
  SKETCHBOOK_LIMITS,
  SketchbookPagesSchema,
  SketchbookStateSchema,
} from "@velloo/protocol";
import { imagesOf, type SketchbookDirection } from "@velloo/schema";
import { PNG as Png } from "pngjs";
import { expandPrompt } from "../../agent/context.ts";
import { addBoard, removeBoard } from "../../mutations/api/boards.ts";
import { addFrame } from "../../mutations/api/frames.ts";
import { addScreen } from "../../mutations/api/screens.ts";
import { createSketchbookRouter } from "../../routes/sketchbook.ts";
import { type TestContext, testContext } from "../../testing/design-folder.ts";
import { lookFromSketchbook } from "../../theme/looks.ts";
import { buildSketchbook } from "../build.ts";
import { screensStep } from "../next.ts";
import {
  kindPrompt,
  lookInWords,
  MAX_IMAGE_PROMPT,
  PROMPTED_KINDS,
  promptWithin,
  revisePrompt,
} from "../prompts.ts";
import { referenceCapture } from "../references.ts";
import {
  createSketchbook,
  deleteSketchbook,
  dismissSketchbookFailure,
  generateSketchbook,
  listSketchbooks,
  proposalTheme,
  readSketchbook,
  removeSketchbookImage,
  retrySketchbookFailure,
  sketchbookState,
  stopSketchbookDraws,
  updateSketchbook,
} from "../sketchbook.ts";

// A 1x1 PNG, as the cloud would answer with one.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

// A 16x8 JPEG's first bytes up to its start-of-frame, which is all the size reader needs.
const JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x08, 0x00,
  0x10, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
]).toString("base64");

let t: TestContext;
let server: ReturnType<typeof Bun.serve>;
let requests: Record<string, unknown>[];
let refuse: ((body: Record<string, unknown>) => boolean) | null;
let jpeg: boolean;
/** While set, the stub holds every generation until it resolves. */
let gate: Promise<void> | null;
/** While set, the stub holds the kinds request (a draw's checks) until it resolves. */
let kindsGate: Promise<void> | null;
/** Whether the stub lists the sketchbook kinds, as a current cloud does. */
let listsKinds: boolean;
/** The sketchbook each test works on, begun fresh. */
let id: string;

async function read() {
  const r = await readSketchbook(t.root, id);
  if (!r) throw new Error(`no sketchbook ${id}`);
  return r;
}

beforeEach(async () => {
  t = await testContext();
  const made = await createSketchbook(t.ctx);
  if (!made.ok) throw new Error("could not begin a sketchbook");
  id = made.value.id;
  requests = [];
  refuse = null;
  gate = null;
  kindsGate = null;
  jpeg = false;
  listsKinds = false;
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      if (req.method === "GET") {
        if (kindsGate) await kindsGate;
        const url = new URL(req.url);
        if (!listsKinds || url.searchParams.get("group") !== "sketchbook") {
          return Response.json({ intents: [] });
        }
        return Response.json({ intents: KINDS });
      }
      const body = (await req.json()) as Record<string, unknown>;
      requests.push(body);
      if (gate) await gate;
      if (refuse?.(body)) {
        return Response.json(
          { error: "generation_failed", message: "the model refused" },
          { status: 502 },
        );
      }
      return Response.json({
        id: `g${requests.length}`,
        intent: body.intent,
        model: body.model ?? "velloo-sketch",
        chargedMicros: 20_000,
        balanceMicros: 1_000_000 - 20_000 * requests.length,
        assets: [
          {
            kind: "image",
            dataUrl: jpeg ? `data:image/jpeg;base64,${JPEG}` : `data:image/png;base64,${PNG}`,
          },
        ],
      });
    },
  });
});

afterEach(() => server.stop(true));

const kind = (intent: string, aspects: string[]) => ({
  intent,
  group: "sketchbook",
  label: intent,
  summary: intent,
  priceMicros: 20_000,
  output: "image",
  aspects,
  defaultAspect: aspects[0],
  reference: "optional",
  maxPromptChars: 6000,
  maxReferences: 3,
  tier: "starter",
  locked: false,
});
const KINDS = [
  kind("moodboard", ["3:2"]),
  kind("mock", ["9:16"]),
  kind("palette", ["3:2"]),
  kind("typeposter", ["2:3"]),
  kind("uikit", ["3:2"]),
  kind("imagery", ["3:2", "1:1"]),
  kind("icons", ["1:1"]),
  kind("mobile", ["9:16"]),
  kind("detail", ["3:2"]),
];

/** A direction's images of one kind. */
const of = (d: SketchbookDirection | undefined, k: string) => (d ? imagesOf(d, k) : []);

/** A refusal's message, or "" when it went through. */
const refusal = (r: { ok: boolean; error?: unknown }) =>
  !r.ok && r.error && typeof r.error === "object" && "message" in r.error
    ? String(r.error.message)
    : "";

const cloud = () => ({ url: `http://localhost:${server.port}`, token: "vlk_test" });

const BRIEF = {
  origin: "existing" as const,
  product: "Trailhead, a hiking trip planner",
  page: "the landing page",
  content: 'Hero: "Plan less, hike more."',
  notes: "",
};

const DIRECTIONS = [
  {
    id: "poster",
    title: "Park poster",
    description: "Screen-printed park posters",
    layout: "An illustrated hero",
  },
  { id: "instrument", title: "Field instrument", description: "Swiss grid, safety orange" },
  { id: "editorial", title: "Outdoors editorial", description: "Full-bleed photography" },
];

test("a new sketchbook starts at the brief, and the first directions move it on", async () => {
  expect((await read()).sketchbook.stage).toBe("brief");
  const r = await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS });
  expect(r.ok).toBe(true);
  const state = await sketchbookState(t.root, id);
  if (!state) throw new Error("gone");
  // The first directions move the stage on, so the canvas follows the agent.
  expect(state.sketchbook.stage).toBe("directions");
  expect(state.sketchbook.directions.map((d) => d.id)).toEqual([
    "poster",
    "instrument",
    "editorial",
  ]);
  expect(t.events).toContainEqual({ type: "sketchbook-changed", id });
});

test("a new direction needs words to draw from; an existing one is patched by id", async () => {
  const missing = await updateSketchbook(t.ctx, id, { directions: [{ id: "x" }] });
  expect(missing.ok).toBe(false);
  await updateSketchbook(t.ctx, id, { directions: DIRECTIONS });
  await updateSketchbook(t.ctx, id, { directions: [{ id: "poster", dropped: true }] });
  const { sketchbook } = await read();
  expect(sketchbook.directions.find((d) => d.id === "poster")?.dropped).toBe(true);
  expect(sketchbook.directions.find((d) => d.id === "poster")?.title).toBe("Park poster");
});

test("images need a brief and a cloud", async () => {
  await updateSketchbook(t.ctx, id, { directions: DIRECTIONS });
  const noBrief = await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  expect(noBrief.ok).toBe(false);
  await updateSketchbook(t.ctx, id, { brief: BRIEF });
  const noCloud = await generateSketchbook(t.ctx, undefined, id, { kind: "moodboard" });
  expect(noCloud.ok).toBe(false);
  expect(requests).toHaveLength(0);
});

test("a mood board per picked direction still in the running, stored under assets/sketchbook", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS });
  await updateSketchbook(t.ctx, id, { directions: [{ id: "editorial", picked: false }] });
  const r = await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  // Each lands when it is drawn, in no fixed order.
  expect(r.value.made.map((m) => m.path).sort()).toEqual([
    `assets/sketchbook/${id}/instrument/board-1.png`,
    `assets/sketchbook/${id}/poster/board-1.png`,
  ]);
  expect(r.value.cost).toContain("cost 40 credits");
  expect(requests.every((b) => b.intent === "moodboard")).toBe(true);
  expect(String(requests[0]?.prompt)).toContain("mood board for Trailhead");
  expect(
    (await stat(join(t.root, `assets/sketchbook/${id}/poster/board-1.png`))).size,
  ).toBeGreaterThan(0);
  const { sketchbook } = await read();
  expect(sketchbook.stage).toBe("inspiration");
  expect(of(sketchbook.directions[0], "moodboard")[0]?.model).toBe("velloo-sketch");
  // A regenerate draws the next board beside the first; the last is current.
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard", directions: ["poster"] });
  const again = await read();
  expect(of(again.sketchbook.directions[0], "moodboard").map((b) => b.path)).toEqual([
    `assets/sketchbook/${id}/poster/board-1.png`,
    `assets/sketchbook/${id}/poster/board-2.png`,
  ]);
});

test("mocks are drawn only for the directions kept past inspiration", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS, mockCount: 1 });
  await updateSketchbook(t.ctx, id, {
    directions: [
      { id: "instrument", toMocks: false },
      { id: "editorial", picked: false },
    ],
  });
  // Inspiration is still drawn for every picked direction.
  const boards = await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  if (!boards.ok) throw new Error(JSON.stringify(boards.error));
  expect(boards.value.made).toHaveLength(2);
  const r = await generateSketchbook(t.ctx, cloud(), id, { kind: "mock" });
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  expect(r.value.made.map((m) => m.path)).toEqual([`assets/sketchbook/${id}/poster/mock-1.png`]);

  await updateSketchbook(t.ctx, id, { directions: [{ id: "poster", toMocks: false }] });
  const none = await generateSketchbook(t.ctx, cloud(), id, { kind: "mock" });
  expect(none.ok).toBe(false);
  expect(JSON.stringify(none)).toContain("toMocks: true");
});

test("mocks are drawn from the current mood board, mockCount per picked direction, with the page's copy", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS, mockCount: 2 });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  await updateSketchbook(t.ctx, id, {
    directions: [
      { id: "instrument", picked: false },
      { id: "editorial", picked: false },
    ],
    models: { mock: "velloo-study" },
  });
  requests = [];
  const r = await generateSketchbook(t.ctx, cloud(), id, { kind: "mock" });
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  expect(r.value.made.map((m) => m.path).sort()).toEqual([
    `assets/sketchbook/${id}/poster/mock-1.png`,
    `assets/sketchbook/${id}/poster/mock-2.png`,
  ]);
  expect(requests).toHaveLength(2);
  expect(requests[0]?.model).toBe("velloo-study");
  expect(String(requests[0]?.prompt)).toContain("attached mood board");
  expect(String(requests[0]?.prompt)).toContain("Plan less, hike more.");
  expect(String((requests[0]?.reference as string[] | undefined)?.[0])).toStartWith(
    "data:image/png;base64,",
  );
  const { sketchbook } = await read();
  expect(sketchbook.stage).toBe("mocks");
  expect(of(sketchbook.directions[0], "mock")[0]?.fromBoard).toBe(
    `assets/sketchbook/${id}/poster/board-1.png`,
  );
});

test("without a mood board, a mock is drawn from the direction's words", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 1) });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "mock", count: 1 });
  expect(requests[0]?.reference).toBeUndefined();
  expect(String(requests[0]?.prompt)).toContain("Art direction: Park poster");
});

test("one refused image is reported beside the ones that landed", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS });
  refuse = (b) => String(b.prompt).includes("Outdoors editorial");
  const r = await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  expect(r.value.made).toHaveLength(2);
  expect(r.value.failed).toEqual([
    { direction: "editorial", message: expect.stringContaining("refused") },
  ]);
});

test("a refused image is kept where it would be, and Retry draws just that one again", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS });
  refuse = (b) => String(b.prompt).includes("Outdoors editorial");
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard", aspect: "3:2" });
  const failed = (await sketchbookState(t.root, id))?.failures ?? [];
  expect(failed).toEqual([
    {
      id: expect.any(String),
      direction: "editorial",
      kind: "moodboard",
      message: expect.stringContaining("refused"),
      retry: { kind: "moodboard", count: 1, directions: ["editorial"], aspect: "3:2" },
    },
  ]);
  refuse = null;
  requests = [];
  const r = await retrySketchbookFailure(t.ctx, cloud(), id, failed[0]?.id ?? "");
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  expect(r.value.made).toEqual([expect.objectContaining({ direction: "editorial" })]);
  expect(requests).toHaveLength(1);
  expect((await sketchbookState(t.root, id))?.failures).toEqual([]);
});

test("a failure is dismissed without drawing, and a new draw of its kind replaces it", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS });
  refuse = () => true;
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  const failed = (await sketchbookState(t.root, id))?.failures ?? [];
  expect(failed).toHaveLength(3);
  requests = [];
  expect(dismissSketchbookFailure(t.ctx, id, failed[0]?.id ?? "").ok).toBe(true);
  expect(requests).toHaveLength(0);
  expect((await sketchbookState(t.root, id))?.failures).toHaveLength(2);
  refuse = null;
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard", directions: ["editorial"] });
  const left = (await sketchbookState(t.root, id))?.failures ?? [];
  expect(left.map((f) => f.direction)).not.toContain("editorial");
});

test("the pending count goes down as images land, and Stop drops the ones not yet sent", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 1) });
  let release = () => {};
  gate = new Promise((r) => {
    release = r;
  });
  const run = generateSketchbook(t.ctx, cloud(), id, { kind: "mock", count: 6 });
  while (requests.length < 3) await Bun.sleep(5);
  expect((await sketchbookState(t.root, id))?.pending).toEqual([
    { direction: "poster", kind: "mock", count: 6 },
  ]);
  expect(stopSketchbookDraws(t.ctx, id).ok).toBe(true);
  expect((await sketchbookState(t.root, id))?.pending).toEqual([
    { direction: "poster", kind: "mock", count: 3, stopping: true },
  ]);
  release();
  const r = await run;
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  // The three the image model had still land; the three queued were never sent.
  expect(r.value.made).toHaveLength(3);
  expect(requests).toHaveLength(3);
  expect((await sketchbookState(t.root, id))?.pending).toEqual([]);
});

test("deleting a mock takes its record and its file", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 1) });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "mock", count: 1 });
  await removeSketchbookImage(t.ctx, id, `assets/sketchbook/${id}/poster/mock-1.png`);
  const { sketchbook } = await read();
  expect(sketchbook.directions[0]?.images).toEqual([]);
  expect(
    await readFile(join(t.root, `assets/sketchbook/${id}/poster/mock-1.png`)).catch(() => null),
  ).toBeNull();
});

test("deleting a sketchbook takes its images and leaves the others", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 1) });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  const other = await createSketchbook(t.ctx, { origin: "new" });
  if (!other.ok) throw new Error("could not begin another");
  await deleteSketchbook(t.ctx, id);
  expect(await sketchbookState(t.root, id)).toBeNull();
  expect(await stat(join(t.root, `assets/sketchbook/${id}`)).catch(() => null)).toBeNull();
  expect((await listSketchbooks(t.root)).map((a) => a.id)).toEqual([other.value.id]);
});

test("a start's scope, changes, request and component are written when it is created", async () => {
  const made = await createSketchbook(t.ctx, {
    origin: "existing",
    page: { label: "/pricing" },
    scope: "custom",
    changes: "  a bolder hero  ",
    component: "the plan cards",
  });
  if (!made.ok) throw new Error("could not begin");
  const book = (await readSketchbook(t.root, made.value.id))?.sketchbook;
  expect(book?.scope).toBe("custom");
  expect(book?.changes).toBe("a bolder hero");
  expect(book?.component).toBe("the plan cards");
  expect(book?.directionCount).toBe(2);

  const fresh = await createSketchbook(t.ctx, { origin: "new", request: "a changelog page" });
  if (!fresh.ok) throw new Error("could not begin");
  const other = (await readSketchbook(t.root, fresh.value.id))?.sketchbook;
  expect(other?.request).toBe("a changelog page");
  expect(other?.scope).toBe("all");
});

test("a cloud that sends JPEG gets .jpg files, sized from the JPEG", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 1) });
  jpeg = true;
  const r = await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  expect(r.value.made[0]?.path).toBe(`assets/sketchbook/${id}/poster/board-1.jpg`);
  const { sketchbook } = await read();
  expect(of(sketchbook.directions[0], "moodboard")[0]).toMatchObject({ width: 16, height: 8 });
  // The next draw counts the .jpg as taken.
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  expect(of((await read()).sketchbook.directions[0], "moodboard")[1]?.path).toBe(
    `assets/sketchbook/${id}/poster/board-2.jpg`,
  );
});

test("a mock is drawn from its direction's latest mood board and inspiration, when it has them", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 2) });
  listsKinds = true;
  // One direction has a mood board and a UI kit; the other has nothing drawn.
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard", directions: ["poster"] });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "uikit", directions: ["poster"] });
  requests = [];
  const r = await generateSketchbook(t.ctx, cloud(), id, { kind: "mock", count: 1 });
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  expect(r.value.made).toHaveLength(2);
  const poster = requests.find((b) => String(b.prompt).includes("attached"));
  expect(String(poster?.prompt)).toContain("attached mood board and ui kit sheet");
  expect(poster?.reference as string[]).toHaveLength(2);
  const instrument = requests.find((b) => String(b.prompt).includes("Field instrument"));
  expect(instrument?.reference).toBeUndefined();
});

test("a custom image draws the person's words in the direction's look", async () => {
  await updateSketchbook(t.ctx, id, {
    brief: BRIEF,
    directions: DIRECTIONS.slice(0, 1),
    inspiration: { kinds: ["moodboard"], custom: "The app on a phone at a trailhead" },
  });
  listsKinds = true;
  const r = await generateSketchbook(t.ctx, cloud(), id, { kind: "custom" });
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  // The cloud lists no custom intent, so it is drawn on imagery's.
  expect(requests[0]?.intent).toBe("imagery");
  expect(String(requests[0]?.prompt)).toStartWith("The app on a phone at a trailhead.");
  expect(String(requests[0]?.prompt)).toContain("in this look: Park poster");
  const { sketchbook } = await read();
  expect(sketchbook.inspiration.kinds).toEqual(["moodboard"]);
  expect(of(sketchbook.directions[0], "custom")[0]?.ask).toBe("The app on a phone at a trailhead");
  expect(sketchbook.stage).toBe("inspiration");
  const asked = await generateSketchbook(t.ctx, cloud(), id, {
    kind: "custom",
    ask: "A trail map",
  });
  expect(asked.ok).toBe(true);
  expect(String(requests[1]?.prompt)).toStartWith("A trail map.");
});

test("a brief past its target is kept, and a draw crops the copy only as far as the model needs", () => {
  const long = "line\n".repeat(600).trim();
  expect(
    BriefBodySchema.safeParse({
      origin: "existing",
      product: "Relay",
      page: "Landing",
      content: long,
    }).success,
  ).toBe(true);
  const brief = {
    origin: "existing" as const,
    product: "Relay",
    page: "Landing",
    content: long,
    notes: "",
  };
  const build = (b: { content: string }) => `Draw the page.\n${b.content}`;
  // A model that takes it whole gets it whole.
  expect(promptWithin(brief, 10_000, build)?.cropped).toBe(0);
  // One that takes less gets the top of the copy, cut at a line.
  const fitted = promptWithin(brief, 1000, build);
  expect(fitted?.prompt.length).toBeLessThanOrEqual(1000);
  expect(fitted?.prompt.endsWith("line")).toBe(true);
  expect(fitted?.cropped).toBeGreaterThan(0);
  // Past even the storage cap, the write is refused.
  expect(
    BriefBodySchema.safeParse({
      origin: "existing",
      product: "R",
      page: "L",
      content: "x".repeat(6000),
    }).success,
  ).toBe(false);
});

test("the longest brief and direction the limits allow still fit one image prompt", async () => {
  const fill = (n: number) => "w ".repeat(n / 2);
  const brief = {
    origin: "existing" as const,
    product: fill(SKETCHBOOK_LIMITS.product),
    page: fill(SKETCHBOOK_LIMITS.page),
    content: fill(SKETCHBOOK_LIMITS.content),
    notes: fill(SKETCHBOOK_LIMITS.notes),
  };
  const direction = {
    id: "long",
    title: "x".repeat(80),
    description: fill(SKETCHBOOK_LIMITS.description),
    layout: fill(SKETCHBOOK_LIMITS.layout),
    dropped: false,
    picked: true,
    toMocks: true,
    toScreens: true,
    toDesign: true,
    images: [],
    proposal: null,
    references: [],
    sketch: null,
  };
  for (const kind of PROMPTED_KINDS) {
    for (const fromBoard of [true, false]) {
      // References are dropped from the end once a prompt is past the limit,
      // so it is the rest that has to fit.
      const prompt = kindPrompt(kind, brief, direction, {
        fromBoard,
        focus: fill(SKETCHBOOK_LIMITS.focus),
        ask: fill(SKETCHBOOK_LIMITS.ask),
        references: [],
      });
      expect(prompt?.length ?? Infinity).toBeLessThanOrEqual(MAX_IMAGE_PROMPT);
    }
  }
  for (const kind of PROMPTED_KINDS) {
    expect(
      revisePrompt(brief, fill(SKETCHBOOK_LIMITS.instruction), kind).length,
    ).toBeLessThanOrEqual(MAX_IMAGE_PROMPT);
  }
});

test("the same failure for every image is said once; different ones by direction", () => {
  const same = describeSketchbookFailures([
    { direction: "a", message: "No image provider." },
    { direction: "b", message: "No image provider." },
  ]);
  expect(same).toBe("No image provider.");
  const mixed = describeSketchbookFailures(
    [
      { direction: "a", message: "Refused." },
      { direction: "b", message: "Timed out." },
    ],
    (id) => id.toUpperCase(),
  );
  expect(mixed).toBe("A: Refused.\nB: Timed out.");
});

test("the sketchbook card tells the agent where the person is and what they picked", async () => {
  await updateSketchbook(t.ctx, id, {
    origin: "existing",
    page: { label: "/pricing", file: "app/pricing/page.tsx" },
  });
  const text = await expandPrompt(
    {
      text: "Start a Velloo sketchbook for this app.",
      context: [
        {
          kind: "sketchbook",
          ref: { step: "brief", sketchbook: id },
          label: "Sketchbook · Brief",
        },
      ],
    },
    t.ctx.folder,
    async () => null,
  );
  expect(text.startsWith("Start a Velloo sketchbook for this app.")).toBe(true);
  expect(text).toContain("on its brief step");
  expect(text).toContain(`get_sketchbook { id: "${id}" }`);
  expect(text).toContain("The person picked the page to redesign: /pricing");
});

test("a design keeps several sketchbooks, the one changed last first", async () => {
  const second = await createSketchbook(t.ctx, { origin: "new", name: "Night mode" });
  if (!second.ok) throw new Error("could not begin another");
  // The order is by the time of the last write, to the millisecond.
  await Bun.sleep(5);
  await updateSketchbook(t.ctx, id, { brief: BRIEF });
  const list = await listSketchbooks(t.root);
  expect(list.map((a) => a.id)).toEqual([id, second.value.id]);
  expect(list[0]?.name).toBe("the landing page");
  expect(list[1]?.name).toBe("Night mode");
});

test("building keeps each kept direction as a Look with its own board, once, and what the person added", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 2) });
  await updateSketchbook(t.ctx, id, {
    directions: [
      {
        id: "instrument",
        proposal: { tokens: { "colors.primary.DEFAULT": "#ff5a00" }, fonts: [] },
      },
    ],
  });
  await generateSketchbook(t.ctx, cloud(), id, {
    kind: "mock",
    directions: ["poster"],
    count: 2,
  });
  const built = await buildSketchbook(t.ctx, id, {
    generateImages: false,
    count: 2,
    instructions: "Keep the navigation",
  });
  if (!built.ok) throw new Error(JSON.stringify(built.error));
  const { boards, looks } = built.value;
  expect(Object.keys(boards).sort()).toEqual(["instrument", "poster"]);
  expect(built.value.boardId).toBe(boards.poster as string);
  expect(t.ctx.folder.boards.get(boards.poster as string)?.name).toBe(
    "the landing page · Park poster",
  );
  expect(t.ctx.folder.boards.get(boards.instrument as string)?.theme).toBe(looks.instrument);
  expect(t.ctx.folder.themes.get(looks.instrument as string)?.colors.primary).toMatchObject({
    DEFAULT: "#ff5a00",
  });
  const { sketchbook } = await read();
  expect(sketchbook.stage).toBe("screens");
  expect(sketchbook.screenCount).toBe(2);
  expect(sketchbook.buildBoards).toEqual(boards);
  expect(sketchbook.buildNotes).toBe("Keep the navigation");
  const step = screensStep(sketchbook);
  expect(step).toContain("Design 2 screens from each of these directions");
  expect(step).toContain(
    '"Field instrument" (instrument): its description and layout, its tokens, no images',
  );
  expect(step).toContain(`the mock assets/sketchbook/${id}/poster/mock-2.png`);
  expect(step).toContain("different takes");
  expect(step).toContain(`"Park poster" on board ${boards.poster}`);
  const again = await buildSketchbook(t.ctx, id, { generateImages: false, instructions: "" });
  if (!again.ok) throw new Error(JSON.stringify(again.error));
  expect(again.value.boards).toEqual(boards);
  expect(again.value.looks).toEqual(looks);
});

test("a build a direction isn't ready for makes no board, so the retry makes each one once", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 2) });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "mock", directions: ["poster"], count: 1 });
  const boardsBefore = t.ctx.folder.boards.size;
  const refused = await buildSketchbook(t.ctx, id, { generateImages: false, instructions: "" });
  expect(refused.ok).toBe(false);
  expect(t.ctx.folder.boards.size).toBe(boardsBefore);

  await updateSketchbook(t.ctx, id, {
    directions: [
      {
        id: "instrument",
        proposal: { tokens: { "colors.primary.DEFAULT": "#ff5a00" }, fonts: [] },
      },
    ],
  });
  const built = await buildSketchbook(t.ctx, id, { generateImages: false, instructions: "" });
  if (!built.ok) throw new Error(JSON.stringify(built.error));
  expect(t.ctx.folder.boards.size).toBe(boardsBefore + 2);
  const looksFromHere = [...t.ctx.folder.looks.values()].filter((l) => l.origin?.sketchbook === id);
  expect(looksFromHere).toHaveLength(2);
});

/** Two directions, each with a proposal, so a build makes a Look and a board for both. */
async function readyToBuild(): Promise<void> {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 2) });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "mock", directions: ["poster"], count: 1 });
  await updateSketchbook(t.ctx, id, {
    directions: [
      {
        id: "instrument",
        proposal: { tokens: { "colors.primary.DEFAULT": "#ff5a00" }, fonts: [] },
      },
    ],
  });
}

test("two builds at once make each direction's board once", async () => {
  await readyToBuild();
  const before = t.ctx.folder.boards.size;
  const body = { generateImages: false, instructions: "" };
  const [a, b] = await Promise.all([
    buildSketchbook(t.ctx, id, body),
    buildSketchbook(t.ctx, id, body),
  ]);
  if (!a.ok || !b.ok) throw new Error(JSON.stringify([a, b]));
  expect(b.value.boards).toEqual(a.value.boards);
  expect(t.ctx.folder.boards.size).toBe(before + 2);
});

test("a board that can't be made keeps the ones before it, so the retry doesn't make them twice", async () => {
  await readyToBuild();
  // Every id the second direction's board could take is in use.
  for (let i = 0; i < 100; i++)
    await addBoard(t.ctx, { name: "the landing page · Field instrument" });
  const before = t.ctx.folder.boards.size;
  const body = { generateImages: false, instructions: "" };
  const failed = await buildSketchbook(t.ctx, id, body);
  expect(failed.ok).toBe(false);
  expect(t.ctx.folder.boards.size).toBe(before + 1);
  const { sketchbook } = await read();
  expect(Object.keys(sketchbook.buildBoards)).toEqual(["poster"]);
  expect(sketchbook.stage).not.toBe("screens");

  for (const board of [...t.ctx.folder.boards.values()]
    .filter((b) => b.name === "the landing page · Field instrument")
    .slice(0, 1)) {
    await removeBoard(t.ctx, { boardId: board.id });
  }
  const retried = await buildSketchbook(t.ctx, id, body);
  if (!retried.ok) throw new Error(JSON.stringify(retried.error));
  expect(retried.value.boards.poster).toBe(sketchbook.buildBoards.poster as string);
  expect(t.ctx.folder.boards.size).toBe(before + 1);
});

/** A board of the design's, holding one screen, on the default theme. */
async function boardWithPage(): Promise<{ boardId: string; screenId: string }> {
  const board = await addBoard(t.ctx, { name: "Pricing" });
  if (!board.ok) throw new Error(JSON.stringify(board.error));
  const screen = await addScreen(t.ctx, { name: "Pricing page", id: "pricing" });
  if (!screen.ok) throw new Error(JSON.stringify(screen.error));
  const frame = await addFrame(t.ctx, {
    boardId: board.value.boardId,
    screenId: "pricing",
    w: 1440,
    h: 900,
  });
  if (!frame.ok) throw new Error(JSON.stringify(frame.error));
  return { boardId: board.value.boardId, screenId: "pricing" };
}

test("a sketchbook that follows a board keeps that board's Look, and refuses one the design hasn't", async () => {
  const { boardId } = await boardWithPage();
  const made = await createSketchbook(t.ctx, { scope: "layout", board: boardId });
  if (!made.ok) throw new Error(JSON.stringify(made.error));
  expect(made.value.sketchbook.board).toBe(boardId);
  expect(made.value.sketchbook.look).toBe("default");
  const unknown = await createSketchbook(t.ctx, { scope: "layout", look: "nope" });
  expect(unknown.ok).toBe(false);
  if (!unknown.ok) expect(JSON.stringify(unknown.error)).toContain('no Look \\"nope\\"');
  const noBoard = await createSketchbook(t.ctx, { board: "missing" });
  expect(noBoard.ok).toBe(false);
});

test("keeping the look: the first directions get a layouts board, and a sketch must be a screen", async () => {
  await updateSketchbook(t.ctx, id, { scope: "layout", brief: BRIEF });
  const proposed = await updateSketchbook(t.ctx, id, { directions: DIRECTIONS.slice(0, 2) });
  if (!proposed.ok) throw new Error(JSON.stringify(proposed.error));
  const sketchBoard = proposed.value.sketchBoard as string;
  expect(t.ctx.folder.boards.get(sketchBoard)?.name).toBe("the landing page · Layouts");
  // A second write keeps the board it has.
  const again = await updateSketchbook(t.ctx, id, { directions: [{ id: "poster", title: "P" }] });
  if (!again.ok) throw new Error(JSON.stringify(again.error));
  expect(again.value.sketchBoard).toBe(sketchBoard);

  const missing = await updateSketchbook(t.ctx, id, {
    directions: [{ id: "poster", sketch: "sketch-poster" }],
  });
  expect(missing.ok).toBe(false);
  await addScreen(t.ctx, { name: "Home", id: "home" });
  await addScreen(t.ctx, { name: "Sketch poster", id: "sketch-poster" });
  await addFrame(t.ctx, { boardId: sketchBoard, screenId: "sketch-poster", w: 1440, h: 900 });
  const sketched = await updateSketchbook(t.ctx, id, {
    directions: [{ id: "poster", sketch: "sketch-poster" }],
  });
  if (!sketched.ok) throw new Error(JSON.stringify(sketched.error));
  expect(sketched.value.directions.find((d) => d.id === "poster")?.sketch).toBe("sketch-poster");

  // Removing the direction takes its sketch, which only the layouts board held.
  const removed = await updateSketchbook(t.ctx, id, { removeDirections: ["poster"] });
  if (!removed.ok) throw new Error(JSON.stringify(removed.error));
  expect(t.ctx.folder.screens.has("sketch-poster")).toBe(false);
});

test("sketches composed before the directions end up on the layouts board, and the board compose made goes", async () => {
  await updateSketchbook(t.ctx, id, { scope: "layout", brief: BRIEF });
  // compose placed each sketch on a board of its own making, as it does for a screen on no board.
  const stray = await addBoard(t.ctx, { name: "screens" });
  if (!stray.ok) throw new Error(JSON.stringify(stray.error));
  const mine = await boardWithPage();
  for (const s of ["sketch-a", "sketch-b"]) {
    await addScreen(t.ctx, { name: s, id: s });
    await addFrame(t.ctx, { boardId: stray.value.boardId, screenId: s, w: 1440, h: 900 });
  }
  // One the person also framed on a board of theirs keeps that frame.
  await addFrame(t.ctx, { boardId: mine.boardId, screenId: "sketch-b", w: 1440, h: 900 });
  const proposed = await updateSketchbook(t.ctx, id, {
    directions: DIRECTIONS.slice(0, 2).map((d, i) => ({
      ...d,
      sketch: ["sketch-a", "sketch-b"][i],
    })),
  });
  if (!proposed.ok) throw new Error(JSON.stringify(proposed.error));
  const board = t.ctx.folder.boards.get(proposed.value.sketchBoard as string);
  expect(board?.frames.map((f) => f.screen).sort()).toEqual(["sketch-a", "sketch-b"]);
  expect(t.ctx.folder.boards.has(stray.value.boardId)).toBe(false);
  expect(t.ctx.folder.boards.get(mine.boardId)?.frames.map((f) => f.screen)).toContain("sketch-b");
});

test("a board the person wrote on gives up its sketches but stays", async () => {
  await updateSketchbook(t.ctx, id, { scope: "layout", brief: BRIEF });
  const ideas = await addBoard(t.ctx, { name: "Ideas" });
  if (!ideas.ok) throw new Error(JSON.stringify(ideas.error));
  await addScreen(t.ctx, { name: "sketch-a", id: "sketch-a" });
  await addFrame(t.ctx, { boardId: ideas.value.boardId, screenId: "sketch-a", w: 1440, h: 900 });
  t.ctx.folder.notes.set(ideas.value.boardId, [{ id: "n1" } as never]);
  const proposed = await updateSketchbook(t.ctx, id, {
    directions: [{ ...DIRECTIONS[0], sketch: "sketch-a" }] as never,
  });
  if (!proposed.ok) throw new Error(JSON.stringify(proposed.error));
  expect(
    t.ctx.folder.boards.get(proposed.value.sketchBoard as string)?.frames.map((f) => f.screen),
  ).toEqual(["sketch-a"]);
  expect(t.ctx.folder.boards.has(ideas.value.boardId)).toBe(true);
});

test("a sketch goes when another screen replaces it, and stays while a direction still shows it", async () => {
  await updateSketchbook(t.ctx, id, { scope: "layout", brief: BRIEF });
  await updateSketchbook(t.ctx, id, { directions: DIRECTIONS.slice(0, 2) });
  for (const s of ["home", "sketch-a", "sketch-b"]) await addScreen(t.ctx, { name: s, id: s });
  await updateSketchbook(t.ctx, id, {
    directions: [
      { id: "poster", sketch: "sketch-a" },
      { id: "instrument", sketch: "sketch-a" },
    ],
  });
  // Both show sketch-a: removing one leaves it for the other.
  await updateSketchbook(t.ctx, id, { removeDirections: ["poster"] });
  expect(t.ctx.folder.screens.has("sketch-a")).toBe(true);
  // A new sketch recorded in its place takes the old one with it.
  await updateSketchbook(t.ctx, id, { directions: [{ id: "instrument", sketch: "sketch-b" }] });
  expect(t.ctx.folder.screens.has("sketch-a")).toBe(false);
  expect(t.ctx.folder.screens.has("sketch-b")).toBe(true);
});

test("a sketchbook that keeps the look builds on its own board and makes no Look", async () => {
  const { boardId } = await boardWithPage();
  const made = await createSketchbook(t.ctx, { scope: "layout", board: boardId });
  if (!made.ok) throw new Error(JSON.stringify(made.error));
  const kept = made.value.id;
  await updateSketchbook(t.ctx, kept, { brief: BRIEF, directions: DIRECTIONS.slice(0, 2) });
  await addScreen(t.ctx, { name: "Sketch poster", id: "sketch-poster" });
  await updateSketchbook(t.ctx, kept, { directions: [{ id: "poster", sketch: "sketch-poster" }] });
  const looksBefore = t.ctx.folder.themes.size;
  const built = await buildSketchbook(t.ctx, kept, { generateImages: false, instructions: "" });
  if (!built.ok) throw new Error(JSON.stringify(built.error));
  expect(built.value.boardId).toBe(boardId);
  expect(built.value.boards).toEqual({ poster: boardId, instrument: boardId });
  expect(built.value.looks).toEqual({ poster: "default", instrument: "default" });
  expect(t.ctx.folder.themes.size).toBe(looksBefore);
  const sketchbook = (await readSketchbook(t.root, kept))?.sketchbook;
  if (!sketchbook) throw new Error("no sketchbook");
  const step = screensStep(sketchbook);
  expect(step).toContain("its layout sketch (screen sketch-poster)");
  expect(step).toContain('Every direction keeps the Look "default"');
  expect(step).toContain("Don't change the Look's tokens");
  expect(step).not.toContain("its tokens,");
});

test("a Look's typefaces are named, never a CSS variable or a generic family", () => {
  const theme = t.ctx.folder.theme;
  const words = (fontFamily: Record<string, string>) =>
    lookInWords({ ...theme, typography: { ...theme.typography, fontFamily } });
  expect(
    words({ sans: "var(--font-grotesk), sans-serif", serif: "var(--font-serif, Lora)" }),
  ).toContain("; Lora type");
  expect(words({ sans: '"Inter", system-ui', mono: "ui-monospace" })).toContain("; Inter type");
});

test("a layout's mock is drawn in the look it keeps: its colours as hex, its type and corners", async () => {
  expect(lookInWords(t.ctx.folder.theme)).toMatch(
    /^In the app's own look, unchanged; background #[0-9a-f]{6}, text #[0-9a-f]{6}, primary #[0-9a-f]{6}/,
  );
  await updateSketchbook(t.ctx, id, {
    scope: "layout",
    brief: BRIEF,
    directions: [{ id: "split", title: "Split", description: "Plans lead, the FAQ follows" }],
  });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "mock", directions: ["split"], count: 1 });
  const prompt = String(requests[0]?.prompt);
  expect(prompt).toContain("Plans lead, the FAQ follows. In the app's own look, unchanged;");
  // The sketchbook keeps the direction's own words.
  const { sketchbook } = await read();
  expect(sketchbook.directions[0]?.description).toBe("Plans lead, the FAQ follows");
});

test("images are recorded as each lands, not when the last one does", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 2) });
  const before = t.events.filter((e) => e.type === "sketchbook-changed").length;
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  // Two pending marks, two images recorded, two pending cleared.
  const after = t.events.filter((e) => e.type === "sketchbook-changed").length;
  expect(after - before).toBeGreaterThanOrEqual(6);
});

test("deleting a sketchbook leaves no image and no empty folder behind", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 2) });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  // An image no sketchbook records (its record was lost, its file deleted by hand).
  await mkdir(join(t.root, "assets/sketchbook/gone/poster"), { recursive: true });
  await writeFile(join(t.root, "assets/sketchbook/gone/poster/board-1.png"), "x");
  await deleteSketchbook(t.ctx, id);
  expect(await readdir(join(t.root, "assets")).catch(() => [])).not.toContain("sketchbook");
});

test("removing a direction deletes its images; dropping one keeps them", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 2) });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  await updateSketchbook(t.ctx, id, { directions: [{ id: "instrument", dropped: true }] });
  const dir = (d: string) => join(t.root, `assets/sketchbook/${id}/${d}`);
  expect(await readdir(dir("instrument"))).toHaveLength(1);
  await updateSketchbook(t.ctx, id, { removeDirections: ["poster"] });
  expect(await stat(dir("poster")).catch(() => null)).toBeNull();
  expect(await readdir(dir("instrument"))).toHaveLength(1);
});

test("a revision redraws one mock with the change, from the mock itself", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 2) });
  await generateSketchbook(t.ctx, cloud(), id, {
    kind: "mock",
    directions: ["poster"],
    count: 1,
  });
  const mock = `assets/sketchbook/${id}/poster/mock-1.png`;
  requests = [];
  const r = await generateSketchbook(t.ctx, cloud(), id, {
    kind: "mock",
    count: 2,
    revise: { image: mock, instruction: "More spacious" },
  });
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  expect(r.value.made).toHaveLength(2);
  expect(requests).toHaveLength(2);
  expect(String(requests[0]?.prompt)).toContain("Change: More spacious.");
  expect(requests[0]?.reference).toHaveLength(1);
  const { sketchbook } = await read();
  const poster = sketchbook.directions.find((d) => d.id === "poster");
  expect(
    of(poster, "mock")
      .slice(1)
      .map((m) => [m.revisedFrom, m.instruction]),
  ).toEqual([
    [mock, "More spacious"],
    [mock, "More spacious"],
  ]);
  // Only the revised mock's direction is redrawn.
  expect(
    of(
      sketchbook.directions.find((d) => d.id === "instrument"),
      "mock",
    ),
  ).toEqual([]);
  const wrong = await generateSketchbook(t.ctx, cloud(), id, {
    kind: "moodboard",
    revise: { image: mock, instruction: "x" },
  });
  expect(wrong.ok).toBe(false);
});

test("a direction dropped for screens is left out, and each kept one goes with all its images", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 2) });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  await generateSketchbook(t.ctx, cloud(), id, {
    kind: "mock",
    directions: ["poster"],
    count: 1,
  });
  const board = `assets/sketchbook/${id}/instrument/board-1.png`;
  const mock = `assets/sketchbook/${id}/poster/mock-1.png`;
  await updateSketchbook(t.ctx, id, { directions: [{ id: "instrument", toScreens: false }] });
  const built = await buildSketchbook(t.ctx, id, { generateImages: true, instructions: "" });
  if (!built.ok) throw new Error(JSON.stringify(built.error));
  expect(Object.keys(built.value.boards)).toEqual(["poster"]);
  const step = screensStep((await read()).sketchbook);
  expect(step).not.toContain(board);
  expect(step).toContain(`its mood board assets/sketchbook/${id}/poster/board-1.png`);
  expect(step).toContain(`the mock ${mock}`);
  expect(step).toContain("inspiration, not a spec");

  await updateSketchbook(t.ctx, id, { directions: [{ id: "poster", toDesign: false }] });
  const none = await buildSketchbook(t.ctx, id, { generateImages: true, instructions: "" });
  expect(JSON.stringify(none)).toContain("toDesign: true");
});

test("an image left out of the set is kept, but not drawn from, sent with the screens or kept in a Look", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 1) });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  const board = `assets/sketchbook/${id}/poster/board-1.png`;
  const wrong = await updateSketchbook(t.ctx, id, {
    images: [{ path: "assets/nope.png", excluded: true }],
  });
  expect(wrong.ok).toBe(false);
  await updateSketchbook(t.ctx, id, { images: [{ path: board, excluded: true }] });
  requests = [];
  await generateSketchbook(t.ctx, cloud(), id, { kind: "mock", count: 1 });
  expect(requests[0]?.reference).toBeUndefined();
  const { sketchbook } = await read();
  expect(sketchbook.directions[0]?.images.map((i) => [i.kind, i.excluded])).toEqual([
    ["moodboard", true],
    ["mock", false],
  ]);
  const step = screensStep(sketchbook);
  expect(step).not.toContain(board);
  expect(step).toContain(`assets/sketchbook/${id}/poster/mock-1.png`);
  const look = await lookFromSketchbook(t.ctx, { sketchbook: id, direction: "poster" });
  if (!look.ok) throw new Error(JSON.stringify(look.error));
  expect(look.value.look.images.map((i) => i.path)).toEqual([
    `assets/sketchbook/${id}/poster/mock-1.png`,
  ]);
});

test("a current cloud's kinds draw from the mood board, one each, at the kind's aspect", async () => {
  listsKinds = true;
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 2) });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  requests = [];
  const r = await generateSketchbook(t.ctx, cloud(), id, {
    kind: "palette",
    directions: ["poster"],
  });
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  expect(r.value.made).toEqual([
    { direction: "poster", kind: "palette", path: `assets/sketchbook/${id}/poster/palette-1.png` },
  ]);
  expect(requests).toHaveLength(1);
  expect(requests[0]?.intent).toBe("palette");
  expect(String(requests[0]?.prompt)).toContain("attached mood board");
  expect(String(requests[0]?.prompt)).toContain("hex");
  expect(requests[0]?.reference).toHaveLength(1);
  const { sketchbook } = await read();
  // Another kind is inspiration, like the mood board.
  expect(sketchbook.stage).toBe("inspiration");
  expect(of(sketchbook.directions[0], "palette")[0]?.fromBoard).toBe(
    `assets/sketchbook/${id}/poster/board-1.png`,
  );

  const close = await generateSketchbook(t.ctx, cloud(), id, {
    kind: "detail",
    directions: ["poster"],
    focus: "the pricing table",
    aspect: "3:2",
  });
  expect(close.ok).toBe(true);
  expect(String(requests.at(-1)?.prompt)).toContain("close-up of the pricing table");
  expect(requests.at(-1)?.aspect).toBe("3:2");
  const badAspect = await generateSketchbook(t.ctx, cloud(), id, { kind: "icons", aspect: "16:9" });
  expect(refusal(badAspect)).toContain('"1:1"');
  const badFocus = await generateSketchbook(t.ctx, cloud(), id, { kind: "uikit", focus: "x" });
  expect(badFocus.ok).toBe(false);
  const unknown = await generateSketchbook(t.ctx, cloud(), id, { kind: "poster" });
  expect(refusal(unknown)).toContain('"typeposter"');

  // Every kind goes with the screens: inspiration, then the pages.
  const palette = `assets/sketchbook/${id}/poster/palette-1.png`;
  const detail = `assets/sketchbook/${id}/poster/detail-1.png`;
  const step = screensStep((await read()).sketchbook);
  expect(step).toContain(`the detail close-up ${detail}`);
  expect(step).toContain(`its palette in context ${palette}`);

  const state = await sketchbookState(t.root, id);
  expect(Object.keys(state?.promptChars ?? {})).toEqual(
    expect.arrayContaining(["mobile", "icons"]),
  );
});

test("a cloud from before kinds draws only mood boards and mocks", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 1) });
  const r = await generateSketchbook(t.ctx, cloud(), id, { kind: "palette" });
  expect(r.ok).toBe(false);
  expect(refusal(r)).toContain('"moodboard", "mock"');
  expect(requests).toHaveLength(0);
});

test("a mobile mock is revised as a mobile mock, and a palette as a palette", async () => {
  listsKinds = true;
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 1) });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "mobile" });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "palette" });
  const mobile = `assets/sketchbook/${id}/poster/mobile-1.png`;
  requests = [];
  const asMock = await generateSketchbook(t.ctx, cloud(), id, {
    kind: "mock",
    revise: { image: mobile, instruction: "Bigger type" },
  });
  expect(refusal(asMock)).toContain('send kind: "mobile"');
  const r = await generateSketchbook(t.ctx, cloud(), id, {
    kind: "mobile",
    count: 1,
    revise: { image: mobile, instruction: "Bigger type" },
  });
  expect(r.ok).toBe(true);
  expect(String(requests[0]?.prompt)).toContain("full-length mobile design");
  requests = [];
  const palette = await generateSketchbook(t.ctx, cloud(), id, {
    kind: "palette",
    revise: { image: `assets/sketchbook/${id}/poster/palette-1.png`, instruction: "Warmer" },
  });
  expect(palette.ok).toBe(true);
  expect(String(requests[0]?.prompt)).toContain("Revise the attached colour study");
  expect(String(requests[0]?.prompt)).not.toContain("Plan less, hike more.");
});

// --- A Look sketchbook -------------------------------------------------------

const PROPOSAL = {
  tokens: {
    "colors.background": "#f5efe4",
    "colors.primary.DEFAULT": "#2f4a3a",
    "colors.primary.foreground": "#f5efe4",
    "radius.md": "4px",
  },
  fonts: [{ role: "display", family: "Fraunces", google: true as const }],
};

async function lookSketchbook() {
  const made = await createSketchbook(t.ctx, { subject: "look" });
  if (!made.ok) throw new Error("could not begin a look sketchbook");
  const look = made.value.id;
  const r = await updateSketchbook(t.ctx, look, {
    brief: {
      origin: "new",
      product: "Trailhead, a hiking trip planner",
      page: "",
      content: "",
      notes: "Warm, outdoorsy",
    },
    directions: [
      { id: "poster", title: "Park poster", description: "Ochre #c8932b, pine #2f4a3a." },
    ],
  });
  if (!r.ok) throw new Error(refusal(r));
  return look;
}

test("a Look sketchbook's brief needs no page; a page sketchbook's does", async () => {
  const look = await lookSketchbook();
  const read = await readSketchbook(t.root, look);
  expect(read?.sketchbook).toMatchObject({ subject: "look", origin: "new", stage: "directions" });
  const page = await updateSketchbook(t.ctx, id, { brief: { ...BRIEF, page: "" } });
  expect(refusal(page)).toContain('subject: "look"');
});

test("a proposal is checked as set_theme checks it, and leaves the stage where it is", async () => {
  const look = await lookSketchbook();
  const bad = await updateSketchbook(t.ctx, look, {
    directions: [
      { id: "poster", proposal: { tokens: { "colors.primry.DEFAULT": "#000" }, fonts: [] } },
    ],
  });
  expect(refusal(bad)).toContain("colors.primary.DEFAULT");
  const good = await updateSketchbook(t.ctx, look, {
    directions: [{ id: "poster", proposal: PROPOSAL }],
  });
  if (!good.ok) throw new Error(refusal(good));
  expect(good.value.stage).toBe("directions");
  expect(good.value.directions[0]?.proposal).toEqual(PROPOSAL);
  // Nothing reaches the design's theme until a Look is made from it.
  expect(JSON.stringify(t.ctx.folder.theme)).not.toContain("Fraunces");

  const theme = await proposalTheme(t.ctx, look, "poster");
  if (!theme.ok) throw new Error(theme.error);
  expect(theme.value.colors.background).toBe("#f5efe4");
  expect(theme.value.typography.googleFonts?.some((g) => g.startsWith("Fraunces"))).toBe(true);
  expect((await proposalTheme(t.ctx, look, "nope")).ok).toBe(false);
});

test("a Look sketchbook's mock stands in its main page, and its palette and type poster carry no copy", async () => {
  const look = await lookSketchbook();
  const mock = await generateSketchbook(t.ctx, cloud(), look, { kind: "mock", count: 1 });
  expect(mock.ok).toBe(true);
  expect(String(requests[0]?.prompt)).toContain("design of its main page for Trailhead");
  const { sketchbook } = (await readSketchbook(t.root, look)) ?? {};
  const direction = sketchbook?.directions[0] as SketchbookDirection;
  const brief = { ...BRIEF, content: "UNIQUE-COPY-LINE" };
  for (const k of ["palette", "typeposter"]) {
    const prompt = kindPrompt(k, brief, direction, { fromBoard: false, subject: "look" });
    expect(prompt).not.toContain("UNIQUE-COPY-LINE");
    expect(kindPrompt(k, brief, direction, { fromBoard: false })).toContain("UNIQUE-COPY-LINE");
  }
});

// --- References and nudges --------------------------------------------------

/** A PNG `w`×`h`, as a browser screenshot would be. */
const png = (w: number, h: number) => Png.sync.write(new Png({ width: w, height: h }));

test("a reference comes from an upload, an asset or a URL, and the sweep keeps its image", async () => {
  const shoot = referenceCapture.shoot;
  const shot: string[] = [];
  referenceCapture.shoot = (async (opts: { url: string }) => {
    shot.push(opts.url);
    return { png: png(1200, 6000), finalUrl: opts.url, authWall: false, pageError: null };
  }) as unknown as typeof referenceCapture.shoot;
  try {
    await mkdir(join(t.root, "assets"), { recursive: true });
    await writeFile(join(t.root, "assets/shot.png"), png(40, 30));
    const r = await updateSketchbook(t.ctx, id, {
      references: [
        { data: `data:image/png;base64,${png(20, 10).toString("base64")}`, note: "its colour" },
        { path: "assets/shot.png" },
        { url: "https://example.com/pricing", note: "the big serif headlines" },
      ],
    });
    if (!r.ok) throw new Error(refusal(r));
    expect(shot).toEqual(["https://example.com/pricing"]);
    expect(r.value.references.map((x) => [x.id, x.path, x.url, x.note])).toEqual([
      ["ref", `assets/sketchbook/${id}/refs/ref.png`, undefined, "its colour"],
      ["shot", `assets/sketchbook/${id}/refs/shot.png`, undefined, ""],
      [
        "example-com-pricing",
        `assets/sketchbook/${id}/refs/example-com-pricing.png`,
        "https://example.com/pricing",
        "the big serif headlines",
      ],
    ]);
    // A long page is cut to its top, twice as tall as wide, and scaled to 1024 wide.
    const page = Png.sync.read(
      await readFile(join(t.root, `assets/sketchbook/${id}/refs/example-com-pricing.png`)),
    );
    expect([page.width, page.height]).toEqual([1024, 2048]);

    // Not an image, and a page that can't be screenshotted, are said plainly.
    const text = await updateSketchbook(t.ctx, id, {
      references: [
        { data: `data:image/png;base64,${Buffer.from("hello world!").toString("base64")}` },
      ],
    });
    expect(refusal(text)).toContain("isn't a PNG");
    referenceCapture.shoot = (async () => {
      const e = new Error("Chromium is not installed");
      e.name = "BrowserMissingError";
      throw e;
    }) as unknown as typeof referenceCapture.shoot;
    const noBrowser = await updateSketchbook(t.ctx, id, {
      references: [{ url: "https://example.org/" }],
    });
    expect(refusal(noBrowser)).toContain("velloo browser install");

    // Noted and removed by id; a removed one's image goes, the rest stay.
    const noted = await updateSketchbook(t.ctx, id, {
      references: [
        { id: "shot", note: "the spacing" },
        { id: "ref", remove: true },
      ],
    });
    if (!noted.ok) throw new Error(refusal(noted));
    expect(noted.value.references.map((x) => [x.id, x.note])).toEqual([
      ["shot", "the spacing"],
      ["example-com-pricing", "the big serif headlines"],
    ]);
    const files = await readdir(join(t.root, `assets/sketchbook/${id}/refs`));
    expect(files.sort()).toEqual(["example-com-pricing.png", "shot.png"]);
  } finally {
    referenceCapture.shoot = shoot;
  }
});

test("a direction's references go to the model after its mood board, said for what to take", async () => {
  listsKinds = true;
  await mkdir(join(t.root, "assets"), { recursive: true });
  await writeFile(join(t.root, "assets/a.png"), png(20, 10));
  await updateSketchbook(t.ctx, id, {
    brief: BRIEF,
    references: [{ path: "assets/a.png", note: "the dark palette" }],
  });
  const bad = await updateSketchbook(t.ctx, id, {
    directions: [
      { id: "poster", title: "Park poster", description: "Posters", references: ["nope"] },
    ],
  });
  expect(refusal(bad)).toContain('no reference "nope"');
  await updateSketchbook(t.ctx, id, {
    directions: [{ id: "poster", title: "Park poster", description: "Posters", references: ["a"] }],
  });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  expect(requests[0]?.reference).toHaveLength(1);
  expect(String(requests[0]?.prompt)).toContain(
    "The first attached image shows a site the person likes: take from it the dark palette, not its content, copy or layout.",
  );
  requests = [];
  await generateSketchbook(t.ctx, cloud(), id, { kind: "palette" });
  expect(requests[0]?.reference).toHaveLength(2);
  expect(String(requests[0]?.prompt)).toContain("The second attached image shows a site");
  const { sketchbook } = await read();
  const palette = of(sketchbook.directions[0], "palette")[0];
  expect(palette?.fromBoard).toBe(`assets/sketchbook/${id}/poster/board-1.png`);
  expect(palette?.sentWith).toEqual([`assets/sketchbook/${id}/refs/a.png`]);
});

test("a mood board is revised like a mock: bolder, beside the one it revises", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 1) });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  const board = `assets/sketchbook/${id}/poster/board-1.png`;
  requests = [];
  const r = await generateSketchbook(t.ctx, cloud(), id, {
    kind: "moodboard",
    revise: { image: board, instruction: REVISION_NUDGES.bolder },
  });
  if (!r.ok) throw new Error(refusal(r));
  expect(requests).toHaveLength(1);
  expect(requests[0]?.reference).toHaveLength(1);
  expect(String(requests[0]?.prompt)).toContain("Revise the attached mood board for Trailhead");
  expect(String(requests[0]?.prompt)).toContain("Change: Make it bolder");
  const { sketchbook } = await read();
  expect(of(sketchbook.directions[0], "moodboard").map((b) => b.revisedFrom)).toEqual([
    undefined,
    board,
  ]);
});

test("two draws at once on one direction get names of their own, never one in flight", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 1) });
  let release = () => {};
  gate = new Promise((r) => {
    release = r;
  });
  const first = generateSketchbook(t.ctx, cloud(), id, { kind: "mock", count: 2 });
  while (requests.length < 2) await Bun.sleep(5);
  const second = generateSketchbook(t.ctx, cloud(), id, { kind: "mock", count: 1 });
  while (requests.length < 3) await Bun.sleep(5);
  release();
  const [a, b] = await Promise.all([first, second]);
  if (!a.ok || !b.ok) throw new Error("a draw failed");
  const paths = [...a.value.made, ...b.value.made].map((m) => m.path);
  expect(new Set(paths).size).toBe(3);
  expect((await read()).sketchbook.directions[0]?.images.map((i) => i.path).sort()).toEqual(
    [...paths].sort(),
  );
});

test("an image a Look kept after its sketchbook let it go is never drawn over", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 1) });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  const board = `assets/sketchbook/${id}/poster/board-1.png`;
  const look = await lookFromSketchbook(t.ctx, { sketchbook: id, direction: "poster" });
  if (!look.ok) throw new Error(JSON.stringify(look.error));
  const kept = await readFile(join(t.root, board));
  await removeSketchbookImage(t.ctx, id, board);
  jpeg = true;
  const r = await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  if (!r.ok) throw new Error(refusal(r));
  expect(r.value.made.map((m) => m.path)).toEqual([`assets/sketchbook/${id}/poster/board-2.jpg`]);
  expect(await readFile(join(t.root, board))).toEqual(kept);
});

test("a reference never takes the file of one a Look kept", async () => {
  await mkdir(join(t.root, `assets/sketchbook/${id}/refs`), { recursive: true });
  await writeFile(join(t.root, `assets/sketchbook/${id}/refs/ref.png`), png(4, 4));
  const r = await updateSketchbook(t.ctx, id, {
    references: [{ data: `data:image/png;base64,${png(20, 10).toString("base64")}` }],
  });
  if (!r.ok) throw new Error(refusal(r));
  expect(r.value.references.map((x) => [x.id, x.path])).toEqual([
    ["ref", `assets/sketchbook/${id}/refs/ref-2.png`],
  ]);
  expect(
    Png.sync.read(await readFile(join(t.root, `assets/sketchbook/${id}/refs/ref.png`))).width,
  ).toBe(4);
});

test("deleting a sketchbook mid-draw sends nothing more, and what lands is thrown away", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 1) });
  let release = () => {};
  gate = new Promise((r) => {
    release = r;
  });
  const run = generateSketchbook(t.ctx, cloud(), id, { kind: "mock", count: 6 });
  while (requests.length < 3) await Bun.sleep(5);
  const deleted = await deleteSketchbook(t.ctx, id);
  expect(deleted.ok).toBe(true);
  release();
  const r = await run;
  if (!r.ok) throw new Error(refusal(r));
  // The three the model already had were charged; the three queued never went.
  expect(requests).toHaveLength(3);
  expect(r.value.made).toEqual([]);
  expect((await sketchbookState(t.root, id)) ?? null).toBeNull();
  for (let i = 0; i < 50; i++) {
    if (!(await stat(join(t.root, `assets/sketchbook/${id}`)).catch(() => null))) break;
    await Bun.sleep(10);
  }
  expect(await stat(join(t.root, `assets/sketchbook/${id}`)).catch(() => null)).toBeNull();
});

test("a retry refused before drawing keeps its failure, to retry again", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 1) });
  refuse = () => true;
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  const [failure] = (await sketchbookState(t.root, id))?.failures ?? [];
  if (!failure) throw new Error("no failure");
  const r = await retrySketchbookFailure(t.ctx, undefined, id, failure.id);
  expect(r.ok).toBe(false);
  expect((await sketchbookState(t.root, id))?.failures.map((f) => f.id)).toEqual([failure.id]);
});

test("a direction kept onto a theme that already exists says its tokens weren't applied", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 1) });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  const first = await lookFromSketchbook(t.ctx, { sketchbook: id, direction: "poster" });
  if (!first.ok) throw new Error(JSON.stringify(first.error));
  expect(first.value.proposalSkipped).toBe(false);
  await updateSketchbook(t.ctx, id, {
    directions: [
      { id: "poster", proposal: { tokens: { "colors.primary": "#c2410c" }, fonts: [] } },
    ],
  });
  const again = await lookFromSketchbook(
    t.ctx,
    { sketchbook: id, direction: "poster" },
    first.value.name,
  );
  if (!again.ok) throw new Error(JSON.stringify(again.error));
  expect(again.value.created).toBe(false);
  expect(again.value.proposalSkipped).toBe(true);
});

test("two Retries of one failure at once draw it once", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 1) });
  refuse = () => true;
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  const [failure] = (await sketchbookState(t.root, id))?.failures ?? [];
  if (!failure) throw new Error("no failure");
  refuse = null;
  requests = [];
  const [a, b] = await Promise.all([
    retrySketchbookFailure(t.ctx, cloud(), id, failure.id),
    retrySketchbookFailure(t.ctx, cloud(), id, failure.id),
  ]);
  expect([a.ok, b.ok].sort()).toEqual([false, true]);
  expect(requests).toHaveLength(1);
});

test("a sketchbook deleted while a draw is still being checked is never drawn for", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 1) });
  let release = () => {};
  kindsGate = new Promise((r) => {
    release = r;
  });
  const run = generateSketchbook(t.ctx, cloud(), id, { kind: "mock", count: 3 });
  await Bun.sleep(20);
  expect((await deleteSketchbook(t.ctx, id)).ok).toBe(true);
  release();
  const r = await run;
  expect(r.ok).toBe(false);
  expect(requests).toHaveLength(0);
});

test("a removed image's name is never given to a new one", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 1) });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  const first = `assets/sketchbook/${id}/poster/board-1.png`;
  await removeSketchbookImage(t.ctx, id, first);
  // The file is gone (no Look shows it), but a comment may still name the path.
  expect(await stat(join(t.root, first)).catch(() => null)).toBeNull();
  const r = await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  if (!r.ok) throw new Error(refusal(r));
  expect(r.value.made.map((m) => m.path)).toEqual([`assets/sketchbook/${id}/poster/board-2.png`]);
  expect((await read()).sketchbook.retired).toEqual([first]);
});

test("a removed direction's image names are retired with it", async () => {
  await updateSketchbook(t.ctx, id, { brief: BRIEF, directions: DIRECTIONS.slice(0, 1) });
  await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  await updateSketchbook(t.ctx, id, { removeDirections: ["poster"] });
  await updateSketchbook(t.ctx, id, { directions: DIRECTIONS.slice(0, 1) });
  const r = await generateSketchbook(t.ctx, cloud(), id, { kind: "moodboard" });
  if (!r.ok) throw new Error(refusal(r));
  expect(r.value.made.map((m) => m.path)).toEqual([`assets/sketchbook/${id}/poster/board-2.png`]);
});

test("the page picker keeps the first file per route before counting its 80 routes", async () => {
  const router = createSketchbookRouter(
    () => t.ctx,
    undefined,
    async () => [
      { routePath: "/", file: "web/index.html" },
      { routePath: "/", file: "admin/index.html" },
      ...Array.from({ length: 80 }, (_, i) => ({ routePath: `/p${i}`, file: "router.tsx" })),
    ],
  );
  const response = await router.request("/pages");
  const { pages } = SketchbookPagesSchema.parse(await response.json());
  const routes = pages.filter((p) => p.kind === "route");
  expect(routes).toHaveLength(80);
  expect(routes[0]?.page.file).toBe("web/index.html");
  expect(routes[1]?.page.route).toBe("/p0");
  expect(routes.at(-1)?.page.route).toBe("/p78");
});

test("an unparseable sketchbook says so through the state route", async () => {
  await Bun.write(join(t.root, "sketchbooks", `${id}.json`), "{ not json");
  const router = createSketchbookRouter(() => t.ctx, cloud());
  const response = await router.request(`/state?id=${id}`);
  expect(response.status).toBe(200);
  const state = SketchbookStateSchema.parse(await response.json());
  expect(state.problem).toBe(`sketchbooks/${id}.json isn't valid JSON; fix or delete the file.`);
});

test("a sketchbook that isn't there is not found, whether read, changed, built or deleted", async () => {
  const router = createSketchbookRouter(() => t.ctx, cloud());
  const post = (path: string, body: object) =>
    router.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  expect((await router.request("/state?id=gone")).status).toBe(404);
  const updated = await post("/update", { id: "gone", brief: BRIEF });
  expect(updated.status).toBe(404);
  expect(await updated.text()).toContain('There\'s no sketchbook \\"gone\\"');
  expect(
    (await post("/build", { id: "gone", generateImages: false, instructions: "" })).status,
  ).toBe(404);
  expect((await post("/delete", { id: "gone" })).status).toBe(404);
  expect((await post("/stop", { id: "gone" })).status).toBe(404);
  expect((await post("/retry", { id: "gone", failure: "f1" })).status).toBe(404);
  expect((await post("/dismiss-failure", { id: "gone", failure: "f1" })).status).toBe(404);
  const idle = await post("/stop", { id });
  expect(idle.status).toBe(200);
  expect(await idle.json()).toEqual({ stopped: 0 });
});
