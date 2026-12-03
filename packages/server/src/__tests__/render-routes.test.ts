import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProvider as createShadcnProvider } from "@velloo/shadcn-snapshot";
import { createApp } from "../app.ts";
import { type DesignFolder, loadDesignFolder } from "../design-folder.ts";
import { CanvasBundler } from "../live/canvas-bundler.ts";
import { LiveBundler, liveExtensions } from "../live/component-bundler.ts";
import type { MutationContext } from "../mutations/index.ts";
import { CANVAS_ORIGINS_HEADER } from "../render-origin.ts";
import { TailwindJit } from "../styles/tailwind-jit.ts";
import { designConfig, designTheme } from "../testing/design-folder.ts";

const provider = createShadcnProvider();

/**
 * Integration tests for the `/api/render/snippet*` routes. Guards two
 * recent regressions:
 *
 *  - `/snippet/:id` (library tile + detail preview) must wrap the
 *    snippet in a centering Card so it doesn't render top-left.
 *  - `/snippet-body/:id` (snippet editor view) must NOT add a
 *    centering wrapper, otherwise paths reported by iframe-runtime
 *    clicks would shift and Inspector edits would target the wrong
 *    node.
 */

const sampleConfig = designConfig();

const sampleTheme = designTheme();

const sampleSnippet = {
  id: "stat-card",
  name: "Stat Card",
  params: [
    { name: "label", type: "string" as const, default: "Active users" },
    { name: "value", type: "string" as const, default: "1,284" },
  ],
  tree: {
    $ref: "Card",
    props: { className: "p-4 flex flex-col gap-1" },
    children: [
      { $ref: "Text", props: { children: { $param: "label" } } },
      { $ref: "Heading", props: { level: 2, children: { $param: "value" } } },
    ],
  },
};

/** Required params only — the case both previews have to stand in for. */
const unboundSnippet = {
  id: "shell",
  name: "Shell",
  params: [
    { name: "title", type: "string" as const },
    { name: "sidebar", type: "node" as const },
  ],
  tree: {
    $ref: "Box",
    children: [
      { $ref: "Heading", props: { level: 2, children: { $param: "title" } } },
      { $param: "sidebar" },
    ],
  },
};

async function writeJson(path: string, value: unknown) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

let tmp: string;
let folder: DesignFolder;
let app: ReturnType<typeof createApp>;
let jit: TailwindJit;

beforeEach(async () => {
  tmp = join(tmpdir(), `velloo-render-routes-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(join(tmp, ".design"), { recursive: true });
  await mkdir(join(tmp, "theme"), { recursive: true });
  await mkdir(join(tmp, "screens"), { recursive: true });
  await mkdir(join(tmp, "snippets"), { recursive: true });
  await writeJson(join(tmp, ".design/config.json"), sampleConfig);
  await writeJson(join(tmp, "theme/default.json"), sampleTheme);
  await writeJson(join(tmp, "snippets/stat-card.json"), sampleSnippet);
  await writeJson(join(tmp, "snippets/shell.json"), unboundSnippet);
  // A throw no node owns — a `$param` outside any snippet fails while the tree
  // is built, before any component renders — so the whole render fails.
  await writeJson(join(tmp, "screens/broken.json"), {
    id: "broken",
    name: "Broken screen",
    tree: { $ref: "Box", children: [{ $param: "<b>title</b>" }] },
  });
  await writeJson(join(tmp, "screens/unknown.json"), {
    id: "unknown",
    name: "Unknown ref screen",
    tree: { $ref: "NotARealComponent" },
  });
  folder = await loadDesignFolder(tmp);
  jit = new TailwindJit(provider, join(folder.root, "screens"));
  const bundler = new LiveBundler(
    folder.root,
    () => folder.config,
    () => liveExtensions(folder.config.extensions),
  );
  const canvasBundler = new CanvasBundler(
    folder.root,
    () => folder.config.hostApp,
    () => undefined,
  );
  const ctx: MutationContext = {
    folder,
    providers: { default: provider },
    defaultProvider: provider,
    broadcast: () => undefined,
  };
  app = createApp(() => ctx, jit, bundler, canvasBundler);
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe("local-only guard", () => {
  test("rejects a cross-origin request with 403", async () => {
    const res = await app.fetch(
      new Request("http://localhost/api/render/snippet/stat-card", {
        headers: { origin: "https://evil.example" },
      }),
    );
    expect(res.status).toBe(403);
  });

  test("rejects a rebinding request (non-loopback host) with 403", async () => {
    const res = await app.fetch(new Request("http://attacker.test/api/render/snippet/stat-card"));
    expect(res.status).toBe(403);
  });

  test("allows a same-origin loopback request", async () => {
    const res = await app.fetch(
      new Request("http://localhost/api/render/snippet/stat-card", {
        headers: { origin: "http://localhost" },
      }),
    );
    expect(res.status).toBe(200);
  });
});

describe("script policy on rendered documents", () => {
  test("every inline script carries the nonce the CSP header allows", async () => {
    const res = await app.fetch(new Request("http://localhost/api/render/snippet-body/stat-card"));
    expect(res.status).toBe(200);
    const csp = res.headers.get("content-security-policy") ?? "";
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeDefined();
    expect(csp).toContain(`script-src 'nonce-${nonce}' 'strict-dynamic' 'report-sample'`);
    expect(csp).not.toContain("'self' 'nonce");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).not.toContain("unsafe-inline");

    const html = await res.text();
    const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)].map((m) => m[1] ?? "");
    expect(scripts.length).toBeGreaterThan(0);
    for (const attrs of scripts) expect(attrs).toContain(`nonce="${nonce}"`);
  });

  test("fetched without the render origin's say-so, they frame nowhere", async () => {
    // The canvas port: a framed document navigating itself here would be on
    // the canvas's origin, so here it may not be framed at all.
    const res = await app.fetch(new Request("http://localhost/api/render/snippet/stat-card"));
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    // Its code can't steer whatever does show it: top navigation, popups,
    // modals and forms stay off; its own origin stays for storage and imports.
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("sandbox allow-scripts allow-same-origin");
    expect(csp).not.toMatch(/allow-(top-navigation|popups|modals|forms)/);
    // …and its runtime takes the channel from no page at all.
    expect(await res.text()).toContain("const CANVAS_ORIGINS = [];");
  });

  test("the render origin names the exact canvas origins, for framing and for the channel", async () => {
    const res = await app.fetch(
      new Request("http://localhost/api/render/snippet/stat-card", {
        headers: { [CANVAS_ORIGINS_HEADER]: "http://127.0.0.1:7300, http://localhost:7300" },
      }),
    );
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("frame-ancestors http://127.0.0.1:7300 http://localhost:7300;");
    expect(csp).not.toContain(":*");
    expect(res.headers.get("x-frame-options")).toBeNull();
    expect(await res.text()).toContain(
      'const CANVAS_ORIGINS = ["http://127.0.0.1:7300","http://localhost:7300"];',
    );
  });

  test("a canvas on an IPv6 host, which CSP can't name, is left to the channel's check", async () => {
    const res = await app.fetch(
      new Request("http://localhost/api/render/snippet/stat-card", {
        headers: { [CANVAS_ORIGINS_HEADER]: "http://[::1]:7300" },
      }),
    );
    expect(res.headers.get("content-security-policy")).not.toContain("frame-ancestors");
    expect(await res.text()).toContain('const CANVAS_ORIGINS = ["http://[::1]:7300"];');
  });

  test("anything but a loopback http origin is dropped from the list", async () => {
    const res = await app.fetch(
      new Request("http://localhost/api/render/snippet/stat-card", {
        headers: { [CANVAS_ORIGINS_HEADER]: "https://evil.example, http://127.0.0.1:7300;x" },
      }),
    );
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  test("each response gets a fresh nonce", async () => {
    const url = "http://localhost/api/render/snippet/stat-card";
    const a = (await app.fetch(new Request(url))).headers.get("content-security-policy");
    const b = (await app.fetch(new Request(url))).headers.get("content-security-policy");
    expect(a).not.toBe(b);
  });
});

describe("/api/render/snippet/:id (preview route)", () => {
  test("wraps the snippet in a centering Card so library previews don't pin top-left", async () => {
    const res = await app.fetch(new Request("http://localhost/api/render/snippet/stat-card"));
    expect(res.status).toBe(200);
    const html = await res.text();
    // The centering wrapper is marked with `data-velloo-snippet-preview`
    // and carries the flex / centering Tailwind classes. Asserting on
    // the data attribute is durable across class-string rewrites.
    expect(html).toContain('data-velloo-snippet-preview="true"');
    expect(html).toContain("items-center");
    expect(html).toContain("justify-center");
    // The wrapper carries padding so the snippet has breathing room.
    expect(html).toMatch(/p-\d/);
    // The snippet content itself still renders inside the wrapper.
    expect(html).toContain("Active users");
    expect(html).toContain("1,284");
  });

  test("an unbound param reads as $name, not as content it isn't", async () => {
    // The preview used to fill a required node slot with a Text node holding
    // the bare param name, so "sidebar" looked like copy the snippet ships.
    const res = await app.fetch(new Request("http://localhost/api/render/snippet/shell"));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("$title");
    expect(html).toContain("$sidebar");
    expect(html).not.toMatch(/>sidebar</);
  });

  test("404 for an unknown snippet id", async () => {
    const res = await app.fetch(new Request("http://localhost/api/render/snippet/no-such"));
    expect(res.status).toBe(404);
  });
});

describe("/api/render/snippet-body/:id (editor route)", () => {
  test("renders the snippet body without the centering wrapper", async () => {
    // Critical: the body route is used by the snippet editor view to
    // surface internal click paths. Wrapping the body in another node
    // would shift every reported path by +1 and silently break
    // Inspector-driven edits.
    const res = await app.fetch(new Request("http://localhost/api/render/snippet-body/stat-card"));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).not.toContain("data-velloo-snippet-preview");
    // The body's root node should have data-node-path="" — the
    // identity of the snippet body root.
    expect(html).toContain('data-node-path=""');
    // `$param` refs are substituted for *prop* positions, so the
    // defaults flow through to the rendered output.
    expect(html).toContain("Active users");
    expect(html).toContain("1,284");
  });

  test("tags an unbound slot the same way the library preview does", async () => {
    const res = await app.fetch(new Request("http://localhost/api/render/snippet-body/shell"));
    const html = await res.text();
    expect(html).toContain("$title");
    expect(html).toContain("$sidebar");
  });

  test("draws its own selection box — no board frame is doing it here", async () => {
    const editor = await (
      await app.fetch(new Request("http://localhost/api/render/snippet-body/shell"))
    ).text();
    expect(editor).toContain('style="--velloo-ring-select: 2px"');
    // The library preview is a thumbnail: nothing selects in it.
    const tile = await (
      await app.fetch(new Request("http://localhost/api/render/snippet/shell"))
    ).text();
    expect(tile).not.toContain("--velloo-ring-select: 2px");
  });

  test("404 for an unknown snippet id", async () => {
    const res = await app.fetch(new Request("http://localhost/api/render/snippet-body/no-such"));
    expect(res.status).toBe(404);
  });
});

describe("a render that fails outright", () => {
  // A frame is an iframe, so a body-less error status shows as a blank rect —
  // indistinguishable from a screen that draws nothing. These routes answer
  // with a document instead, and the status stays honest for the canvas.
  test("answers 500 with a document naming the screen and the underlying error", async () => {
    const res = await app.fetch(new Request("http://localhost/api/render/broken"));
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("This screen didn't render");
    expect(html).toContain("Broken screen");
    expect(html).toContain("appears outside a snippet body");
  });

  // The counter-case, and the reason the list of failures this route can't
  // draw around is now so short: a `$ref` naming nothing is one node's problem,
  // and the guard answers it with one node's placeholder.
  test("a screen with an unknown $ref draws, with the missing component stood in for", async () => {
    const res = await app.fetch(new Request("http://localhost/api/render/unknown"));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('data-velloo-render-error="NotARealComponent"');
    expect(html).not.toContain("This screen didn't render");
  });

  test("carries no Tailwind or theme CSS — it has to render when the screen can't", async () => {
    const res = await app.fetch(new Request("http://localhost/api/render/broken"));
    const html = await res.text();
    expect(html).not.toContain("--velloo");
  });

  test("its one script answers the frame's handshake with the headline, under the nonce", async () => {
    // The canvas is on another origin and can't read the document, so the
    // error has to be told to it.
    const res = await app.fetch(new Request("http://localhost/api/render/broken"));
    const nonce = /'nonce-([^']+)'/.exec(res.headers.get("content-security-policy") ?? "")?.[1];
    const html = await res.text();
    const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)].map((m) => m[1] ?? "");
    expect(scripts).toEqual([` nonce="${nonce}"`]);
    expect(html).toContain("renderError: meta ? meta.getAttribute('content')");
    expect(html).toContain("fromCanvas(ev)");
  });

  test("follows the frame's light/dark mode", async () => {
    const light = await (await app.fetch(new Request("http://localhost/api/render/broken"))).text();
    const dark = await (
      await app.fetch(new Request("http://localhost/api/render/broken?mode=dark"))
    ).text();
    expect(light).toContain("color-scheme:light");
    expect(dark).toContain("color-scheme:dark");
  });

  test("draws the frames in the fixed brand duotone in both modes", async () => {
    // Guidelines §2.5: amber and coral are fixed — darkening them for contrast
    // on the light ground is misuse, not a mode adaptation. The grounds change
    // between modes; the mark does not.
    for (const url of [
      "http://localhost/api/render/broken",
      "http://localhost/api/render/broken?mode=dark",
    ]) {
      const html = await (await app.fetch(new Request(url))).text();
      expect(html).toContain("#FFAB1F");
      expect(html).toContain("#FF6F4D");
    }
  });

  test("escapes the error message so a throw can't inject markup", async () => {
    const res = await app.fetch(new Request("http://localhost/api/render/broken"));
    const html = await res.text();
    // The thrown message is interpolated into the <pre> verbatim — here it
    // quotes the offending markup, which must not arrive as markup.
    expect(html).toContain("&lt;b&gt;title&lt;/b&gt;");
    expect(html).not.toContain("<b>title</b>");
  });

  // The canvas can't read an iframe's status, so this tag is the only way the
  // tree pane learns that the frame beside it is an error page.
  test("names the failure in a meta tag for the canvas to read", async () => {
    const html = await (await app.fetch(new Request("http://localhost/api/render/broken"))).text();
    expect(html).toContain(
      '<meta name="velloo-render-error" content="This screen didn\'t render">',
    );
  });
});

describe("/api/live/bundle.js (live-island bundle)", () => {
  test("serves a valid JS module (empty when no live extensions)", async () => {
    const res = await app.fetch(new Request("http://localhost/api/live/bundle.js"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/javascript");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.text();
    expect(body).toContain("export const components");
  });

  test("sets a permissive CORS header so screenshot/compare can import it cross-origin", async () => {
    // The screenshot path renders via Playwright setContent (opaque origin) and
    // imports this module via <base href>; ES module imports are CORS-gated, so
    // without the wildcard the live nodes silently fall back to placeholders.
    const res = await app.fetch(new Request("http://localhost/api/live/bundle.js"));
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });
});
