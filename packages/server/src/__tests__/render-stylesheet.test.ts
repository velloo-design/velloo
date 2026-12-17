import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { createApp } from "../app.ts";
import { CanvasBundler } from "../live/canvas-bundler.ts";
import { LiveBundler, liveExtensions } from "../live/component-bundler.ts";
import { StylesheetStore } from "../styles/stylesheet-store.ts";
import { TailwindJit } from "../styles/tailwind-jit.ts";
import { type TestContext, testContext } from "../testing/design-folder.ts";

/**
 * Frames link the compiled Tailwind sheet by its content hash instead of
 * inlining it: a board of a hundred frames once parsed a hundred copies of a
 * quarter of a megabyte. The URL has to mean one sheet forever, since the
 * browser is told to keep it.
 */

let t: TestContext | undefined;
let app: ReturnType<typeof createApp>;

afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

async function open(): Promise<void> {
  const opened = await testContext({ label: "render-stylesheet", screens: { home: true } });
  t = opened;
  const { ctx, root } = opened;
  app = createApp(
    () => ctx,
    new TailwindJit(ctx.defaultProvider, join(root, "screens")),
    new LiveBundler(
      root,
      () => ctx.folder.config,
      () => liveExtensions(ctx.folder.config.extensions),
    ),
    new CanvasBundler(
      root,
      () => ctx.folder.config.hostApp,
      () => undefined,
    ),
  );
}

const get = (path: string): Promise<Response> =>
  Promise.resolve(app.fetch(new Request(`http://localhost${path}`)));

const linked = (html: string) =>
  html.match(/<link rel="stylesheet" href="(\/api\/render\/stylesheet\/[0-9a-f]+\.css)"/)?.[1];

test("a frame links the sheet, and every frame of the same build names the same one", async () => {
  await open();
  const first = await (await get("/api/render/home?w=400&h=300")).text();
  const second = await (await get("/api/render/home?w=800&h=600")).text();
  const href = linked(first);
  expect(href).toBeDefined();
  expect(linked(second)).toBe(href as string);
  expect(first).not.toContain("tailwindcss v4");

  const sheet = await get(href as string);
  expect(sheet.status).toBe(200);
  expect(sheet.headers.get("content-type")).toContain("text/css");
  expect(sheet.headers.get("cache-control")).toContain("immutable");
  expect(await sheet.text()).toContain("tailwindcss");
});

test("a sheet nobody was served is not found, whatever the name asks for", async () => {
  await open();
  expect((await get("/api/render/stylesheet/0123456789abcdef0123.css")).status).toBe(404);
  expect((await get("/api/render/stylesheet/..%2F..%2Fconfig.json")).status).toBe(404);
});

test("the store keeps the recent builds and names each by its content", () => {
  const store = new StylesheetStore();
  const a = store.put("a{}");
  expect(store.put("a{}")).toBe(a);
  const b = store.put("b{}");
  expect(b).not.toBe(a);
  expect(store.get(a)).toBe("a{}");
  for (let i = 0; i < 40; i++) store.put(`c${i}{}`);
  expect(store.get(a)).toBeUndefined();
  expect(store.get("not-a-hash.css")).toBeUndefined();
});
