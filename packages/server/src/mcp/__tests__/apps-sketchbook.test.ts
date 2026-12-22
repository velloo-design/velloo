import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { withActor } from "../../activity.ts";
import type { CloudAuth } from "../../cloud.ts";
import type { LocalCommentsService } from "../../local-comments.ts";
import { sketchbookChatFor } from "../../sketchbook/chat.ts";
import {
  createSketchbook,
  readSketchbook,
  sketchbookState,
  updateSketchbook,
} from "../../sketchbook/sketchbook.ts";
import { type TestContext, testContext } from "../../testing/design-folder.ts";
import { SKETCHBOOK_VIEW_URI } from "../apps-sketchbook.ts";
import { buildMcpServer } from "../server.ts";

/** `show_sketchbook` and the app-only tools its view works through. */

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

let t: TestContext;
let server: ReturnType<typeof Bun.serve> | undefined;
/** What the stub cloud charges for a mood board, in credits. */
let price = 30;
let drawn = 0;
let gate: Promise<void> | null = null;
let refuse = false;

afterEach(async () => {
  gate = null;
  refuse = false;
  await server?.stop(true);
  server = undefined;
  await t.cleanup();
});

function cloud({ custom = false } = {}): CloudAuth {
  price = 30;
  drawn = 0;
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/v1/assets/models") {
        const model = {
          id: "sketch",
          label: "Sketch",
          summary: "",
          tier: "starter",
          intents: ["moodboard", "custom"],
          priceMicros: price * 1000,
          locked: false,
        };
        return Response.json({
          models: [model],
          defaults: { moodboard: "sketch", custom: "sketch" },
          unlocked: false,
        });
      }
      if (req.method === "GET") {
        const kind = (intent: string) => ({
          intent,
          group: "sketchbook",
          summary: intent,
          priceMicros: price * 1000,
          output: "image",
          aspects: ["3:2"],
          defaultAspect: "3:2",
          reference: "optional",
        });
        return Response.json({ intents: custom ? [kind("moodboard"), kind("custom")] : [] });
      }
      drawn++;
      if (gate) await gate;
      if (refuse) {
        return Response.json({ error: "refused", message: "the model refused" }, { status: 502 });
      }
      return Response.json({
        id: `g${drawn}`,
        intent: "moodboard",
        model: "sketch",
        chargedMicros: price * 1000,
        balanceMicros: 900_000,
        assets: [{ kind: "image", dataUrl: `data:image/png;base64,${PNG}` }],
      });
    },
  });
  return { url: `http://localhost:${server.port}`, token: "vlk_test" };
}

const DIRECTION = {
  id: "poster",
  title: "Park poster",
  description: "Screen-printed posters",
  proposal: { tokens: { "colors.primary.DEFAULT": "#1B5E52" }, fonts: [] },
};

async function open(auth?: CloudAuth, rendersApps = true) {
  t = await testContext({ label: "apps-sketchbook" });
  const made = await createSketchbook(t.ctx);
  if (!made.ok) throw new Error("no sketchbook");
  const { id } = made.value;
  await updateSketchbook(t.ctx, id, {
    brief: {
      origin: "new",
      product: "Trailhead",
      page: "Home",
      content: "Hike more.",
      notes: "",
    },
  });
  const session = await connect(auth, rendersApps);
  return {
    id,
    ...session,
    act: (action: Record<string, unknown>) => session.call("sketchbook_view_act", { id, action }),
    file: async () => (await readSketchbook(t.root, id))?.sketchbook,
  };
}

/** Another MCP session on the design `open` made, as Claude Desktop holds for its views. */
async function connect(auth?: CloudAuth, rendersApps = true) {
  const stub = <T>(value: object = {}): T => value as T;
  const mcp = buildMcpServer(t.ctx, {
    jit: stub(),
    bundler: stub(),
    canvasBundler: stub(),
    comments: stub<LocalCommentsService>({ countOpenSync: () => 0 }),
    assetOrigin: "http://127.0.0.1:7395/",
    cloud: auth,
    surface: { mode: "guided" },
    rendersApps,
    findBrowser: async () => "/stand-in/chrome-headless-shell",
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "apps-host", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), mcp.connect(serverTransport)]);
  const call = async (name: string, args: Record<string, unknown>, chatId?: string) => {
    const r = await withActor({ source: "mcp" }, () =>
      client.callTool({
        name,
        arguments: args,
        ...(chatId ? { _meta: { "openai/session": chatId } } : {}),
      }),
    );
    return {
      isError: r.isError === true,
      text: (r.content as { text: string }[])[0]?.text ?? "",
      data: (r.structuredContent ?? {}) as Record<string, unknown>,
    };
  };
  return { client, call };
}

describe("the inline sketchbook view", () => {
  test("is linked to show_sketchbook, its own tools kept from the model", async () => {
    const { client, call, id } = await open();
    const tools = new Map((await client.listTools()).tools.map((tool) => [tool.name, tool]));
    expect(tools.get("show_sketchbook")?._meta).toMatchObject({
      ui: { resourceUri: SKETCHBOOK_VIEW_URI },
    });
    for (const name of ["sketchbook_view_state", "sketchbook_view_image", "sketchbook_view_act"]) {
      expect(tools.get(name)?._meta).toEqual({ ui: { visibility: ["app"] } });
    }
    const shown = await call("show_sketchbook", {});
    expect(shown.data).toEqual({ id, name: "Home" });
    expect(shown.text).toContain(`http://127.0.0.1:7395/?view=sketchbook&sb=${id}`);
    const [content] = (await client.readResource({ uri: SKETCHBOOK_VIEW_URI })).contents;
    expect(content?.mimeType).toBe("text/html;profile=mcp-app");
  });

  test("only the originating chat can bind or claim, even on a shared MCP session", async () => {
    const { call, client } = await open();
    const create = {
      operation: "update_sketchbook",
      arguments: { new: true, name: "Original chat" },
    };
    const made = await call("call_velloo", create, "chat-a");
    const { id } = JSON.parse(made.text) as { id: string };
    expect((await readSketchbook(t.root, id))?.sketchbook.startedInChat).toBe(true);

    expect((await call("show_sketchbook", { id }, "chat-b")).data.chatKey).toBeUndefined();
    expect((await call("show_sketchbook", { id })).data.chatKey).toBeUndefined();
    const replaced = (await call("show_sketchbook", { id }, "chat-a")).data.chatKey;
    expect(typeof replaced).toBe("string");
    // Shown again (the first view may be gone), only the newest view claims.
    const { chatKey } = (await call("show_sketchbook", { id }, "chat-a")).data;
    expect(typeof chatKey).toBe("string");
    expect(chatKey).not.toBe(replaced);

    const state = { id, chatKey };
    const relay = sketchbookChatFor(t.folder);
    await call("sketchbook_view_state", { id, chatKey: replaced }, "chat-a");
    expect(await relay.send(id, "Only an old view polled")).toEqual({ status: "unavailable" });
    await call("sketchbook_view_state", state, "chat-b");
    await call("sketchbook_view_state", state);
    expect(await relay.send(id, "Before the originating view is live")).toEqual({
      status: "unavailable",
    });

    const poll = (args: Record<string, unknown> = {}) =>
      call("sketchbook_view_state", { ...state, ...args }, "chat-a");
    await poll();
    const delivery = relay.send(id, "Propose two directions.");
    expect(await relay.send(id, "Another click")).toEqual({ status: "busy" });
    expect((await call("sketchbook_view_state", state, "chat-b")).data.chatRequest).toBeUndefined();
    expect((await call("sketchbook_view_state", state)).data.chatRequest).toBeUndefined();
    expect((await poll({ chatKey: crypto.randomUUID() })).data.chatRequest).toBeUndefined();
    const request = (await poll()).data.chatRequest as { id: string; text: string };
    expect(request.text).toBe("Propose two directions.");
    expect((await poll()).data.chatRequest).toBeUndefined();
    const chatReceipt = { id: request.id, delivered: true };
    await call("sketchbook_view_state", { ...state, chatReceipt }, "chat-b");
    expect(await relay.send(id, "Receipt from the wrong chat")).toEqual({ status: "busy" });
    await poll({ chatReceipt });
    expect(await delivery).toEqual({ status: "sent" });

    const next = relay.send(id, "Revise the first direction.");
    expect((await poll({ chatReceipt })).data.chatRequest).toBeUndefined();
    expect((await poll()).data.chatRequest).toMatchObject({ text: "Revise the first direction." });
    await client.close();
    expect(await next).toEqual({ status: "unconfirmed" });
    expect(await relay.send(id, "After closing the chat")).toEqual({ status: "unavailable" });
  });

  test("a host that names no conversation reaches its view over another MCP session", async () => {
    const { call } = await open();
    const made = await call("call_velloo", {
      operation: "update_sketchbook",
      arguments: { new: true },
    });
    const { id } = JSON.parse(made.text) as { id: string };
    expect((await readSketchbook(t.root, id))?.sketchbook.startedInChat).toBe(true);
    // A named conversation didn't start it, so it can't take it over.
    expect((await call("show_sketchbook", { id }, "chat-a")).data.chatKey).toBeUndefined();
    const relay = sketchbookChatFor(t.folder);
    expect(await relay.send(id, "Before any view")).toEqual({ status: "unavailable" });

    const { chatKey } = (await call("show_sketchbook", { id })).data;
    expect(typeof chatKey).toBe("string");
    const views = await connect();
    const poll = (args: Record<string, unknown> = {}) =>
      views.call("sketchbook_view_state", { id, chatKey, ...args });
    await poll();
    const delivery = relay.send(id, "Propose two directions.");
    const request = (await poll()).data.chatRequest as { id: string; text: string };
    expect(request.text).toBe("Propose two directions.");
    await poll({ chatReceipt: { id: request.id, delivered: true } });
    expect(await delivery).toEqual({ status: "sent" });
  });

  test("a request the chat refuses waits in its view for a press, until sent or taken back", async () => {
    const { call } = await open();
    const made = await createSketchbook(t.ctx, { startedInChat: true });
    if (!made.ok) throw new Error("no sketchbook");
    const { id } = made.value;
    const { chatKey } = (await call("show_sketchbook", { id })).data;
    const poll = async (args = {}) =>
      (await call("sketchbook_view_state", { id, chatKey, ...args })).data.chatRequest as
        | { id: string; text: string; press?: boolean }
        | undefined;
    await poll();
    const relay = sketchbookChatFor(t.folder);
    const refused = async (text: string) => {
      const sending = relay.send(id, text);
      const asked = await poll();
      if (!asked) throw new Error("nothing asked");
      await poll({ chatReceipt: { id: asked.id, delivered: false } });
      expect(await sending).toEqual({ status: "press", request: asked.id });
      return asked.id;
    };
    const first = await refused("Propose two.");
    expect(await poll()).toMatchObject({ id: first, text: "Propose two.", press: true });
    expect(relay.check(id, first).status).toBe("press");

    // Asked again, the newer request takes its place.
    const second = await refused("Propose three.");
    expect(relay.check(id, first).status).toBe("unavailable");
    await poll({ chatReceipt: { id: second, delivered: true } });
    expect(await poll()).toBeUndefined();
    expect(relay.check(id, second).status).toBe("sent");

    const third = await refused("Propose one.");
    relay.withdraw(id, third);
    expect(await poll()).toBeUndefined();
    expect(relay.check(id, third).status).toBe("unavailable");

    // Shown again, the button is on the new view, and the old one is told to stop asking.
    const fourth = await refused("Propose four.");
    const again = (await call("show_sketchbook", { id })).data.chatKey;
    expect((await call("sketchbook_view_state", { id, chatKey })).data.chatGone).toBe(true);
    const latest = async (args = {}) =>
      (await call("sketchbook_view_state", { id, chatKey: again, ...args })).data;
    expect(await latest()).toMatchObject({ chatRequest: { id: fourth, press: true } });
    expect(relay.check(id, fourth).status).toBe("press");
    await latest({ chatReceipt: { id: fourth, delivered: true } });
    expect(relay.check(id, fourth).status).toBe("sent");
    const after = await latest();
    expect(after.chatRequest).toBeUndefined();
    expect(after.chatGone).toBeUndefined();
  });

  test("next sends the person to it only where it can be drawn", async () => {
    const next = async (session: Awaited<ReturnType<typeof open>>) =>
      (await session.call("read_velloo", { operation: "get_sketchbook", arguments: {} })).text;
    const here = await open();
    expect(await next(here)).toContain("show_sketchbook { id:");
    // Proposing is the agent's own work: there is nothing to show them yet.
    await updateSketchbook(t.ctx, here.id, { stage: "directions" });
    expect(await next(here)).not.toContain("show_sketchbook");
    await t.cleanup();
    const elsewhere = await open(undefined, false);
    expect(await next(elsewhere)).not.toContain("show_sketchbook");
  });

  test("takes the envelope the other tools take, as an object or as text", async () => {
    const { call, id } = await open();
    for (const args of [{ arguments: { id } }, { arguments: JSON.stringify({ id }) }]) {
      expect((await call("show_sketchbook", args)).data).toMatchObject({ id });
    }
    // Anything else is still the tool's own to refuse.
    expect((await call("show_sketchbook", { arguments: { id }, more: 1 })).isError).toBe(true);
  });

  test("a sketchbook under way is named where an agent looks for work, until it is done", async () => {
    const { call, id } = await open();
    const listed = async (operation: string) =>
      JSON.parse((await call("read_velloo", { operation, arguments: {} })).text);
    expect((await listed("list_boards")).sketchbooks).toEqual([
      { id, name: "Home", stage: "brief" },
    ]);
    expect((await listed("list_screens")).sketchbooksNote).toContain("get_sketchbook { id }");
    await updateSketchbook(t.ctx, id, { stage: "screens" });
    expect((await listed("list_boards")).sketchbooks).toBeUndefined();
  });

  test("the guides list themselves when none is named", async () => {
    const { call } = await open();
    const { text, isError } = await call("read_velloo", { operation: "get_guide", arguments: {} });
    expect(isError).toBe(false);
    expect(text).toContain("velloo://guide/sketchbook — ");
  });

  test("the state is sent once, then only when it changes", async () => {
    const { id, call } = await open();
    const first = await call("sketchbook_view_state", { id });
    expect(first.data).toMatchObject({ id, stage: "brief", directions: [], draws: [] });
    expect(String(first.data.cannotDraw)).toContain("velloo login");
    const since = first.data.version;
    expect((await call("sketchbook_view_state", { id, since })).data).toEqual({
      version: since,
      unchanged: true,
    });
    await updateSketchbook(t.ctx, id, { directions: [DIRECTION] });
    const changed = await call("sketchbook_view_state", { id, since });
    expect(changed.data.directions).toMatchObject([{ id: "poster", kept: true, ready: true }]);
  });

  test("each choice lands in the sketchbook as the canvas writes it", async () => {
    const { id, act, file } = await open();
    await act({ do: "propose", count: 3, scope: "all" });
    expect(await file()).toMatchObject({ directionCount: 3, stage: "directions" });
    await updateSketchbook(t.ctx, id, {
      directions: [DIRECTION, { ...DIRECTION, id: "ledger", title: "Ledger" }],
    });
    await act({ do: "keep", direction: "ledger", keep: false });
    const built = await act({ do: "build", count: 2, generateImages: false });
    expect(built.data).toMatchObject({ stage: "screens", designing: 2 });
    const after = await file();
    expect(Object.keys(after?.buildBoards ?? {})).toEqual(["poster"]);
    expect(after?.generateImages).toBe(false);
    // Kept again, at whatever step it was set aside.
    await act({ do: "keep", direction: "ledger", keep: true });
    expect((await file())?.directions[1]).toMatchObject({ picked: true, toDesign: true });
    await act({ do: "decide", maxCredits: 40 });
    expect((await file())?.agentDecides).toEqual({ maxCredits: 40, spentMicros: 0 });
    await act({ do: "take-over" });
    expect((await file())?.agentDecides).toBeNull();
  });

  test("a draw answers once it is under way, and lands in the state when it is done", async () => {
    let finish = () => {};
    const auth = cloud();
    gate = new Promise((resolve) => {
      finish = resolve;
    });
    const { id, act, call } = await open(auth);
    await updateSketchbook(t.ctx, id, { directions: [DIRECTION] });
    const before = await call("sketchbook_view_state", { id });
    expect(before.data.draws).toEqual([
      { kind: "moodboard", label: "Mood board", images: 1, credits: 30, directions: ["poster"] },
    ]);
    const going = await act({ do: "draw", kind: "moodboard", credits: 30 });
    expect(going.data.pending).toMatchObject([{ direction: "poster", count: 1 }]);
    finish();
    while ((await sketchbookState(t.root, id))?.pending.length) await Bun.sleep(5);
    const done = await call("sketchbook_view_state", { id });
    expect(done.data.directions).toMatchObject([{ images: [{ kind: "moodboard", redraw: 30 }] }]);
  });

  test("Draw covers the directions the cards show as kept, whichever step set one aside", async () => {
    const { id, call } = await open(cloud());
    await updateSketchbook(t.ctx, id, {
      directions: [DIRECTION, { ...DIRECTION, id: "ledger", title: "Ledger", toDesign: false }],
    });
    const { data } = await call("sketchbook_view_state", { id });
    expect(data.directions).toMatchObject([{ kept: true }, { id: "ledger", kept: false }]);
    expect(data.draws).toMatchObject([{ images: 1, credits: 30, directions: ["poster"] }]);
  });

  test("a custom image is offered only when the person has said what it shows", async () => {
    const { id, call } = await open(cloud({ custom: true }));
    await updateSketchbook(t.ctx, id, { directions: [DIRECTION] });
    const kinds = async () =>
      ((await call("sketchbook_view_state", { id })).data.draws as { kind: string }[]).map(
        (d) => d.kind,
      );
    expect(await kinds()).toEqual(["moodboard"]);
    await updateSketchbook(t.ctx, id, { inspiration: { kinds: [], custom: "a tent at night" } });
    expect(await kinds()).toEqual(["moodboard", "custom"]);
  });

  test("a price that moved since the person saw it draws nothing", async () => {
    const { id, act } = await open(cloud());
    await updateSketchbook(t.ctx, id, { directions: [DIRECTION] });
    price = 45;
    const stale = await act({ do: "draw", kind: "moodboard", credits: 30 });
    expect(stale.isError).toBe(true);
    expect(stale.text).toContain("now costs 45 credits");
    expect(drawn).toBe(0);
  });

  test("a failed image is drawn again at its price, or dismissed", async () => {
    const { id, act, call } = await open(cloud());
    await updateSketchbook(t.ctx, id, { directions: [DIRECTION] });
    const settled = async () => {
      while ((await sketchbookState(t.root, id))?.pending.length) await Bun.sleep(5);
      return (await call("sketchbook_view_state", { id })).data;
    };
    refuse = true;
    await act({ do: "draw", kind: "moodboard", credits: 30 });
    const [first] = (await settled()).failures as { id: string }[];
    expect(first).toMatchObject({ direction: "poster", label: "Mood board", credits: 30 });
    // At another price it stays, and nothing is sent.
    price = 45;
    expect((await act({ do: "retry", failure: first?.id, credits: 30 })).isError).toBe(true);
    expect(drawn).toBe(1);

    refuse = false;
    expect((await act({ do: "retry", failure: first?.id, credits: 45 })).isError).toBe(false);
    expect(await settled()).toMatchObject({
      failures: [],
      directions: [{ images: [{ kind: "moodboard" }] }],
    });
    expect((await act({ do: "retry", failure: first?.id, credits: 45 })).text).toContain(
      "already drawn again",
    );

    refuse = true;
    await act({ do: "draw", kind: "moodboard", credits: 45 });
    const [second] = (await settled()).failures as { id: string }[];
    await act({ do: "dismiss", failure: second?.id });
    expect((await settled()).failures).toEqual([]);
  });

  test("a redraw with a change lands beside the image it started from", async () => {
    const { id, act, file } = await open(cloud());
    await updateSketchbook(t.ctx, id, { directions: [DIRECTION] });
    const settled = async () => {
      while ((await sketchbookState(t.root, id))?.pending.length) await Bun.sleep(5);
      return (await file())?.directions[0]?.images ?? [];
    };
    await act({ do: "draw", kind: "moodboard", credits: 30 });
    const [image] = await settled();
    const revise = { image: image?.path, instruction: "Warmer" };
    expect((await act({ do: "draw", kind: "moodboard", revise, credits: 30 })).isError).toBe(false);
    expect(await settled()).toMatchObject([{ path: image?.path }, { instruction: "Warmer" }]);
  });

  test("pictures come only from the sketchbook, and a drawn one as it is when it is small", async () => {
    const { id, act, call } = await open(cloud());
    await updateSketchbook(t.ctx, id, { directions: [DIRECTION] });
    await act({ do: "draw", kind: "moodboard", credits: 30 });
    while ((await sketchbookState(t.root, id))?.pending.length) await Bun.sleep(5);
    const path = `assets/sketchbook/${id}/poster/board-1.png`;
    expect((await call("sketchbook_view_image", { id, path })).data).toEqual({
      data: PNG,
      mimeType: "image/png",
    });
    const outside = await call("sketchbook_view_image", { id, path: "../.design/config.json" });
    expect(outside.isError).toBe(true);
  });
});
