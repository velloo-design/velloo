import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Screen } from "@velloo/schema";
import { type Browser, chromium, type Frame, type Page } from "playwright-core";
import { createServer, type ServerHandle } from "../index.ts";
import {
  designConfig,
  type ScaffoldedFolder,
  scaffoldDesignFolder,
} from "../testing/design-folder.ts";

/**
 * Design code in a frame against the canvas, in a real browser. The frame is
 * on the render origin; what it must not manage is to get back onto the
 * canvas's origin, where it could reach into the canvas. `VELLOO_E2E=1`.
 */

const RUN = process.env.VELLOO_E2E === "1";

const home = {
  id: "home",
  name: "Home",
  tree: { $ref: "Box", children: [{ $ref: "Text", props: { children: "hello" } }] },
} as Screen;

/**
 * Both address families: CSP can't name an IPv6 canvas, so there the framing
 * rule is kept per request (`framersFor`) rather than by one directive.
 */
for (const host of ["127.0.0.1", "::1"]) {
  const literal = host.includes(":") ? `[${host}]` : host;
  describe.skipIf(!RUN)(`the render origin in a browser (${host})`, () => {
    let folder: ScaffoldedFolder;
    let server: ServerHandle;
    let renderOrigin: string;
    let browser: Browser;
    let other: ReturnType<typeof Bun.serve>;
    const errors = spyOn(console, "error").mockImplementation(() => {});

    beforeAll(async () => {
      folder = await scaffoldDesignFolder({
        label: "render-origin-e2e",
        config: designConfig({ library: { id: "none" } }),
        screens: { home },
      });
      // The canvas app is whatever its dist holds: here, a page framing a screen.
      const dist = join(folder.root, "..", `dist-${Date.now()}`);
      await mkdir(dist, { recursive: true });
      server = await createServer({ folder: folder.root, port: 0, canvasDist: dist, host });
      renderOrigin = (
        (await (
          await fetch(`${server.url}/api/render-origin`, {
            headers: { "x-velloo-canvas": "1", "sec-fetch-site": "same-origin" },
          })
        ).json()) as { origin: string }
      ).origin;
      await writeFile(join(dist, "index.html"), frameHtml());
      // Another dev server on loopback — an XSS on localhost:3000, say.
      other = Bun.serve({
        port: 0,
        hostname: host,
        fetch: () => new Response(frameHtml(), { headers: { "content-type": "text/html" } }),
      });
      browser = await chromium.launch();
    }, 60_000);

    afterAll(async () => {
      await browser?.close();
      other?.stop(true);
      await server?.close();
      await folder?.cleanup();
      errors.mockRestore();
    });

    const frameHtml = () =>
      `<!doctype html><iframe src="${renderOrigin}/api/render/home?w=400&h=300" width="400" height="300"></iframe>`;

    /**
     * A page framing the home screen from the render origin, served from `url`.
     * A real server, not a routed response: Chromium's local-network checks
     * treat a page with no address of its own as public and block its frames.
     */
    async function framedFrom(
      url: string,
    ): Promise<{ page: Page; frame: () => Frame | undefined }> {
      const page = await browser.newPage();
      await page.goto(url);
      await page.waitForTimeout(1000);
      return { page, frame: () => page.frames().find((f) => f !== page.mainFrame()) };
    }

    const shows = (frame: Frame | undefined) =>
      frame
        ?.evaluate(() => document.body?.textContent?.includes("hello") ?? false)
        .catch(() => false);

    test("the canvas frames it, and the frame can't reach into the canvas", async () => {
      const { page, frame } = await framedFrom(`${server.url}/`);
      expect(await shows(frame())).toBe(true);
      const reach = await frame()?.evaluate(() => {
        try {
          return String(parent.document.title);
        } catch (err) {
          return (err as Error).name;
        }
      });
      expect(reach).toBe("SecurityError");
      await page.close();
    });

    test("navigating itself back onto the canvas's origin gets it nothing", async () => {
      const { page, frame } = await framedFrom(`${server.url}/`);
      await frame()?.evaluate(() => {
        location.href = `${location.ancestorOrigins[0]}${location.pathname}${location.search}`;
      });
      await page.waitForTimeout(800);
      // Refused by `frame-ancestors 'none'` on the canvas port: no document of
      // the canvas's origin ever runs in the frame.
      const landed = frame();
      expect(landed?.url().startsWith(`${server.url}/api/render`) && (await shows(landed))).toBe(
        false,
      );
      const sameOrigin = await landed
        ?.evaluate(() => {
          try {
            return Boolean(parent.document);
          } catch {
            return false;
          }
        })
        .catch(() => false);
      expect(sameOrigin).toBe(false);
      await page.close();
    });

    test("another local page can't frame it", async () => {
      const { page, frame } = await framedFrom(`http://${literal}:${other.port}/`);
      expect(await shows(frame())).toBe(false);
      await page.close();
    });
  });
}
