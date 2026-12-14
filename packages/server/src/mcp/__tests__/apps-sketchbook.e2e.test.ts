import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { closePooledBrowser } from "@velloo/renderer";
import { type Browser, chromium, type FrameLocator, type Page } from "playwright-core";
import { CanvasBundler } from "../../live/canvas-bundler.ts";
import { LiveBundler, liveExtensions } from "../../live/component-bundler.ts";
import type { LocalCommentsService } from "../../local-comments.ts";
import { createSketchbook, readSketchbook, updateSketchbook } from "../../sketchbook/sketchbook.ts";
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

const HOST = `<!doctype html><meta charset="utf-8"><iframe id="view" sandbox="allow-scripts" style="width:100%;height:2000px;border:0"></iframe><script>
  const frame = document.getElementById("view");
  const post = (m) => frame.contentWindow.postMessage({ jsonrpc: "2.0", ...m }, "*");
  window.addEventListener("message", async ({ source, data: m }) => {
    if (source !== frame.contentWindow || !m.method) return;
    if (m.method === "ui/initialize") post({ id: m.id, result: { hostContext: { theme: "light" } } });
    else if (m.method === "ui/notifications/initialized") post({ method: "ui/notifications/tool-result", params: await callTool({ name: "show_sketchbook", arguments: {} }) });
    else if (m.method === "tools/call") post({ id: m.id, result: await callTool(m.params) });
    else if (m.method === "ui/message") { await said(m.params.content[0].text); post({ id: m.id, result: {} }); }
  });
  viewHtml().then((html) => { frame.srcdoc = html; });
</script>`;

let t: TestContext;
let browser: Browser;
let page: Page;
let view: FrameLocator;
let id: string;
const messages: string[] = [];
const problems: string[] = [];

beforeAll(async () => {
  if (!RUN) return;
  t = await testContext({ label: "apps-sketchbook-e2e" });
  const { folder, ctx } = t;
  const made = await createSketchbook(ctx);
  if (!made.ok) throw new Error("no sketchbook");
  id = made.value.id;
  await updateSketchbook(ctx, id, {
    brief: { origin: "new", product: "Trailhead", page: "Home", content: "Hike more.", notes: "" },
  });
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
    rendersApps: true,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "apps-host", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), mcp.connect(serverTransport)]);
  const [resource] = (await client.readResource({ uri: SKETCHBOOK_VIEW_URI })).contents;
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 760, height: 900 } });
  page.on("pageerror", (e) => problems.push(e.message));
  await page.exposeFunction("viewHtml", () => (resource as { text: string }).text);
  await page.exposeFunction("callTool", (params: Parameters<Client["callTool"]>[0]) =>
    client.callTool(params),
  );
  await page.exposeFunction("said", (text: string) => void messages.push(text));
  await page.setContent(HOST);
  view = page.frameLocator("#view");
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await closePooledBrowser();
  await t?.cleanup();
});

describe.skipIf(!RUN)("the sketchbook view in a chat host", () => {
  test("takes the person from the brief to screens, telling the agent at each hand-off", async () => {
    await view.getByLabel("How many directions").selectOption("2");
    await view.getByRole("button", { name: "Propose them" }).click();
    await view.getByText("Your agent is proposing 2 directions.").waitFor();
    expect(messages.at(-1)).toStartWith("I've read the brief. Propose 2 directions.");

    // The agent proposes; the view picks it up without being shown again. An agent's words stay words.
    const proposal = { tokens: { "colors.primary.DEFAULT": "#1B5E52" }, fonts: [] };
    await updateSketchbook(t.ctx, id, {
      directions: [
        { id: "poster", title: "Park <b>poster</b>", description: "Screen-printed", proposal },
        { id: "ledger", title: "Ledger", description: "Figures first", proposal },
      ],
    });
    await view.getByRole("heading", { name: "Park <b>poster</b>" }).waitFor();
    await view.locator(".card .shot img").nth(1).waitFor();

    // Typing survives the redraw another choice makes, and is sent with no form to submit.
    await view.getByLabel("What to change in Ledger").fill("Warmer");
    await view.getByRole("button", { name: "Set aside" }).first().click();
    await view.getByRole("button", { name: "Design 1 screen" }).waitFor();
    expect(await view.getByLabel("What to change in Ledger").inputValue()).toBe("Warmer");
    await view.getByLabel("What to change in Ledger").press("Enter");
    await view.getByText("Sent to your agent.").waitFor();
    expect(messages.at(-1)).toStartWith('Change the direction "Ledger": Warmer');

    await view.getByRole("button", { name: "Design 1 screen" }).click();
    await view.getByText("Your agent is designing 1 screen.").waitFor();
    expect(messages.at(-1)).toStartWith('Design a screen from "Ledger". Draw no paid images.');
    const file = (await readSketchbook(t.root, id))?.sketchbook;
    expect(Object.keys(file?.buildBoards ?? {})).toEqual(["ledger"]);
    expect(problems).toEqual([]);
  }, 60_000);
});
