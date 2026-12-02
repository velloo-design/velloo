import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { closePooledBrowser } from "@velloo/renderer";
import { CanvasBundler } from "../../live/canvas-bundler.ts";
import { LiveBundler, liveExtensions } from "../../live/component-bundler.ts";
import type { LocalCommentsService } from "../../local-comments.ts";
import { TailwindJit } from "../../styles/tailwind-jit.ts";
import { designBoard, designScreen, testContext } from "../../testing/design-folder.ts";
import { registerScreenViewApp } from "../apps.ts";

/**
 * The inline view's render has to fit the ~150k characters a host passes to
 * the view. A frame of noise stands in for a page of photographs, the case a
 * PNG could not fit even at quarter scale.
 *
 * Opt-in (needs `velloo browser install`): `VELLOO_E2E=1 bun test`.
 */
const RUN = process.env.VELLOO_E2E === "1";

const NOISE = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="1400"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="4" seed="7"/></filter><rect width="100%" height="100%" filter="url(#n)"/></svg>',
)}`;

type ToolResult = { isError?: boolean; structuredContent?: Record<string, unknown> };
type ToolHandler = (args: Record<string, unknown>) => Promise<ToolResult>;

let harness: Awaited<ReturnType<typeof testContext>>;
let render: ToolHandler;

beforeAll(async () => {
  harness = await testContext({
    label: "apps-render",
    screens: {
      photos: designScreen("photos", {
        tree: {
          $ref: "Image",
          props: { src: NOISE, alt: "", fill: false, className: "block w-full" },
        },
      } as never),
    },
    boards: { main: designBoard("main", ["photos"]) },
  });
  const { folder, ctx } = harness;
  const handlers = new Map<string, ToolHandler>();
  const mcp = {
    registerTool: (name: string, _config: unknown, cb: ToolHandler) => handlers.set(name, cb),
    registerResource: () => undefined,
  } as unknown as McpServer;
  registerScreenViewApp(
    mcp,
    ctx,
    { listCached: async () => [] } as unknown as LocalCommentsService,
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
  const handler = handlers.get("screen_view_render");
  if (!handler) throw new Error("screen_view_render was not registered");
  render = handler;
});

afterAll(async () => {
  await closePooledBrowser();
  await harness?.cleanup();
});

describe.skipIf(!RUN)("the inline view's render", () => {
  test("a frame of photographs comes back as a JPEG within the host's limit", async () => {
    const result = await render({ screenId: "photos", boardId: "main", frameId: "frame-photos" });
    expect(result.isError).toBeFalsy();
    const data = result.structuredContent ?? {};
    expect(data.mimeType).toBe("image/jpeg");
    const image = String(data.png);
    // A JPEG's first bytes, FF D8 FF, in base64.
    expect(image.startsWith("/9j/")).toBe(true);
    expect(image.length).toBeLessThanOrEqual(110_000);
    // Shrunk to fit, but not to the floor: as a PNG this frame fit at no scale.
    expect(Number(data.scale)).toBeGreaterThan(0.25);
    expect(Number(data.scale)).toBeLessThan(1);
  }, 60_000);
});
