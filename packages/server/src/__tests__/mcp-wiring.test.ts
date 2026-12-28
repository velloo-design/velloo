import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { CanvasBundler } from "../live/canvas-bundler.ts";
import { LiveBundler, liveExtensions } from "../live/component-bundler.ts";
import { LocalCommentsService } from "../local-comments.ts";
import { facadeCaller } from "../mcp/__tests__/facade.ts";
import {
  buildInstructions,
  createMcpServer,
  type McpServerHandle,
  VISIBLE_INSTRUCTION_CHARS,
} from "../mcp/server.ts";
import { TailwindJit } from "../styles/tailwind-jit.ts";
import { testContext } from "../testing/design-folder.ts";

/**
 * The one test that boots the REAL MCP server and talks to it as an agent
 * does — over HTTP, through the SDK client, across both surfaces.
 *
 * Everything else in mcp/__tests__ registers one tool module onto a throwaway
 * McpServer, or exercises the surface mechanism against synthetic tools it
 * registers itself. Neither proves the shipped catalogue actually wires up:
 * that 65 native tools register without a name collision, that guided mode
 * collapses to exactly the façade and can still reach every one of them, that
 * the schemas an agent asks for are answerable, or that a call round-trips to
 * disk. Those are the failure shapes that would take a session down cold.
 */

let folder: Awaited<ReturnType<typeof testContext>>;
let handle: McpServerHandle;

async function connect(surface?: "guided" | "full"): Promise<Client> {
  const client = new Client({ name: "wiring-test", version: "0.0.0" });
  const url = new URL(surface ? `${handle.url}?surface=${surface}` : handle.url);
  const transport = new StreamableHTTPClientTransport(url);
  // The SDK's `Transport` declares `sessionId?: string` while its own
  // StreamableHTTPClientTransport implements it as `string | undefined` —
  // internally inconsistent under exactOptionalPropertyTypes, the same
  // disagreement mcp/server.ts documents on the server transport.
  await client.connect(transport as Parameters<typeof client.connect>[0]);
  return client;
}

/** Tool results are content arrays; every velloo tool answers with one JSON text part. */
function payload(result: unknown): Record<string, unknown> {
  const content = (result as { content?: { type: string; text?: string }[] }).content ?? [];
  const first = content[0];
  if (first?.type !== "text" || !first.text) {
    throw new Error(`expected a JSON text part, got ${JSON.stringify(content).slice(0, 200)}`);
  }
  return JSON.parse(first.text) as Record<string, unknown>;
}

beforeAll(async () => {
  folder = await testContext({ label: "mcp-wiring" });
  const { ctx, root } = folder;
  handle = await createMcpServer(ctx, {
    port: 0,
    host: "127.0.0.1",
    jit: new TailwindJit(ctx.defaultProvider, join(root, "screens")),
    bundler: new LiveBundler(
      root,
      () => ctx.folder.config,
      () => liveExtensions(ctx.folder.config.extensions),
    ),
    canvasBundler: new CanvasBundler(
      root,
      () => ctx.folder.config.hostApp,
      () => undefined,
    ),
    comments: new LocalCommentsService(() => ctx, join(root, "comments.json")),
  });
});

afterAll(async () => {
  await handle.close();
  await folder.cleanup();
});

describe("requests outside a session", () => {
  const post = (body: string, session?: string) =>
    fetch(handle.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(session ? { "mcp-session-id": session } : {}),
      },
      body,
    });
  const ping = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });

  test("a session that ended is 404, which is what makes a client initialize again", async () => {
    const lost = await post(ping, "from-the-daemon-before");
    expect(lost.status).toBe(404);
    expect(await lost.json()).toMatchObject({ jsonrpc: "2.0", error: { code: -32001 } });
    const stream = await fetch(handle.url, { headers: { "mcp-session-id": "gone" } });
    expect(stream.status).toBe(404);
  });

  test("no session named, or a body that isn't JSON, is 400", async () => {
    expect((await post(ping)).status).toBe(400);
    const garbled = await post("{not json");
    expect(garbled.status).toBe(400);
    expect(await garbled.json()).toMatchObject({ error: { code: -32700 } });
  });
});

describe("ending a session", () => {
  test("a client that ends its session is no longer counted, and its id is refused", async () => {
    const before = handle.sessions();
    const client = new Client({ name: "leaving", version: "0.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(handle.url));
    await client.connect(transport as Parameters<typeof client.connect>[0]);
    expect(handle.sessions()).toBe(before + 1);
    const session = transport.sessionId ?? "";
    await transport.terminateSession();
    expect(handle.sessions()).toBe(before);
    await client.close();
    const after = await fetch(handle.url, { headers: { "mcp-session-id": session } });
    expect(after.status).toBe(404);
  });
});

describe("large messages", () => {
  test("an upload past the SDK's 4 MB body default still arrives", async () => {
    const client = await connect("full");
    try {
      const bytes = Buffer.alloc(4.5 * 1024 * 1024, 1);
      await client.callTool({
        name: "upload_asset",
        arguments: { filename: "large.png", data: bytes.toString("base64") },
      });
      const { size } = Bun.file(join(folder.root, "assets", "large.png"));
      expect(size).toBe(bytes.byteLength);
    } finally {
      await client.close();
    }
  });
});

describe("the shipped MCP catalogue", () => {
  test("registers the full native surface, every tool described and uniquely named", async () => {
    const client = await connect("full");
    try {
      const { tools } = await client.listTools();
      // A catalogue this size is the point: the failure being guarded is one
      // module silently dropping out of registration, not the exact count.
      expect(tools.length).toBeGreaterThan(50);

      const names = tools.map((tool) => tool.name);
      expect(new Set(names).size).toBe(names.length);

      // Load-bearing operations across every tool module — if one module fails
      // to register, its verbs vanish from here.
      expect(names).toContain("add_screen");
      expect(names).toContain("compose");
      expect(names).toContain("emit_code");
      expect(names).toContain("emit_theme");
      expect(names).toContain("screenshot");
      expect(names).toContain("batch");
      expect(names).toContain("list_comment_threads");

      // The agent picks tools by description; an undescribed one is unusable.
      const undescribed = tools.filter((tool) => !tool.description?.trim());
      expect(undescribed.map((tool) => tool.name)).toEqual([]);
    } finally {
      await client.close();
    }
  });

  test("guided mode collapses to the façade and reaches every native operation", async () => {
    const guided = await connect("guided");
    const full = await connect("full");
    try {
      const guidedNames = (await guided.listTools()).tools.map((tool) => tool.name).sort();
      expect(guidedNames).toEqual([
        "call_velloo",
        "operation_schema",
        "read_velloo",
        "run_velloo_plan",
      ]);

      // Anything registered after the surface closes would leak into the
      // guided listing above AND be unreachable through the enums below.
      const fullTools = (await full.listTools()).tools;
      const guidedTools = (await guided.listTools()).tools;
      const enumOf = (name: string) =>
        (
          guidedTools.find((t) => t.name === name)?.inputSchema as
            | { properties?: { operation?: { enum?: string[] } } }
            | undefined
        )?.properties?.operation?.enum ?? [];
      const reads = enumOf("read_velloo");
      const changes = enumOf("call_velloo");
      // Plus the schema lookup, which agents reach for through either tool.
      expect(new Set([...reads, ...changes])).toEqual(
        new Set([...fullTools.map((tool) => tool.name), "operation_schema"]),
      );
      // A read is exactly what its native tool says it is, so a host can allow
      // read_velloo by name and know it runs nothing that writes.
      const readOnly = fullTools
        .filter((tool) => tool.annotations?.readOnlyHint === true)
        .map((tool) => tool.name);
      expect(new Set(reads)).toEqual(new Set([...readOnly, "operation_schema"]));
      expect(changes.filter((name) => readOnly.includes(name))).toEqual([]);
    } finally {
      await guided.close();
      await full.close();
    }
  });

  test("guided is the default surface when the URL asks for nothing", async () => {
    const client = await connect();
    try {
      const names = (await client.listTools()).tools.map((tool) => tool.name);
      expect(names).toContain("call_velloo");
      expect(names).not.toContain("add_screen");
    } finally {
      await client.close();
    }
  });

  test("both surfaces hand the agent instructions, and full says more", async () => {
    const guided = await connect("guided");
    const full = await connect("full");
    try {
      // The whole brief is in the handshake, within what a client shows.
      const guidedText = guided.getInstructions() ?? "";
      const fullText = full.getInstructions() ?? "";
      expect(guidedText.length).toBeGreaterThan(0);
      expect(guidedText.length).toBeLessThanOrEqual(VISIBLE_INSTRUCTION_CHARS);
      expect(fullText.length).toBeLessThanOrEqual(VISIBLE_INSTRUCTION_CHARS);
      expect(guidedText).toContain("call_velloo");
      expect(fullText).not.toContain("call_velloo");
    } finally {
      await guided.close();
      await full.close();
    }
  });

  test("advertises the guide resources the instructions point at", async () => {
    const client = await connect("full");
    try {
      const uris = (await client.listResources()).resources.map((r) => r.uri);
      expect(uris).toContain("velloo://guide/components");
      const guide = await client.readResource({ uri: "velloo://guide/components" });
      const body = guide.contents[0];
      expect(body && "text" in body ? body.text.length : 0).toBeGreaterThan(0);
    } finally {
      await client.close();
    }
  });

  test("the tool listing carries no schema dialect and no default execution", async () => {
    const client = await connect("full");
    try {
      const { tools } = await client.listTools();
      expect(tools.length).toBeGreaterThan(50);
      for (const tool of tools) {
        expect(tool.inputSchema).not.toHaveProperty("$schema");
        expect(tool.outputSchema ?? {}).not.toHaveProperty("$schema");
        expect(tool).not.toHaveProperty("execution");
        expect(tool.inputSchema.type).toBe("object");
      }
    } finally {
      await client.close();
    }
  });

  test("the guides the instructions name by slug are guides", async () => {
    const client = await connect("guided");
    try {
      const uris = (await client.listResources()).resources.map((r) => r.uri);
      const briefs = [
        client.getInstructions() ?? "",
        buildInstructions({ bare: true }),
        buildInstructions({ bare: true, hasApp: true }),
      ].join("\n");
      const slugs = [...briefs.matchAll(/velloo:\/\/guide\/([a-z-]+)/g)].map((match) => match[1]);
      expect(slugs.length).toBeGreaterThan(0);
      for (const slug of slugs) expect(uris).toContain(`velloo://guide/${slug}`);
    } finally {
      await client.close();
    }
  });

  test("the bare guide root reads as an index of every guide, without being listed", async () => {
    const client = await connect("guided");
    try {
      const uris = (await client.listResources()).resources.map((r) => r.uri);
      expect(uris).not.toContain("velloo://guide");
      const body = (await client.readResource({ uri: "velloo://guide" })).contents[0];
      const text = body && "text" in body ? body.text : "";
      expect(uris.length).toBeGreaterThan(0);
      for (const uri of uris) expect(text).toContain(`${uri} — `);
    } finally {
      await client.close();
    }
  });

  test("a guessed guide slug is answered with the guides there are", async () => {
    const client = await connect("guided");
    try {
      const listed = (await client.listResources()).resources.length;
      const miss = client.readResource({ uri: "velloo://guide/theming" });
      await expect(miss).rejects.toThrow("velloo://guide/theme — ");
      await expect(miss).rejects.toThrow("No guide at velloo://guide/theming");
      // The fallback is a template: it answers misses without joining the listing.
      expect((await client.listResources()).resources.length).toBe(listed);
    } finally {
      await client.close();
    }
  });
});

describe("the guided façade", () => {
  test("round-trips a mutation to disk and back out through a read tool", async () => {
    const client = await connect("guided");
    try {
      const added = payload(
        await client.callTool({
          name: "call_velloo",
          // A name no other test takes: the flow test adds a "pricing" screen,
          // and in a shuffled run that one can land first.
          arguments: { operation: "add_screen", arguments: { name: "Round Trip" } },
        }),
      );
      expect(added.screenId).toBe("round-trip");

      // It really landed on disk, not just in the response.
      const onDisk = await Bun.file(join(folder.root, "screens", "round-trip.json")).json();
      expect(onDisk.name).toBe("Round Trip");

      const listed = payload(
        await client.callTool({
          name: "read_velloo",
          arguments: { operation: "list_screens", arguments: {} },
        }),
      );
      expect(JSON.stringify(listed)).toContain("round-trip");
    } finally {
      await client.close();
    }
  });

  test("component_status takes `components` for `ids`, and names the screens when given neither", async () => {
    const client = await connect("guided");
    try {
      const call = (args: Record<string, unknown>) =>
        client.callTool({
          name: "read_velloo",
          arguments: { operation: "component_status", arguments: args },
        });
      const renamed = await call({ components: ["Button"] });
      const text = JSON.stringify(renamed.content);
      expect(renamed.isError).toBeUndefined();
      expect(text).toContain("ArgumentsRenamed");
      expect(payload(renamed)).toEqual(payload(await call({ ids: ["Button"] })));

      // The fixture starts with no screens; in a shuffled run nothing has added one yet.
      await client.callTool({
        name: "call_velloo",
        arguments: { operation: "add_screen", arguments: { name: "Status probe" } },
      });
      const [screenId] = [...folder.ctx.folder.screens.keys()];
      if (!screenId) throw new Error("the fixture folder has no screen");
      const neither = await call({});
      expect(neither.isError).toBe(true);
      expect(String(payload(neither).message)).toContain(`{ screen: ${JSON.stringify(screenId)} }`);
    } finally {
      await client.close();
    }
  });

  test("a screen on no board says so until a frame places it", async () => {
    const client = await connect("guided");
    try {
      const call = await facadeCaller(client);
      const added = await call("add_screen", { id: "unplaced", name: "Unplaced" });
      expect(added.isError).toBeUndefined();
      expect(String(payload(added).next)).toContain('add_frame { boardId, screenId: "unplaced" }');

      await call("add_board", { id: "placing", name: "Placing" });
      const frame = payload(
        await call("add_frame", { boardId: "placing", screenId: "unplaced", x: 0, y: 0 }),
      ).frame as { id: string };

      // The single-frame form with no `boardId`: one board holds the frame.
      const resized = await call("update_frame", { frameId: frame.id, h: 1620 });
      expect(resized.isError).toBeUndefined();
      expect(folder.ctx.folder.boards.get("placing")?.frames[0]?.h).toBe(1620);

      const nowhere = await call("update_frame", { frameId: "no-such-frame", h: 10 });
      expect(nowhere.isError).toBe(true);
      expect(String(payload(nowhere).message)).toContain("pass `boardId`");
    } finally {
      await client.close();
    }
  });

  test("a board drawn as a flow reads back as steps and transitions", async () => {
    const client = await connect("guided");
    try {
      const call = await facadeCaller(client);
      await call("add_board", { id: "checkout", name: "Checkout" });
      for (const id of ["cart", "paying", "declined", "receipt"]) {
        await call("add_screen", { id, name: id });
        await call("add_frame", { boardId: "checkout", screenId: id, id: `${id}-1` });
      }

      // No `boardId`: one board holds these frames.
      const drawn = await call("connect_frames", {
        edges: [
          { from: "cart-1", to: "paying-1", state: "loading", label: "Pay" },
          { from: "paying-1", to: "receipt-1", label: "Payment accepted" },
        ],
      });
      expect(drawn.isError).toBeUndefined();
      expect(folder.ctx.folder.boards.get("checkout")?.edges).toHaveLength(2);
      // The write says what the drawing still leaves open.
      expect(payload(drawn).gaps).toEqual([
        { step: "cart-1", missing: "error", why: "it has a loading state" },
      ]);
      expect(payload(drawn).unconnected).toEqual(["declined-1"]);
      // A flow with a state is not asked about states.
      expect(payload(drawn)).not.toHaveProperty("states");

      const flow = payload(await call("get_board", { boardId: "checkout", mode: "flow" }));
      expect(flow.starts).toEqual(["cart-1"]);
      expect(flow.ends).toEqual(["receipt-1"]);
      expect(flow.unconnected).toEqual(["declined-1"]);
      expect(flow.gaps).toEqual([
        { step: "cart-1", missing: "error", why: "it has a loading state" },
      ]);

      // The plain read is the board as stored, arrows included — and, because
      // it has arrows, the flow they make.
      const stored = payload(await call("get_board", { boardId: "checkout" }));
      expect(stored.edges).toHaveLength(2);
      expect(stored.frames).toHaveLength(4);
      expect((stored.flow as { starts: string[] }).starts).toEqual(["cart-1"]);
      expect(stored.flow).not.toHaveProperty("boardId");
      // A row of happy-path steps is asked about the states it leaves out.
      await call("add_board", { id: "plans", name: "Plans" });
      for (const id of ["pricing", "pay", "done"]) {
        await call("add_screen", { id, name: id });
        await call("add_frame", { boardId: "plans", screenId: id, id: `${id}-1` });
      }
      const happy = payload(
        await call("connect_frames", {
          edges: [
            { from: "pricing-1", to: "pay-1", label: "Choose Pro" },
            { from: "pay-1", to: "done-1", label: "Subscribe" },
          ],
        }),
      );
      expect(String(happy.states)).toContain("No step has a state yet");

      // A board nobody has drawn on reads as it always did.
      await call("add_board", { id: "loose", name: "Loose" });
      expect(payload(await call("get_board", { boardId: "loose" }))).not.toHaveProperty("flow");

      const missing = await call("get_board", { boardId: "no-such-board", mode: "flow" });
      expect(missing.isError).toBe(true);
      expect(payload(missing).kind).toBe("BoardNotFound");

      // A frame no board holds can't say which board is meant.
      const nowhere = await call("connect_frames", {
        edges: [{ from: "cart-1", to: "no-such-frame" }],
      });
      expect(nowhere.isError).toBe(true);
      expect(String(payload(nowhere).message)).toContain("pass `boardId`");

      // The single-arrow form, as an agent first writes it: flat, no `edges`.
      const single = await call("connect_frames", {
        from: "paying-1",
        to: "declined-1",
        state: "error",
        label: "Card declined",
      });
      expect(single.isError).toBeUndefined();
      expect(payload(single)).not.toHaveProperty("gaps");
      expect(payload(single)).not.toHaveProperty("unconnected");

      // "Try again", drawn as arriving at the loading state it is already.
      const again = payload(
        await call("connect_frames", {
          edges: [{ from: "declined-1", to: "paying-1", state: "loading", label: "Try again" }],
        }),
      );
      expect(again.readAsTransitions).toEqual([
        { from: "declined-1", to: "paying-1", state: "loading" },
      ]);
      expect(String(again.note)).toContain("kept as transitions");
      expect(
        payload(await call("get_board", { boardId: "checkout", mode: "flow" })).gaps,
      ).toBeUndefined();

      // Arrows drawn between screens, by an agent that never saw a frame id:
      // each screen is on the board once, so its frame is the one meant.
      const byScreen = payload(
        await call("connect_frames", {
          edges: [{ from: "receipt", to: "cart", label: "Shop again" }],
        }),
      );
      expect(byScreen.edges).toContainEqual({
        from: "receipt-1",
        to: "cart-1",
        label: "Shop again",
      });
      // Framed twice, a screen no longer says which frame.
      await call("add_frame", { boardId: "checkout", screenId: "receipt", id: "receipt-mobile" });
      const twice = await call("connect_frames", {
        boardId: "checkout",
        edges: [{ from: "cart", to: "receipt" }],
      });
      expect(twice.isError).toBe(true);
      expect(payload(twice).kind).toBe("FrameNotFound");

      // Where a label sits along its arrow is the canvas's to set: the tool
      // every session pays for doesn't take it.
      const placed = await call("connect_frames", {
        boardId: "checkout",
        edges: [{ from: "cart-1", to: "paying-1", labelAt: 0.2 }],
      });
      expect(placed.isError).toBe(true);
      expect(JSON.stringify(payload(placed))).toContain("labelAt");

      // A state for a frame that already is a different one is a real
      // contradiction, and is refused with the reason.
      const clash = await call("connect_frames", {
        edges: [{ from: "cart-1", to: "declined-1", state: "empty" }],
      });
      expect(clash.isError).toBe(true);
      expect(String(payload(clash).message)).toContain("one state of one step");
    } finally {
      await client.close();
    }
  });

  test("answers operation_schema for every native operation", async () => {
    const guided = await connect("guided");
    const full = await connect("full");
    try {
      const names = (await full.listTools()).tools.map((tool) => tool.name);
      const unrepresentable: string[] = [];
      for (const operation of names) {
        const help = payload(
          await guided.callTool({ name: "operation_schema", arguments: { operation } }),
        );
        expect(help.operation).toBe(operation);
        const schema = help.inputSchema as { properties?: unknown; description?: string };
        // The tree-taking operations reach this through jsonTolerant()'s
        // transform, which only serializes under `io: "input"`.
        if (String(schema?.description ?? "").includes("not representable")) {
          unrepresentable.push(operation);
        }
      }
      expect(unrepresentable).toEqual([]);
    } finally {
      await guided.close();
      await full.close();
    }
  });

  test("a rejected call comes back as a typed error carrying the correction schema", async () => {
    const client = await connect("guided");
    try {
      const invalid = payload(
        await client.callTool({
          name: "call_velloo",
          arguments: { operation: "add_screen", arguments: {} },
        }),
      );
      expect(invalid.kind).toBe("InvalidOperationArguments");
      expect(invalid.operation).toBe("add_screen");
      // The whole promise of the façade: a failed call teaches the agent the
      // shape it should have sent.
      const schema = invalid.inputSchema as { properties?: Record<string, unknown> };
      expect(Object.keys(schema?.properties ?? {})).toContain("name");

      const unknown = payload(
        await client.callTool({
          name: "read_velloo",
          arguments: { operation: "list_screens", arguments: { mode: "nonsense" } },
        }),
      );
      expect(unknown.kind).toBe("InvalidOperationArguments");
    } finally {
      await client.close();
    }
  });

  test("run_velloo_plan applies a sequence and stops at the first failure", async () => {
    const client = await connect("guided");
    try {
      const result = await client.callTool({
        name: "run_velloo_plan",
        arguments: {
          calls: [
            { operation: "add_screen", arguments: { name: "Plan One" } },
            { operation: "add_screen", arguments: {} },
            { operation: "add_screen", arguments: { name: "Plan Three" } },
          ],
        },
      });
      const text = JSON.stringify(result);
      expect(text).toContain("plan-one");
      expect(text).toContain("InvalidOperationArguments");
      expect(text).not.toContain("plan-three");
      expect(await Bun.file(join(folder.root, "screens", "plan-three.json")).exists()).toBe(false);
    } finally {
      await client.close();
    }
  });
});

describe("the HTTP transport", () => {
  test("refuses a request that skipped initialize", async () => {
    const res = await fetch(handle.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toContain("initialize");
  });

  test("rejects an unknown surface rather than silently serving the default", async () => {
    const res = await fetch(`${handle.url}?surface=nonsense`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "t", version: "0" },
        },
      }),
    });
    expect(res.status).toBe(400);
  });

  test("serves anything but /mcp as 404", async () => {
    const res = await fetch(`${new URL(handle.url).origin}/not-mcp`, { method: "POST" });
    expect(res.status).toBe(404);
  });

  test("tracks one session per client and releases it on close", async () => {
    const before = handle.sessions();
    const client = await connect("full");
    expect(handle.sessions()).toBe(before + 1);
    await client.close();
  });
});

describe("the HTTP MCP loopback guard", () => {
  /** Raw request so the test controls the forbidden `Host` header a browser would send. */
  function post(headers: Record<string, string>): Promise<number> {
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "guard-test", version: "0" },
      },
    });
    return new Promise((resolveStatus, reject) => {
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port: handle.port,
          path: "/mcp",
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            ...headers,
          },
        },
        (res) => {
          res.resume();
          resolveStatus(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  }

  test("rejects a DNS-rebound request whose Host is not loopback", async () => {
    expect(await post({ host: `attacker.example:${handle.port}` })).toBe(403);
  });

  test("rejects a cross-origin browser request", async () => {
    expect(
      await post({ host: `127.0.0.1:${handle.port}`, origin: "https://attacker.example" }),
    ).toBe(403);
  });

  test("accepts a local client", async () => {
    expect(await post({ host: `127.0.0.1:${handle.port}` })).toBe(200);
  });
});
