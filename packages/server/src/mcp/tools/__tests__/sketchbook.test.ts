import { afterEach, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CloudAuth } from "../../../cloud.ts";
import { listSketchbooks, updateSketchbook } from "../../../sketchbook/sketchbook.ts";
import { type TestContext, testContext } from "../../../testing/design-folder.ts";
import type { McpResult } from "../result.ts";
import { registerSketchbookTools } from "../sketchbook.ts";

/** The sketchbook tools as an agent calls them: every answer ends with what to do next. */

type ToolHandler = (args: Record<string, unknown>, extra: unknown) => Promise<McpResult>;

let t: TestContext;
let cloud: CloudAuth | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => {
  cloud = undefined;
  await server?.stop(true);
  server = undefined;
  await t?.cleanup();
});

const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const kindOf = (intent: string, aspect: string) => ({
  intent,
  group: "sketchbook",
  label: intent,
  summary: intent,
  priceMicros: 20_000,
  output: "image",
  aspects: [aspect],
  defaultAspect: aspect,
  reference: "optional",
});
const model = (id: string, credits: number, locked = false) => ({
  id,
  label: id,
  summary: id,
  tier: locked ? "pro" : "starter",
  intents: ["moodboard", "mock"],
  priceMicros: credits * 1000,
  locked,
});

/** A cloud that draws at 30 credits a mood board and 50 a mock. */
function signIn(answer?: (n: number) => Response | Promise<Response>) {
  const drawn: Record<string, unknown>[] = [];
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/v1/assets/models") {
        return Response.json({
          models: [model("sketch", 30), model("study", 50), model("grand", 200, true)],
          defaults: { moodboard: "sketch", mock: "study" },
          unlocked: false,
        });
      }
      if (req.method === "GET") {
        return Response.json({ intents: [kindOf("moodboard", "3:2"), kindOf("mock", "9:16")] });
      }
      const body = (await req.json()) as Record<string, unknown>;
      drawn.push(body);
      if (answer) return answer(drawn.length);
      return Response.json({
        id: `g${drawn.length}`,
        intent: body.intent,
        model: body.model ?? "sketch",
        chargedMicros: body.intent === "mock" ? 50_000 : 30_000,
        balanceMicros: 900_000,
        assets: [{ kind: "image", dataUrl: `data:image/png;base64,${PNG_1X1}` }],
      });
    },
  });
  cloud = { url: `http://localhost:${server.port}`, token: "vlk_test" };
  return drawn;
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const mcp = new McpServer({ name: "test", version: "0.0.0" });
  registerSketchbookTools(mcp, t.ctx, cloud, "http://127.0.0.1:7399");
  const tools = (mcp as unknown as { _registeredTools: Record<string, { handler: ToolHandler }> })
    ._registeredTools;
  const result = await (tools[name] as { handler: ToolHandler }).handler(args, {});
  const first = result.content[0];
  const text = first?.type === "text" ? first.text : "{}";
  return {
    result,
    text,
    isError: result.isError === true,
    // Some errors are plain text rather than JSON.
    body: (text.startsWith("{") ? JSON.parse(text) : {}) as Record<string, unknown>,
  };
}

const BRIEF = {
  origin: "existing" as const,
  product: "Trailhead, a hiking trip planner",
  page: "the landing page",
  content: "Hero: Plan less, hike more.",
  notes: "",
};

test("with none yet, the agent is told how one starts", async () => {
  t = await testContext();
  const { body } = await call("get_sketchbook");
  expect(body.sketchbook).toBeNull();
  expect(String(body.next)).toContain("There's no sketchbook yet");
});

test("a fresh sketchbook tells the agent to ask for the page and write the brief", async () => {
  t = await testContext();
  await call("update_sketchbook", { origin: "existing" });
  const { body } = await call("get_sketchbook");
  expect(String(body.next)).toContain("Ask the person which page");
  expect(String(body.next)).toContain("update_sketchbook { brief: { origin");
});

test("the page picked on the canvas is what the agent is told to read", async () => {
  t = await testContext();
  await call("update_sketchbook", {
    origin: "existing",
    page: { label: "/pricing", route: "/pricing", file: "app/pricing/page.tsx" },
  });
  const { body } = await call("get_sketchbook");
  expect(String(body.next)).toContain(
    "The person picked the page to redesign: /pricing (route /pricing, served from app/pricing/page.tsx)",
  );
});

test("something new is asked about, not read", async () => {
  t = await testContext();
  await call("update_sketchbook", { origin: "new" });
  const { body } = await call("get_sketchbook");
  expect(String(body.next)).toContain("starting something new");
});

test("writing directions answers with the canvas to send the person to", async () => {
  t = await testContext();
  const { body } = await call("update_sketchbook", {
    brief: BRIEF,
    directions: [{ id: "poster", title: "Park poster", description: "Screen-printed posters" }],
  });
  expect(body.stage).toBe("directions");
  expect(String(body.next)).toContain("http://127.0.0.1:7399/?view=sketchbook");
});

const PROPOSED = {
  id: "poster",
  title: "Park poster",
  description: "Screen-printed posters",
  proposal: { tokens: { "colors.primary.DEFAULT": "#1B5E52" }, fonts: [] },
};

test("moving the stage to screens doesn't claim a Look and a board nobody made", async () => {
  t = await testContext();
  await call("update_sketchbook", { brief: BRIEF, directions: [PROPOSED] });
  const { body } = await call("update_sketchbook", { stage: "screens" });
  expect(String(body.next)).toContain("has no board to design on yet, so compose nothing");
  expect(String(body.next)).toContain("build_sketchbook");
  expect(String(body.next)).not.toContain("already its board's Look");
});

test("build_sketchbook makes the named direction's Look and board, and sets the rest aside", async () => {
  t = await testContext();
  await call("update_sketchbook", {
    brief: BRIEF,
    directions: [PROPOSED, { ...PROPOSED, id: "ledger", title: "Ledger" }],
  });
  const { body } = await call("build_sketchbook", {
    directions: ["poster"],
    count: 2,
    generateImages: false,
  });
  const boards = body.boards as Record<string, string>;
  const looks = body.looks as Record<string, string>;
  expect(Object.keys(boards)).toEqual(["poster"]);
  expect(t.ctx.folder.boards.get(boards.poster as string)?.theme).toBe(looks.poster);
  expect(t.ctx.folder.themes.get(looks.poster as string)?.colors.primary).toMatchObject({
    DEFAULT: "#1B5E52",
  });
  expect(String(body.next)).toContain("Design 2 screens from the direction");
  expect(String(body.next)).toContain(`"Park poster" on board ${boards.poster}`);
  // Again makes nothing new, and what the person said the first time holds.
  const again = await call("build_sketchbook");
  expect(again.body.boards).toEqual(boards);
  expect(String(again.body.next)).toContain("declined paid images");

  const unknown = await call("build_sketchbook", { directions: ["nope"] });
  expect(unknown.isError).toBe(true);
  expect(unknown.text).toContain('\\"poster\\", \\"ledger\\"');
});

test("what the person says in the chat is recorded, and the next step follows it", async () => {
  t = await testContext();
  const start = await call("update_sketchbook", { brief: BRIEF });
  expect(String(start.body.next)).toContain("They can answer here instead");
  const { body } = await call("update_sketchbook", {
    directionCount: 3,
    scope: "custom",
    changes: "A bolder hero",
    stage: "directions",
  });
  expect(String(body.next)).toStartWith("Propose three directions");
  expect(String(body.next)).toContain('The person said what to change: "A bolder hero"');
});

test("another sketchbook starts beside the first, and a refused start leaves none behind", async () => {
  t = await testContext();
  const first = await call("update_sketchbook", { brief: BRIEF });
  const second = await call("update_sketchbook", { new: true, subject: "look" });
  expect(second.body.id).not.toBe(first.body.id);
  expect(await listSketchbooks(t.root)).toHaveLength(2);
  const both = await call("update_sketchbook", { new: true, id: first.body.id });
  expect(both.isError).toBe(true);
  // A page's brief has to name the page.
  const refused = await call("update_sketchbook", { new: true, brief: { ...BRIEF, page: "" } });
  expect(refused.isError).toBe(true);
  expect(await listSketchbooks(t.root)).toHaveLength(2);
});

test("get_sketchbook says what an image costs, on the person's model, before one is drawn", async () => {
  t = await testContext();
  signIn();
  await call("update_sketchbook", { brief: BRIEF, models: { moodboard: "study" } });
  const { body } = await call("get_sketchbook");
  expect(body.kinds).toMatchObject([
    { kind: "moodboard", credits: 50 },
    { kind: "mock", credits: 50 },
  ]);
  expect(body.models).toBeUndefined();
  expect(body.cannotDraw).toBeUndefined();
  const listed = await call("get_sketchbook", { models: true });
  expect(listed.body.models).toContainEqual({
    id: "grand",
    label: "grand",
    credits: 200,
    kinds: ["moodboard", "mock"],
    locked: "needs a first credit purchase",
  });
  cloud = undefined;
  expect(String((await call("get_sketchbook")).body.cannotDraw)).toContain("velloo login");
});

test("the screens step says whether paid images were allowed", async () => {
  t = await testContext();
  await call("update_sketchbook", { brief: BRIEF, directions: [PROPOSED] });
  expect(String((await call("build_sketchbook")).body.next)).toContain("Ask before drawing");
  await call("update_sketchbook", { generateImages: true });
  expect(String((await call("get_sketchbook")).body.next)).toContain("allowed paid images");
  await call("update_sketchbook", { generateImages: false });
  expect(String((await call("get_sketchbook")).body.next)).toContain("declined paid images");
});

test("images come with their file on disk, and can be inlined", async () => {
  t = await testContext();
  const made = await call("update_sketchbook", {
    brief: BRIEF,
    directions: [{ id: "poster", title: "Park poster", description: "Screen-printed posters" }],
  });
  const fileOf = join(t.root, "sketchbooks", `${String(made.body.id)}.json`);
  // Record a board as a generation would have.
  await mkdir(join(t.root, "assets/sketchbook/poster"), { recursive: true });
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  await writeFile(join(t.root, "assets/sketchbook/poster/board-1.png"), png);
  const file = JSON.parse(await Bun.file(fileOf).text());
  file.directions[0].images = [
    {
      kind: "moodboard",
      path: "assets/sketchbook/poster/board-1.png",
      model: "velloo-sketch",
      prompt: "p",
      createdAt: "2026-11-10T00:00:00Z",
    },
  ];
  await writeFile(fileOf, JSON.stringify(file));
  const { body, result } = await call("get_sketchbook", {
    inline: ["assets/sketchbook/poster/board-1.png"],
  });
  const sketchbook = body.sketchbook as { directions: { images: { file: string }[] }[] };
  expect(sketchbook.directions[0]?.images[0]?.file).toBe(
    join(t.root, "assets/sketchbook/poster/board-1.png"),
  );
  expect(result.content[1]).toMatchObject({ type: "image", mimeType: "image/png" });
  const bad = await call("get_sketchbook", { inline: ["assets/elsewhere.png"] });
  expect(bad.isError).toBe(true);
});

test("generating without a cloud says how to get one, before anything is spent", async () => {
  t = await testContext();
  await call("update_sketchbook", {
    brief: BRIEF,
    directions: [{ id: "poster", title: "Park poster", description: "Screen-printed posters" }],
  });
  const { isError, body } = await call("generate_sketchbook", { kind: "moodboard" });
  expect(isError).toBe(true);
  expect(JSON.stringify(body)).toContain("velloo login");
});

test("a kept look's own pairs under AA aren't the agent's to fix; its others still are", async () => {
  // The app's own primary pair is under AA, as dine-dash's is (3.8:1).
  t = await testContext({
    theme: { colors: { primary: { DEFAULT: "#E4572E", foreground: "#FBF8F3" } } } as never,
  });
  await call("update_sketchbook", { brief: BRIEF });
  const id = (await listSketchbooks(t.ctx.folder.root))[0]?.id as string;
  const roles = ["background", "foreground", "card", "muted", "border"];
  const proposal = (primary: string) => ({
    tokens: {
      ...Object.fromEntries(
        ["colors", "colorsDark"].flatMap((s) =>
          roles.map((r) => [`${s}.${r}`, r === "foreground" ? "#111111" : "#FFFFFF"]),
        ),
      ),
      "colors.primary.DEFAULT": primary,
      "colors.primary.foreground": "#FBF8F3",
      "colorsDark.primary.DEFAULT": primary,
      "colorsDark.primary.foreground": "#FBF8F3",
    },
    fonts: [],
  });
  const write = async () =>
    (
      await call("update_sketchbook", {
        id,
        directions: [
          {
            id: "ledger",
            title: "Ledger",
            description: "Figures first",
            layout: "A table of stats",
            proposal: proposal("#E4572E"),
          },
        ],
      })
    ).body;
  const underAA = (body: Record<string, unknown>) =>
    ((body.directions as { underAA?: { pair: string }[] }[])[0]?.underAA ?? []).map((p) => p.pair);

  // With the look open, the app's pair is the agent's to fix.
  const open = await write();
  expect(underAA(open).length).toBeGreaterThan(0);
  expect(String(open.next)).toContain("Fix the pairs under AA");

  // Layout only: the same proposal copies the app's own pair, as asked.
  await updateSketchbook(t.ctx, id, { scope: "layout" });
  const kept = await write();
  expect(underAA(kept).filter((p) => /primary/i.test(p))).toEqual([]);
  expect(String(kept.next)).not.toContain("Fix the pairs under AA");
  expect(String((await call("get_sketchbook", { id })).body.next)).not.toContain(
    "Fix the pairs under AA",
  );
});

test("with a custom change, a proposal that moves the Look's other colours is told which", async () => {
  t = await testContext({
    theme: { colors: { primary: { DEFAULT: "#E4572E", foreground: "#FBF8F3" } } } as never,
  });
  await call("update_sketchbook", { brief: BRIEF });
  const id = (await listSketchbooks(t.ctx.folder.root))[0]?.id as string;
  await updateSketchbook(t.ctx, id, { scope: "custom", changes: "A full-bleed photo hero." });
  const write = async (primary: string) =>
    (
      await call("update_sketchbook", {
        id,
        directions: [
          {
            id: "hero",
            title: "Hero",
            description: "A photo leads",
            layout: "Photo hero, then stats",
            proposal: { tokens: { "colors.primary.DEFAULT": primary }, fonts: [] },
          },
        ],
      })
    ).body;
  const kept = await write("#e4572e");
  expect(JSON.stringify(kept.warnings ?? [])).not.toContain("changes");
  const moved = await write("#1B5E52");
  expect(JSON.stringify(moved.warnings)).toContain("colors.primary.DEFAULT");
  expect(JSON.stringify(moved.warnings)).toContain("A full-bleed photo hero.");
});

test("a broken sketchbook file is reported, not shown as empty", async () => {
  t = await testContext();
  const { body } = await call("update_sketchbook", { origin: "new" });
  await writeFile(join(t.root, "sketchbooks", `${body.id}.json`), "{ not json");
  const read = await call("get_sketchbook", { id: body.id });
  expect(read.isError).toBe(true);
  expect(read.text).toContain("isn't valid JSON; fix or delete the file.");
});
