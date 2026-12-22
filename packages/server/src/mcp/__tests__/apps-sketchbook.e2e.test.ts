import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { closePooledBrowser } from "@velloo/renderer";
import { type Browser, chromium, type FrameLocator, type Page } from "playwright-core";
import { CanvasBundler } from "../../live/canvas-bundler.ts";
import { LiveBundler, liveExtensions } from "../../live/component-bundler.ts";
import type { LocalCommentsService } from "../../local-comments.ts";
import { createSketchbookRouter } from "../../routes/sketchbook.ts";
import { readSketchbook, updateSketchbook } from "../../sketchbook/sketchbook.ts";
import { TailwindJit } from "../../styles/tailwind-jit.ts";
import { type TestContext, testContext } from "../../testing/design-folder.ts";
import { SKETCHBOOK_VIEW_URI } from "../apps-sketchbook.ts";
import { buildMcpServer } from "../server.ts";

/**
 * The sketchbook view in a stand-in host: framed with scripts and nothing else
 * allowed, every call relayed over the agent's own connection, as a chat app
 * does it. Opt-in (needs `velloo browser install`): `VELLOO_E2E=1 bun test`.
 */
const RUN = process.env.VELLOO_E2E === "1";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** A stand-in cloud whose mood board costs `price` credits. */
let price = 30;
let cloud: ReturnType<typeof Bun.serve>;
async function answer(req: Request): Promise<Response> {
  const { pathname } = new URL(req.url);
  const model = {
    id: "sketch",
    label: "Sketch",
    summary: "",
    tier: "starter",
    intents: ["moodboard"],
    priceMicros: price * 1000,
    locked: false,
  };
  if (pathname === "/v1/assets/models") {
    return Response.json({ models: [model], defaults: { moodboard: "sketch" }, unlocked: false });
  }
  if (req.method === "GET") return Response.json({ intents: [] });
  return Response.json({
    id: crypto.randomUUID(),
    intent: "moodboard",
    model: "sketch",
    chargedMicros: price * 1000,
    balanceMicros: 900_000,
    assets: [{ kind: "image", dataUrl: `data:image/png;base64,${PNG}` }],
  });
}

const HOST = `<!doctype html><meta charset="utf-8"><iframe id="view" sandbox="allow-scripts" style="width:100%;height:2000px;border:0"></iframe><script>
  const frame = document.getElementById("view");
  const post = (m) => frame.contentWindow.postMessage({ jsonrpc: "2.0", ...m }, "*");
  window.addEventListener("message", async ({ source, data: m }) => {
    if (source !== frame.contentWindow || !m.method) return;
    if (m.method === "ui/initialize") post({ id: m.id, result: { hostContext: { theme: "light" } } });
    else if (m.method === "ui/notifications/initialized") post({ method: "ui/notifications/tool-result", params: await callTool({ name: "show_sketchbook", arguments: {} }) });
    else if (m.method === "tools/call") post({ id: m.id, result: await callTool(m.params) });
    else if (m.method === "ui/message") post({ id: m.id, result: (await said(m.params.content[0].text)) ? {} : { isError: true } });
  });
  viewHtml().then((html) => { frame.srcdoc = html; });
</script>`;

let t: TestContext;
let browser: Browser;
let page: Page;
let view: FrameLocator;
let id: string;
const messages: string[] = [];
let refusing = false;
const problems: string[] = [];

beforeAll(async () => {
  if (!RUN) return;
  cloud = Bun.serve({ port: 0, fetch: answer });
  t = await testContext({ label: "apps-sketchbook-e2e" });
  const { folder, ctx } = t;
  const mcp = buildMcpServer(ctx, {
    jit: new TailwindJit(ctx.defaultProvider, join(folder.root, "screens")),
    bundler: new LiveBundler(
      folder.root,
      () => folder.config,
      () => liveExtensions(folder.config.extensions),
    ),
    canvasBundler: new CanvasBundler(
      folder.root,
      () => folder.config.hostApp,
      () => undefined,
    ),
    comments: { countOpenSync: () => 0 } as unknown as LocalCommentsService,
    cloud: { url: `http://localhost:${cloud.port}`, token: "vlk_test" },
    rendersApps: true,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "apps-host", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), mcp.connect(serverTransport)]);
  const chat = { "openai/session": "originating-chat" };
  const made = await client.callTool({
    name: "call_velloo",
    _meta: chat,
    arguments: {
      operation: "update_sketchbook",
      arguments: {
        new: true,
        brief: {
          origin: "new",
          product: "Trailhead",
          page: "Home",
          content: "Hike more.",
          notes: "",
        },
      },
    },
  });
  const first = (made.content as { text?: string }[])[0];
  id = (JSON.parse(first?.text ?? "{}") as { id: string }).id;
  expect(id).toBeTruthy();
  const [resource] = (await client.readResource({ uri: SKETCHBOOK_VIEW_URI })).contents;
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 760, height: 900 } });
  page.on("pageerror", (e) => problems.push(e.message));
  await page.exposeFunction("viewHtml", () => (resource as { text: string }).text);
  await page.exposeFunction("callTool", (params: Parameters<Client["callTool"]>[0]) =>
    client.callTool({ ...params, _meta: chat }),
  );
  await page.exposeFunction("said", (text: string) => !refusing && messages.push(text) > 0);
  await page.setContent(HOST);
  view = page.frameLocator("#view");
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await closePooledBrowser();
  await cloud?.stop(true);
  await t?.cleanup();
});

describe.skipIf(!RUN)("the sketchbook view in a chat host", () => {
  test("takes the person from the brief to screens, telling the agent at each hand-off", async () => {
    await view.getByLabel("What should change in the brief").waitFor();
    const router = createSketchbookRouter(() => t.ctx);
    // The canvas covers the chat it was opened from, and still reaches it.
    const hide = (hidden: boolean) =>
      view.locator("html").evaluate((_, now) => {
        Object.defineProperty(document, "hidden", { configurable: true, get: () => now });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
    await hide(true);
    const fromCanvas = "Keep the brief focused on hikers.";
    const posted = await router.request("/continue-in-chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, text: fromCanvas }),
    });
    expect(await posted.json()).toEqual({ status: "sent" });
    expect(messages.splice(0)).toEqual([fromCanvas]);
    await hide(false);

    // A host that takes a message only from a press in the view: the request waits there for one.
    refusing = true;
    const ask = (path: string, body: object) =>
      router.request(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...body }),
      });
    const held = await (await ask("/continue-in-chat", { text: "Families too.\n\nMore." })).json();
    expect(held).toEqual({ status: "press", request: expect.any(String) });
    await view.getByText("You asked on the canvas: Families too.").waitFor();
    refusing = false;
    await view.getByRole("button", { name: "Send to chat" }).click();
    await view.getByText("Passed to the chat.").waitFor();
    expect(messages.splice(0)).toEqual(["Families too.\n\nMore."]);
    expect(await view.getByRole("button", { name: "Send to chat" }).count()).toBe(0);
    expect(await (await ask("/chat-request", { request: held.request })).json()).toEqual({
      status: "sent",
    });
    expect((await readSketchbook(t.root, id))?.sketchbook.agentSession).toBeNull();

    // Refused, the words stay to be sent again and the reason stays to be read.
    refusing = true;
    await view.getByLabel("What should change in the brief").fill("Lakes too");
    await view.getByRole("button", { name: "Send" }).click();
    await view.getByText("The chat didn't take the message").waitFor();
    expect(await view.getByLabel("What should change in the brief").inputValue()).toBe("Lakes too");
    refusing = false;
    await view.getByRole("button", { name: "Send" }).click();
    await view.getByText("Sent to your agent.").waitFor();
    expect(messages).toHaveLength(1);

    await view.getByLabel("How many directions").selectOption("2");
    await view.getByRole("button", { name: "Propose them" }).click();
    await view.getByText("Your agent is proposing 2 directions.").waitFor();
    expect(messages.at(-1)).toStartWith("I've read the brief. Propose 2 directions.");

    // The agent proposes; the view picks it up without being shown again. An agent's words stay words.
    const proposal = { tokens: { "colors.primary.DEFAULT": "#1B5E52" }, fonts: [] };
    await updateSketchbook(t.ctx, id, {
      directions: [
        { id: "poster", title: "Park, <b>poster</b>", description: "Screen-printed", proposal },
        { id: "ledger", title: "Ledger", description: "Figures first", proposal },
      ],
    });
    await view.getByRole("heading", { name: "Park, <b>poster</b>" }).waitFor();
    await view.locator(".card .shot img").nth(1).waitFor();

    // Typing survives the redraw another choice makes, and is sent with no form to submit.
    await view.getByLabel("What to change in Ledger").fill("Warmer");
    await view.getByRole("button", { name: "Set aside" }).first().click();
    await view.getByRole("button", { name: "Design 1 screen" }).waitFor();
    expect(await view.getByLabel("What to change in Ledger").inputValue()).toBe("Warmer");
    await view.getByLabel("What to change in Ledger").press("Enter");
    await view.getByText("Sent to your agent.").waitFor();
    expect(messages.at(-1)).toStartWith('Change the direction "Ledger": Warmer');

    // A price that moves while the picture is open: refused once, then drawn at the new one.
    await view.getByRole("button", { name: "Draw 1 image for 30 credits" }).click();
    await view.getByRole("button", { name: "See Mood board of Ledger" }).click();
    const change = view.getByLabel("What to change in this image");
    await change.fill("more spacious");
    price = 45;
    await view.getByRole("button", { name: "Redraw for 30 credits" }).click();
    await view.getByText("This now costs 45 credits").waitFor();
    expect(await change.inputValue()).toBe("more spacious");
    await view.getByRole("button", { name: "Redraw for 45 credits" }).click();
    await view.getByRole("button", { name: "See Mood board of Ledger" }).nth(1).waitFor();
    expect((await readSketchbook(t.root, id))?.sketchbook.directions[1]?.images).toHaveLength(2);

    await view.getByRole("button", { name: "Design 1 screen" }).click();
    await view.getByText("Your agent is designing 1 screen.").waitFor();
    expect(messages.at(-1)).toStartWith('Design a screen from "Ledger". Draw no paid images.');
    const file = (await readSketchbook(t.root, id))?.sketchbook;
    expect(Object.keys(file?.buildBoards ?? {})).toEqual(["ledger"]);
    expect(problems).toEqual([]);
  }, 60_000);
});
