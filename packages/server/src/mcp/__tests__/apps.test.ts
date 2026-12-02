import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CommentThreadView } from "@velloo/schema";
import { withActor } from "../../activity.ts";
import type { CreateLocalCommentInput, LocalCommentsService } from "../../local-comments.ts";
import type { MutationContext } from "../../mutations/index.ts";
import { designBoard, designScreen, testContext } from "../../testing/design-folder.ts";
import { clientRendersApps, SCREEN_VIEW_URI, threadsOnFrame } from "../apps.ts";
import { buildMcpServer } from "../server.ts";

const UI = { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } };

function initialize(capabilities: object) {
  return { jsonrpc: "2.0", id: 0, method: "initialize", params: { capabilities } };
}

async function session(
  ctx: MutationContext,
  rendersApps: boolean,
  browser: string | null = "/stand-in/chrome-headless-shell",
) {
  const created: CreateLocalCommentInput[] = [];
  // Registration and these handlers never touch the stylesheet build or the
  // bundlers; only a render would.
  const stub = <T>(value: object = {}): T => value as T;
  const comments = stub<LocalCommentsService>({
    countOpenSync: () => 0,
    create: async (input: CreateLocalCommentInput) => {
      created.push(input);
      return { id: "thread-1" };
    },
  });
  const mcp = buildMcpServer(ctx, {
    jit: stub(),
    bundler: stub(),
    canvasBundler: stub(),
    comments,
    assetOrigin: "http://127.0.0.1:7395/",
    surface: { mode: "guided" },
    rendersApps,
    findBrowser: async () => browser,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "apps-host", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), mcp.connect(serverTransport)]);
  return { client, created };
}

const ARCHIVED = "2026-11-01T00:00:00.000Z";

async function folder() {
  return testContext({
    label: "mcp-apps",
    screens: {
      home: designScreen("home", {
        tree: {
          $ref: "Card",
          children: [
            { $ref: "Heading", $id: "title", props: { children: "Welcome back" } },
            { $ref: "Button", props: { children: "Go" } },
          ],
        },
      } as never),
      filed: designScreen("filed"),
      loose: designScreen("loose"),
    },
    // The archived board comes first, so a pick that forgot it would land there.
    boards: {
      attic: designBoard("attic", ["home", "filed"], { archivedAt: ARCHIVED }),
      main: designBoard("main", ["home"]),
    },
  });
}

// The view's tools are called by the host on the agent's connection.
const call = (client: Client, name: string, args: Record<string, unknown>) =>
  withActor({ source: "mcp" }, () => client.callTool({ name, arguments: args }));
const errorKind = (result: unknown) =>
  JSON.parse((result as { content: { text: string }[] }).content[0]?.text ?? "{}").kind;

describe("clientRendersApps", () => {
  test("reads the extension from initialize, alone or in a batch", () => {
    expect(clientRendersApps(initialize({ extensions: UI }))).toBe(true);
    expect(
      clientRendersApps([{ jsonrpc: "2.0", method: "ping" }, initialize({ extensions: UI })]),
    ).toBe(true);
  });

  test("is false without the extension or without the app MIME type", () => {
    expect(clientRendersApps(initialize({}))).toBe(false);
    expect(
      clientRendersApps(
        initialize({ extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html"] } } }),
      ),
    ).toBe(false);
    expect(clientRendersApps({ jsonrpc: "2.0", id: 1, method: "tools/list" })).toBe(false);
  });
});

describe("the inline screen view", () => {
  test("is not offered to a client that cannot draw it", async () => {
    const { ctx } = await folder();
    const { client } = await session(ctx, false);
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).not.toContain("show_screen");
    expect(names).not.toContain("screen_view_render");
  });

  test("links show_screen to the view and keeps the view's own tools from the model", async () => {
    const { ctx } = await folder();
    const { client } = await session(ctx, true);
    const tools = new Map((await client.listTools()).tools.map((tool) => [tool.name, tool]));
    expect(tools.get("show_screen")?._meta).toEqual({
      ui: { resourceUri: SCREEN_VIEW_URI },
      "ui/resourceUri": SCREEN_VIEW_URI,
    });
    for (const name of ["screen_view_render", "screen_view_comment"]) {
      expect(tools.get(name)?._meta).toEqual({ ui: { visibility: ["app"] } });
    }
  });

  test("serves a view that declares no network access", async () => {
    const { ctx } = await folder();
    const { client } = await session(ctx, true);
    const [content] = (await client.readResource({ uri: SCREEN_VIEW_URI })).contents;
    expect(content?.mimeType).toBe("text/html;profile=mcp-app");
    expect(content?._meta).toEqual({ ui: { prefersBorder: true } });
    expect((content as { text: string }).text).toContain('"ui/initialize"');
  });

  test("show_screen picks a live frame and links the canvas to it", async () => {
    const { ctx } = await folder();
    const { client } = await session(ctx, true);
    const shown = await call(client, "show_screen", { screenId: "home" });
    expect(shown.structuredContent).toEqual({
      screenId: "home",
      name: "Home",
      boardId: "main",
      frameId: "frame-home",
      canvasUrl: "http://127.0.0.1:7395/?board=main&screen=home&frame=frame-home",
    });
    expect((shown.content as { text: string }[])[0]?.text).toContain(
      "http://127.0.0.1:7395/?board=main&screen=home&frame=frame-home",
    );
    const missing = await call(client, "show_screen", { screenId: "nope" });
    expect(missing.isError).toBe(true);
  });

  test("show_screen asks for the browser install before opening a view that can't draw", async () => {
    const { ctx } = await folder();
    const { client } = await session(ctx, true, null);
    const shown = await call(client, "show_screen", { screenId: "home" });
    expect(shown.isError).toBe(true);
    expect((shown.content as { text: string }[])[0]?.text).toContain("velloo browser install");
  });

  test("refuses a frame on an archived board, and says why", async () => {
    const { ctx } = await folder();
    const { client } = await session(ctx, true);
    const named = await call(client, "show_screen", { screenId: "home", boardId: "attic" });
    const onlyArchived = await call(client, "show_screen", { screenId: "filed" });
    expect(errorKind(named)).toBe("BoardArchived");
    expect(errorKind(onlyArchived)).toBe("BoardArchived");
  });

  test("a comment from the view anchors to its frame the way the canvas does", async () => {
    const { ctx } = await folder();
    const { client, created } = await session(ctx, true);
    const bounds = { x: 10, y: 20, w: 300, h: 40 };
    const at = { screenId: "home", boardId: "main", frameId: "frame-home", bounds };
    const byId = await call(client, "screen_view_comment", { ...at, path: "0", body: "Tighter" });
    await call(client, "screen_view_comment", { ...at, path: "1", body: "Bigger" });
    expect(byId.structuredContent).toEqual({ threadId: "thread-1" });
    const anchor = {
      kind: "node" as const,
      boardId: "main",
      frameId: "frame-home",
      screenId: "home",
      bounds,
    } as const;
    expect(created).toEqual([
      {
        boardId: "main",
        body: "Tighter",
        anchor: {
          ...anchor,
          locator: "@title",
          fingerprint: { ref: "Heading", text: "Welcome back" },
        },
      },
      {
        boardId: "main",
        body: "Bigger",
        anchor: { ...anchor, locator: [1], fingerprint: { ref: "Button", text: "Go" } },
      },
    ]);
  });

  test("refuses a comment it cannot anchor", async () => {
    const { ctx } = await folder();
    const { client, created } = await session(ctx, true);
    const bounds = { x: 0, y: 0, w: 1, h: 1 };
    const home = { screenId: "home", boardId: "main", frameId: "frame-home", bounds, body: "Hi" };
    const offBoard = await call(client, "screen_view_comment", {
      ...home,
      screenId: "loose",
      path: "",
    });
    const archived = await call(client, "screen_view_comment", {
      ...home,
      boardId: "attic",
      path: "0",
    });
    const badPath = await call(client, "screen_view_comment", { ...home, path: "a.b" });
    const gone = await call(client, "screen_view_comment", { ...home, path: "7" });
    const badBounds = await call(client, "screen_view_comment", {
      ...home,
      path: "0",
      bounds: { x: 0, y: 0, w: -1, h: 1 },
    });
    for (const result of [offBoard, archived, badPath, gone, badBounds]) {
      expect(result.isError).toBe(true);
    }
    expect(errorKind(archived)).toBe("BoardArchived");
    expect(created).toEqual([]);
  });
});

describe("threadsOnFrame", () => {
  const thread = (id: string, frameId: string, createdAt: string, status = "open") =>
    ({
      id,
      status,
      createdAt,
      messages: [{ body: id }],
      anchor: {
        kind: "node",
        boardId: "main",
        frameId,
        screenId: "home",
        locator: [0],
        bounds: { x: 1, y: 2, w: 3, h: 4 },
      },
    }) as unknown as CommentThreadView;

  test("keeps the frame's open threads, oldest first, so a pin keeps its number", () => {
    const threads = [
      thread("newer", "desktop", "2026-11-02T00:00:00.000Z"),
      thread("mobile", "phone", "2026-11-01T00:00:00.000Z"),
      thread("older", "desktop", "2026-11-01T00:00:00.000Z"),
      thread("done", "desktop", "2026-10-01T00:00:00.000Z", "resolved"),
    ];
    expect(threadsOnFrame(threads, "main", "desktop").map((t) => t.id)).toEqual(["older", "newer"]);
  });
});
