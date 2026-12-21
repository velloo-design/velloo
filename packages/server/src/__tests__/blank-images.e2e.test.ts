import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { captureScreenshot } from "@velloo/renderer";
import type { Node } from "@velloo/schema";
import { createApp } from "../app.ts";
import { CanvasBundler } from "../live/canvas-bundler.ts";
import { LiveBundler, liveExtensions } from "../live/component-bundler.ts";
import { collapsedImages } from "../mcp/tools/screenshot-helpers.ts";
import { TailwindJit } from "../styles/tailwind-jit.ts";
import { testContext } from "../testing/design-folder.ts";
import { inlineLinkedSheet } from "./linked-sheet.fixture.ts";

/**
 * An `Image` fills its wrapper unless `fill: false`, so one whose wrapper has
 * no height draws nothing: a screenshot shows a gap and says nothing about it.
 * Opt-in (needs `velloo browser install`): `VELLOO_E2E=1 bun test`.
 */
const RUN = process.env.VELLOO_E2E === "1";

const PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const tree: Node = {
  $ref: "Box",
  props: { className: "grid grid-cols-2 items-center gap-8 p-8" },
  children: [
    { $ref: "Image", $id: "hero", props: { src: PIXEL, alt: "", className: "w-full rounded-3xl" } },
    { $ref: "Image", $id: "square", props: { src: PIXEL, alt: "", aspect: "1/1" } },
    { $ref: "Image", props: { src: PIXEL, alt: "", className: "h-40" } },
    { $ref: "Image", $id: "own-size", props: { src: PIXEL, alt: "", fill: false } },
  ],
};

let harness: Awaited<ReturnType<typeof testContext>>;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  if (!RUN) return;
  harness = await testContext({
    label: "blank-images",
    screens: { team: { id: "team", name: "Team", tree } },
  });
  const { folder, ctx } = harness;
  app = createApp(
    () => ctx,
    new TailwindJit(ctx.defaultProvider, join(folder.root, "screens")),
    new LiveBundler(
      folder.root,
      () => folder.config,
      () => liveExtensions(folder.config.extensions),
    ),
    new CanvasBundler(
      folder.root,
      () => folder.config.hostApp,
      () => undefined,
    ),
  );
});

afterAll(async () => {
  await harness?.cleanup();
});

describe.skipIf(!RUN)("blank images (Playwright)", () => {
  test("names the fill Image that nothing gives a height, and no other", async () => {
    const res = await app.fetch(
      new Request("http://localhost/api/render/team?w=800&h=600&mode=light&canvas=1&v=1.0", {
        headers: { origin: "http://localhost" },
      }),
    );
    const capture = await captureScreenshot({
      html: await inlineLinkedSheet(app, await res.text()),
      viewport: { w: 800, h: 600 },
      fullPage: true,
    });
    const blank = collapsedImages(tree, capture.nodeRects);
    expect(blank.map((b) => b.node)).toEqual(["@hero"]);
    expect(blank[0]?.note).toContain("aspect");
  });
});
