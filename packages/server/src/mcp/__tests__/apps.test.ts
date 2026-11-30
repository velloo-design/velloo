import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CreateLocalCommentInput, LocalCommentsService } from "../../local-comments.ts";
import type { MutationContext } from "../../mutations/index.ts";
import { designBoard, designScreen, testContext } from "../../testing/design-folder.ts";
import { clientRendersApps, SCREEN_VIEW_URI } from "../apps.ts";
import { buildMcpServer } from "../server.ts";

const UI = { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } };

function initialize(capabilities: object) {
  return { jsonrpc: "2.0", id: 0, method: "initialize", params: { capabilities } };
}

async function session(ctx: MutationContext, rendersApps: boolean) {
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
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "apps-host", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), mcp.connect(serverTransport)]);
  return { client, created };
}

async function folder() {
  return testContext({
    label: "mcp-apps",
    screens: { home: designScreen("home"), loose: designScreen("loose") },
    boards: { main: designBoard("main", ["home"]) },
  });
}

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

  test("show_screen names the frame and links the canvas to it", async () => {
    const { ctx } = await folder();
    const { client } = await session(ctx, true);
    const shown = await client.callTool({ name: "show_screen", arguments: { screenId: "home" } });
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
    const missing = await client.callTool({ name: "show_screen", arguments: { screenId: "nope" } });
    expect(missing.isError).toBe(true);
  });

  test("a comment from the view is a node thread on that frame", async () => {
    const { ctx } = await folder();
    const { client, created } = await session(ctx, true);
    const bounds = { x: 10, y: 20, w: 300, h: 40 };
    const result = await client.callTool({
      name: "screen_view_comment",
      arguments: { screenId: "home", path: "1.0", bounds, body: "Tighter, please" },
    });
    expect(result.structuredContent).toEqual({ threadId: "thread-1" });
    expect(created).toEqual([
      {
        boardId: "main",
        body: "Tighter, please",
        anchor: {
          kind: "node",
          boardId: "main",
          frameId: "frame-home",
          screenId: "home",
          locator: [1, 0],
          bounds,
        },
      },
    ]);
  });

  test("refuses a comment it cannot anchor", async () => {
    const { ctx } = await folder();
    const { client, created } = await session(ctx, true);
    const bounds = { x: 0, y: 0, w: 1, h: 1 };
    const offBoard = await client.callTool({
      name: "screen_view_comment",
      arguments: { screenId: "loose", path: "", bounds, body: "Hi" },
    });
    const badPath = await client.callTool({
      name: "screen_view_comment",
      arguments: { screenId: "home", path: "a.b", bounds, body: "Hi" },
    });
    expect(offBoard.isError).toBe(true);
    expect(badPath.isError).toBe(true);
    expect(created).toEqual([]);
  });
});
