import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CloudAuth } from "../../../cloud.ts";
import { removeScreen } from "../../../mutations/api/screens.ts";
import {
  generateSketchbook,
  holdCredits,
  listSketchbooks,
  readSketchbook,
  settleCredits,
  updateSketchbook,
} from "../../../sketchbook/sketchbook.ts";
import {
  designBoard,
  designScreen,
  type TestContext,
  testContext,
} from "../../../testing/design-folder.ts";
import { registerGenerateTools } from "../generate.ts";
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
function signIn(answer?: (n: number) => Response | Promise<Response>, { listsModels = true } = {}) {
  const drawn: Record<string, unknown>[] = [];
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/v1/assets/models") {
        if (!listsModels) return Response.json({ error: "not_found" }, { status: 404 });
        return Response.json({
          models: [model("sketch", 30), model("study", 50), model("grand", 200, true)],
          defaults: { moodboard: "sketch", mock: "study" },
          unlocked: false,
        });
      }
      if (req.method === "GET") {
        const asset = { ...kindOf("photo", "16:9"), group: "asset", priceMicros: 30_000 };
        return Response.json({
          intents: [kindOf("moodboard", "3:2"), kindOf("mock", "9:16"), asset],
        });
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
  registerSketchbookTools(mcp, t.ctx, cloud, { canvasUrl: "http://127.0.0.1:7399" });
  registerGenerateTools(mcp, t.ctx, cloud ?? { url: "" });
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
  // The stop comes with the start: an agent told only how to write one wrote the directions too.
  expect(String(body.next)).toContain("Don't propose directions until they ask");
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
  t = await testContext({ screens: { one: designScreen("one"), two: designScreen("two") } });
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

  // The last screen asked for, recorded: what is left is to tell them, not to design it again.
  const record = (screen: string) =>
    call("update_sketchbook", { outputs: [{ screen, direction: "poster" }] });
  expect(String((await record("one")).body.next)).toContain("Design 2 screens");
  expect(String((await record("two")).body.next)).toStartWith("Every screen asked for is recorded");

  const unknown = await call("build_sketchbook", { directions: ["nope"] });
  expect(unknown.isError).toBe(true);
  expect(unknown.text).toContain('\\"poster\\", \\"ledger\\"');
});

test("what the person says in the chat is recorded, and the next step follows it", async () => {
  t = await testContext();
  const start = await call("update_sketchbook", { brief: BRIEF });
  expect(String(start.body.next)).toContain("They can answer here instead");
  expect(String(start.body.next)).toContain("agentDecides: { maxCredits }");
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

test("a cloud that lists no models still draws, at its kinds' prices", async () => {
  t = await testContext();
  signIn(undefined, { listsModels: false });
  await call("update_sketchbook", { brief: BRIEF });
  const { body } = await call("get_sketchbook");
  expect(body.cannotDraw).toBeUndefined();
  expect(body.kinds).toMatchObject([{ kind: "moodboard", credits: 20 }, { kind: "mock" }]);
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

/** A whole proposal, so a direction asks for nothing more before it is chosen. */
const WHOLE = {
  ...PROPOSED,
  proposal: {
    tokens: Object.fromEntries(
      ["colors", "colorsDark"].flatMap((scheme) =>
        [
          ["background", "#FFFFFF"],
          ["foreground", "#111111"],
          ["primary.DEFAULT", "#111111"],
          ["primary.foreground", "#FFFFFF"],
          ["card", "#FFFFFF"],
          ["muted", "#FFFFFF"],
          ["border", "#CCCCCC"],
        ].map(([role, value]) => [`${scheme}.${role}`, value as string]),
      ),
    ),
    fonts: [],
  },
};

describe("when the person says you decide", () => {
  const spent = async () =>
    (await readSketchbook(t.root, (await listSketchbooks(t.root))[0]?.id ?? ""))?.sketchbook
      .agentDecides?.spentMicros;

  test("every step goes on to the next instead of stopping, through to the report", async () => {
    t = await testContext({
      screens: { home: designScreen("home") },
      boards: { main: designBoard("main", ["home"]) },
    });
    const start = await call("update_sketchbook", { agentDecides: { maxCredits: 0 } });
    expect(String(start.body.next)).toContain("The person asked you to decide");
    expect(String(start.body.next)).not.toContain("then stop");
    const brief = await call("update_sketchbook", { brief: BRIEF });
    expect(String(brief.body.next)).toContain("Propose two directions");
    const proposed = await call("update_sketchbook", { directions: [WHOLE] });
    expect(String(proposed.body.next)).toContain("build_sketchbook { directions");
    expect(String(proposed.body.next)).not.toMatch(/\bstop, tell\b|and wait/);
    // The cap is the permission: one recorded beside it would outlive the run.
    expect(String(proposed.body.next)).not.toContain("generateImages:");
    const built = await call("build_sketchbook", { directions: ["poster"] });
    expect(String(built.body.next)).toContain("No credits are left to draw with");
    expect(String(built.body.next)).toContain("Design a screen from the direction");
    const done = await call("update_sketchbook", {
      outputs: [{ screen: "home", direction: "poster" }],
    });
    expect(String(done.body.next)).toContain("agentDecides: null");
    const ended = await call("update_sketchbook", { agentDecides: null });
    // Over, not to be designed again; and the cap's permission ended with it.
    expect(String(ended.body.next)).toContain("Every screen asked for is recorded");
    expect(String(ended.body.next)).toContain("Ask before drawing any more images");
  });

  test("a screen thrown away isn't one it built, and gives its place to the real one", async () => {
    t = await testContext({
      screens: { home: designScreen("home"), scratch: designScreen("scratch") },
      boards: { main: designBoard("main", ["home"]) },
    });
    await call("update_sketchbook", { brief: BRIEF, directions: [WHOLE] });
    await call("update_sketchbook", { agentDecides: { maxCredits: 0 } });
    await call("build_sketchbook", { directions: ["poster"] });
    const recorded = await call("update_sketchbook", {
      outputs: [{ screen: "scratch", direction: "poster" }],
    });
    expect(String(recorded.body.next)).toContain("Every screen is designed");
    await removeScreen(t.ctx, { screenId: "scratch" });
    const { body } = await call("get_sketchbook");
    expect((body.sketchbook as { outputs: unknown[] }).outputs).toEqual([]);
    expect(String(body.next)).toContain("Design a screen from the direction");
    expect(String(body.next)).not.toContain("scratch");
  });

  test("a draw past the cap is refused before anything is sent, and the rest still fits", async () => {
    t = await testContext();
    const drawn = signIn();
    await call("update_sketchbook", {
      brief: BRIEF,
      directions: [PROPOSED, { ...PROPOSED, id: "ledger", title: "Ledger" }],
      agentDecides: { maxCredits: 50 },
    });
    const over = await call("generate_sketchbook", { kind: "moodboard" });
    expect(over.isError).toBe(true);
    expect(over.text).toContain("would cost 60 credits and 50 credits of the 50 credits");
    expect(drawn).toHaveLength(0);
    const one = await call("generate_sketchbook", { kind: "moodboard", directions: ["poster"] });
    expect(one.isError).toBe(false);
    expect(String(one.body.toLook)).toContain("inline: [");
    expect(await spent()).toBe(30_000);
    const { body } = await call("get_sketchbook");
    expect((body.sketchbook as Record<string, unknown>).agentDecides).toEqual({
      maxCredits: 50,
      creditsLeft: 20,
    });
  });

  test("two draws at once can't both take the last credits", async () => {
    t = await testContext();
    const drawn = signIn();
    await call("update_sketchbook", {
      brief: BRIEF,
      directions: [PROPOSED],
      agentDecides: { maxCredits: 50 },
    });
    const both = await Promise.all([
      call("generate_sketchbook", { kind: "moodboard" }),
      call("generate_sketchbook", { kind: "moodboard" }),
    ]);
    expect(both.filter((r) => r.isError)).toHaveLength(1);
    expect(drawn).toHaveLength(1);
  });

  test("an image that failed unpaid gives its credits back; one that may be paid doesn't", async () => {
    t = await testContext();
    signIn((n) =>
      n === 1
        ? Response.json({ error: "refused", message: "the model refused" }, { status: 502 })
        : new Response("<html>bad gateway</html>", { status: 502 }),
    );
    await call("update_sketchbook", {
      brief: BRIEF,
      directions: [PROPOSED],
      agentDecides: { maxCredits: 100 },
    });
    await call("generate_sketchbook", { kind: "moodboard" });
    expect(await spent()).toBe(0);
    await call("generate_sketchbook", { kind: "moodboard" });
    expect(await spent()).toBe(30_000);
  });

  test("nothing is held once the choices are taken back, or at a price nobody said", async () => {
    t = await testContext();
    signIn();
    const { body } = await call("update_sketchbook", {
      brief: BRIEF,
      directions: [PROPOSED],
      agentDecides: { maxCredits: 100 },
    });
    const id = String(body.id);
    const unpriced = await holdCredits(t.ctx, id, undefined);
    expect(unpriced).toMatchObject({ ok: false });
    expect(JSON.stringify(unpriced)).toContain("didn't say what this image costs");
    expect(await spent()).toBe(0);
    await call("update_sketchbook", { agentDecides: null });
    const late = await holdCredits(t.ctx, id, 30_000);
    expect(JSON.stringify(late)).toContain("took the choices back");
    await settleCredits(t.ctx, id, 30_000, 0);
    expect((await readSketchbook(t.root, id))?.sketchbook.agentDecides).toBeNull();
  });

  test("art for its screens comes out of the same cap; art for another board doesn't", async () => {
    t = await testContext({
      screens: { home: designScreen("home") },
      boards: { main: designBoard("main", ["home"]) },
    });
    const drawn = signIn();
    await call("update_sketchbook", {
      brief: BRIEF,
      directions: [PROPOSED],
      agentDecides: { maxCredits: 30 },
    });
    const { body } = await call("build_sketchbook");
    const board = (body.boards as Record<string, string>).poster;
    const art = (boardId?: string) =>
      call("generate_asset", { prompt: "A pine ridge", intent: "photo", boardId });
    expect((await art(board)).isError).toBe(false);
    expect(await spent()).toBe(30_000);
    const over = await art();
    expect(over.isError).toBe(true);
    expect(over.text).toContain("Only the person raises the cap");
    expect(drawn).toHaveLength(1);
    expect((await art("main")).isError).toBe(false);
    expect(await spent()).toBe(30_000);
  });

  test("the person's own draw doesn't count, and a new cap keeps what was spent", async () => {
    t = await testContext();
    signIn();
    const { body } = await call("update_sketchbook", {
      brief: BRIEF,
      directions: [PROPOSED],
      agentDecides: { maxCredits: 30 },
    });
    await call("generate_sketchbook", { kind: "moodboard" });
    // As the canvas draws.
    const own = await generateSketchbook(t.ctx, cloud, String(body.id), { kind: "mock" });
    expect(own.ok).toBe(true);
    expect(await spent()).toBe(30_000);
    await call("update_sketchbook", { agentDecides: { maxCredits: 100 } });
    expect(await spent()).toBe(30_000);
    const ended = await call("update_sketchbook", { agentDecides: null });
    expect(String(ended.body.next)).not.toContain("asked you to decide");
  });
});
