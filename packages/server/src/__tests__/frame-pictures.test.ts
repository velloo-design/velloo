import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { Screen, Theme, Viewport } from "@velloo/schema";
import { createApp } from "../app.ts";
import { createFramePictures, type TakePicture } from "../frame-pictures.ts";
import { CanvasBundler } from "../live/canvas-bundler.ts";
import { LiveBundler, liveExtensions } from "../live/component-bundler.ts";
import { TailwindJit } from "../styles/tailwind-jit.ts";
import { type TestContext, testContext } from "../testing/design-folder.ts";

/**
 * A zoomed-out board asks for a picture of every frame in view at once, and
 * each is a headless render. What matters is that a picture is taken once per
 * thing it shows, a few at a time, and that a daemon with no browser answers
 * quickly with nothing rather than trying again for every frame.
 */

let t: TestContext | undefined;

afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

async function open(): Promise<TestContext> {
  t = await testContext({ label: "frame-pictures", screens: { home: true, about: true } });
  return t;
}

const viewport: Viewport = { w: 400, h: 300 };

function counting(answer: (screen: Screen) => Buffer | null = () => Buffer.from("jpeg")) {
  const taken: string[] = [];
  let running = 0;
  let most = 0;
  const take: TakePicture = async (screen) => {
    taken.push(screen.id);
    running++;
    most = Math.max(most, running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running--;
    return answer(screen);
  };
  return { take, taken, most: () => most };
}

test("one picture per thing it shows, however many frames ask at once", async () => {
  const { ctx, folder } = await open();
  const home = folder.screens.get("home") as Screen;
  const { take, taken } = counting();
  const pictures = createFramePictures(take);
  const asks = Array.from({ length: 5 }, () =>
    pictures.picture(ctx, home, folder.theme, false, viewport),
  );
  await Promise.all(asks);
  await pictures.picture(ctx, home, folder.theme, false, viewport);
  expect(taken).toEqual(["home"]);

  // Another mode, size or theme is another picture.
  await pictures.picture(ctx, home, folder.theme, true, viewport);
  await pictures.picture(ctx, home, folder.theme, false, { w: 390, h: 844 });
  expect(taken).toHaveLength(3);
});

test("a screen that changes is pictured again", async () => {
  const { ctx, folder } = await open();
  const home = folder.screens.get("home") as Screen;
  const { take, taken } = counting();
  const pictures = createFramePictures(take);
  await pictures.picture(ctx, home, folder.theme, false, viewport);
  const edited: Screen = { ...home, tree: { ...home.tree, props: { className: "p-8" } } } as Screen;
  await pictures.picture(ctx, edited, folder.theme, false, viewport);
  expect(taken).toEqual(["home", "home"]);
});

test("the app's source changing pictures every screen again, one being taken included", async () => {
  const { ctx, folder } = await open();
  const home = folder.screens.get("home") as Screen;
  const { take, taken } = counting(() => Buffer.from(`jpeg ${taken.length}`));
  const pictures = createFramePictures(take);
  const ask = () => pictures.picture(ctx, home, folder.theme, false, viewport);

  const before = ask();
  await Promise.resolve();
  pictures.invalidate();
  const after = ask();
  await Promise.all([before, after]);
  expect(taken).toEqual(["home", "home"]);

  // The one taken from the old source is never what a later ask gets.
  await ask();
  expect(taken).toHaveLength(2);
  pictures.invalidate();
  await ask();
  expect(taken).toHaveLength(3);
});

test("no more than two are taken at once, leaving the browser room for everything else", async () => {
  const { ctx, folder } = await open();
  const { take, most } = counting();
  const pictures = createFramePictures(take);
  const screens = [...folder.screens.values()];
  await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      pictures.picture(ctx, screens[i % screens.length] as Screen, folder.theme, i % 2 === 0, {
        w: 400 + i,
        h: 300,
      }),
    ),
  );
  expect(most()).toBe(2);
});

test("a picture that can't be taken is left alone for a while, then tried again", async () => {
  const { ctx, folder } = await open();
  const home = folder.screens.get("home") as Screen;
  let clock = 0;
  let browser = false;
  const { take, taken } = counting(() => (browser ? Buffer.from("jpeg") : null));
  const pictures = createFramePictures(take, 10, 60_000, () => clock);
  expect(await pictures.picture(ctx, home, folder.theme, false, viewport)).toBeNull();
  expect(await pictures.picture(ctx, home, folder.theme, false, viewport)).toBeNull();
  expect(taken).toHaveLength(1);

  // The browser installed since, or the pool no longer busy: the next ask after the wait works.
  browser = true;
  clock = 60_001;
  expect(await pictures.picture(ctx, home, folder.theme, false, viewport)).not.toBeNull();
  expect(taken).toHaveLength(2);
});

test("past its limit the least recently shown picture goes first", async () => {
  const { ctx, folder } = await open();
  const home = folder.screens.get("home") as Screen;
  const { take, taken } = counting();
  const pictures = createFramePictures(take, 2);
  const at = (w: number) => pictures.picture(ctx, home, folder.theme, false, { w, h: 300 });
  await at(1);
  await at(2);
  await at(1); // shown again: now the newest
  await at(3); // evicts 2
  await at(1);
  expect(taken).toHaveLength(3);
  await at(2);
  expect(taken).toHaveLength(4);
});

test("the route answers 404 where the daemon can take no pictures, and a JPEG where it can", async () => {
  const { ctx, root } = await open();
  const app = createApp(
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
  const get = () =>
    Promise.resolve(
      app.fetch(new Request("http://localhost/api/render/picture/home?w=400&h=300&mode=dark")),
    );

  expect((await get()).status).toBe(404);

  const seen: { dark: boolean; viewport: Viewport; theme: Theme }[] = [];
  ctx.pictures = createFramePictures(async (_screen, theme, dark, v) => {
    seen.push({ dark, viewport: v, theme });
    return Buffer.from([0xff, 0xd8, 0xff]);
  });
  const res = await get();
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("image/jpeg");
  expect(seen).toEqual([{ dark: true, viewport: { w: 400, h: 300 }, theme: ctx.folder.theme }]);

  // Its URL's version counter starts over with each canvas session, so the
  // browser asks every time and an unchanged picture costs a 304.
  expect(res.headers.get("cache-control")).toContain("no-cache");
  const etag = res.headers.get("etag") as string;
  const again = await app.fetch(
    new Request("http://localhost/api/render/picture/home?w=400&h=300&mode=dark", {
      headers: { "If-None-Match": etag },
    }),
  );
  expect(again.status).toBe(304);
});
