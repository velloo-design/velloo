import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import type { Screen } from "@velloo/schema";
import { createServer, type ServerHandle } from "../index.ts";
import { framersFor, renderOriginAllows } from "../render-origin.ts";
import {
  designConfig,
  type ScaffoldedFolder,
  scaffoldDesignFolder,
} from "../testing/design-folder.ts";

/**
 * Frames load their documents from a port of their own, so the design and
 * repository code running in them shares no origin with the canvas: it can't
 * reach `parent.document`, and the canvas's API refuses it.
 */

/** What the canvas page's own fetch carries, in a browser with Fetch Metadata. */
const SAME_ORIGIN = { "x-velloo-canvas": "1", "sec-fetch-site": "same-origin" };

const home = {
  id: "home",
  name: "Home",
  tree: { $ref: "Box", children: [{ $ref: "Text", props: { children: "hello" } }] },
} as Screen;

describe("the render origin", () => {
  let folder: ScaffoldedFolder;
  let server: ServerHandle;
  let renderOrigin: string;
  const errors = spyOn(console, "error").mockImplementation(() => {});

  beforeAll(async () => {
    folder = await scaffoldDesignFolder({
      label: "render-origin",
      config: designConfig({ library: { id: "none" } }),
      screens: { home },
    });
    server = await createServer({ folder: folder.root, port: 0 });
    const res = await fetch(`${server.url}/api/render-origin`, { headers: SAME_ORIGIN });
    renderOrigin = ((await res.json()) as { origin: string }).origin;
  });

  afterAll(async () => {
    await server?.close();
    await folder?.cleanup();
    errors.mockRestore();
  });

  test("is another port of the same loopback host", () => {
    const canvas = new URL(server.url);
    const render = new URL(renderOrigin);
    expect(render.hostname).toBe(canvas.hostname);
    expect(render.port).not.toBe(canvas.port);
  });

  test("serves a screen's document, framed only by the canvas as it was reached", async () => {
    const res = await fetch(`${renderOrigin}/api/render/home?w=400&h=300`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("hello");
    // Its bound address, and `localhost` once a canvas asked from there.
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain(`frame-ancestors ${server.url}`);
    expect(csp).not.toContain(":*");

    const port = new URL(server.url).port;
    await fetch(`http://localhost:${port}/api/render-origin`, { headers: SAME_ORIGIN }).catch(
      () => null,
    );
    const again = await fetch(`${renderOrigin}/api/render/home?w=400&h=300`);
    expect(again.headers.get("content-security-policy")).toContain(
      `frame-ancestors ${server.url} http://localhost:${port}`,
    );
  });

  test("the canvas port serves the same document framed by nobody", async () => {
    // A frame that navigates itself back onto the canvas's origin would reach
    // into the canvas; there the document refuses to be framed at all.
    const res = await fetch(`${server.url}/api/render/home?w=400&h=300`);
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    // Nor can a request smuggle the render origin's say-so in.
    const forged = await fetch(`${server.url}/api/render/home?w=400&h=300`, {
      headers: { "x-velloo-canvas-origins": "http://127.0.0.1:1" },
    });
    expect(forged.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  test("answers none of the canvas's API, and never serves the canvas app", async () => {
    for (const path of [
      "/api/screen/home",
      "/api/health",
      "/api/render-origin",
      "/api/canvas/status",
    ]) {
      expect((await fetch(`${renderOrigin}${path}`)).status).toBe(403);
    }
    const write = await fetch(`${renderOrigin}/api/mutate`, { method: "POST", body: "{}" });
    expect(write.status).toBe(403);
    expect((await fetch(`${renderOrigin}/`)).status).toBe(404);
    expect((await fetch(`${renderOrigin}/some/board`)).status).toBe(404);
  });

  test("the canvas's API refuses a request from it", async () => {
    const res = await fetch(`${server.url}/api/screen/home`, { headers: { origin: renderOrigin } });
    expect(res.status).toBe(403);
    const socket = await fetch(`${server.url}/ws`, { headers: { origin: renderOrigin } });
    expect(socket.status).toBe(403);
    // …and still answers the canvas itself.
    const own = await fetch(`${server.url}/api/screen/home`, { headers: { origin: server.url } });
    expect(own.status).toBe(200);
  });

  test("only the canvas's own page may ask, since asking registers it as a framer", async () => {
    const ask = (headers: Record<string, string>) =>
      fetch(`${server.url}/api/render-origin`, { headers }).then((r) => r.status);
    // A cross-site page's plain GET can't carry the canvas's header, and a
    // fetch that adds one is preflighted, which the daemon never answers.
    expect(await ask({})).toBe(403);
    expect(await ask({ origin: server.url })).toBe(403);
    expect(await ask({ "sec-fetch-site": "cross-site" })).toBe(403);
    // Where Fetch Metadata is sent it has to agree, header or not.
    expect(await ask({ "x-velloo-canvas": "1", "sec-fetch-site": "cross-site" })).toBe(403);
    expect(await ask({ "x-velloo-canvas": "1", "sec-fetch-site": "same-site" })).toBe(403);
    expect(await ask({ "x-velloo-canvas": "1", origin: "http://127.0.0.1:1" })).toBe(403);
    expect(await ask(SAME_ORIGIN)).toBe(200);
  });

  test("a browser without Fetch Metadata still gets it", async () => {
    // Safari before 16.4 sends no Sec-Fetch-* and, on a same-origin GET, no
    // Origin either: the canvas's own header is all there is.
    const res = await fetch(`${server.url}/api/render-origin`, {
      headers: { "x-velloo-canvas": "1" },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { origin: string }).origin).toBe(renderOrigin);
  });

  test("a foreign page can't learn it", async () => {
    const res = await fetch(`${server.url}/api/render-origin`, {
      headers: { origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
  });
});

describe("renderOriginAllows", () => {
  test("reads a rendered document needs, and the diagnostics beacon", () => {
    expect(renderOriginAllows("GET", "/api/render/home")).toBe(true);
    expect(renderOriginAllows("GET", "/api/canvas/bundle.js")).toBe(true);
    expect(renderOriginAllows("GET", "/api/live/bundle-app.js")).toBe(true);
    expect(renderOriginAllows("GET", "/api/host-files/static/app.css")).toBe(true);
    expect(renderOriginAllows("POST", "/api/canvas/runtime-diagnostics")).toBe(true);
  });

  test("nothing else", () => {
    expect(renderOriginAllows("POST", "/api/render/home")).toBe(false);
    expect(renderOriginAllows("GET", "/api/canvas/status")).toBe(false);
    expect(renderOriginAllows("GET", "/api/rendering")).toBe(false);
    expect(renderOriginAllows("DELETE", "/api/canvas/runtime-diagnostics")).toBe(false);
    expect(renderOriginAllows("GET", "/api/comments")).toBe(false);
  });
});

describe("a start that fails", () => {
  test("leaves no render listener behind when the canvas port is taken", async () => {
    const folder = await scaffoldDesignFolder({
      label: "render-origin-taken",
      config: designConfig({ library: { id: "none" } }),
      screens: { home },
    });
    const taken = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
    const real = Bun.serve;
    const bound: number[] = [];
    // Note every listener the daemon opens, so the test can knock on each.
    const spy = spyOn(Bun, "serve").mockImplementation(((
      options: Parameters<typeof Bun.serve>[0],
    ) => {
      const listener = real(options);
      bound.push(listener.port ?? 0);
      return listener;
    }) as typeof Bun.serve);
    try {
      await expect(createServer({ folder: folder.root, port: taken.port })).rejects.toThrow();
      // The daemon retries a failed start; anything this one opened must be gone.
      for (const port of bound) {
        const answered = await fetch(`http://127.0.0.1:${port}/api/render/home`).then(
          () => true,
          () => false,
        );
        expect(answered).toBe(false);
      }
    } finally {
      spy.mockRestore();
      taken.stop(true);
      await folder.cleanup();
    }
  });
});

describe("framersFor", () => {
  const canvases = ["http://127.0.0.1:7300", "http://localhost:7300", "http://[::1]:7300"];
  const from = (referer?: string) =>
    new Request("http://127.0.0.1:9/api/render/home", referer ? { headers: { referer } } : {});

  test("a canvas CSP can name is always a framer", () => {
    expect(framersFor(from(), canvases)).toEqual([
      "http://127.0.0.1:7300",
      "http://localhost:7300",
    ]);
  });

  test("an IPv6 canvas is one only for its own frame's load, by Referer", () => {
    expect(framersFor(from("http://[::1]:7300/?board=main"), canvases)).toContain(
      "http://[::1]:7300",
    );
    expect(framersFor(from("http://127.0.0.1:7300/"), canvases)).not.toContain("http://[::1]:7300");
    expect(framersFor(from("https://evil.example/"), canvases)).not.toContain("http://[::1]:7300");
  });

  test("so an IPv6 canvas never costs an IPv4 one its frame-ancestors", () => {
    // Nothing un-nameable in the list unless the request came from it.
    expect(framersFor(from("http://localhost:7300/"), canvases).some((o) => o.includes("["))).toBe(
      false,
    );
  });
});
