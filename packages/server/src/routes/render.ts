import { randomBytes } from "node:crypto";
import { ok, type Result } from "@velloo/result";
import type { Screen, Theme, Viewport } from "@velloo/schema";
import { type Context, Hono } from "hono";
import { themeByName } from "../design-folder.ts";
import type { CanvasBundler } from "../live/canvas-bundler.ts";
import type { LiveBundler } from "../live/component-bundler.ts";
import { liveExtensions } from "../live/component-bundler.ts";
import { makeCanvasBundle } from "../mcp/tools/screenshot-helpers.ts";
import type { DaemonContext } from "../mutations/index.ts";
import {
  componentPreview,
  type PreviewError,
  type PreviewScreen,
  repoPreview,
  snippetBodyPreview,
  snippetPreview,
  specimenPreview,
} from "../preview-screens.ts";
import { frameErrorDocument, renderFrame } from "../render-frame.ts";
import { canvasOriginsOf } from "../render-origin.ts";
import { proposalTheme } from "../sketchbook/sketchbook.ts";
import { StylesheetStore } from "../styles/stylesheet-store.ts";
import type { TailwindJit } from "../styles/tailwind-jit.ts";

/**
 * Rendered documents inline design-authored SVG behind a sanitizer, and the
 * daemon's `/api/*` routes are unauthenticated. Only scripts carrying this
 * response's nonce run — the inline runtimes — and `'strict-dynamic'` extends
 * that trust to what they load (the live and canvas bundles, by `import()`), so
 * a sanitizer bypass has nothing to execute. Styles, fonts and images stay
 * unrestricted: designs load Google Fonts and remote imagery.
 *
 * They are meant to be framed only from the render origin, a port of their own,
 * so design and repository code never shares an origin with the canvas
 * (render-origin.ts), and only by the canvas itself: `frame-ancestors` names
 * the exact canvas origins the render origin passes along. Fetched from the
 * canvas port they name none and are `frame-ancestors 'none'` — otherwise a
 * framed document could navigate itself back onto the canvas's origin and reach
 * into it. CSP can't name an IPv6 host (Chromium reads `http://[::1]:7300` as
 * `'none'`), so a canvas reached at one is passed along only for the frame's
 * own load, which its Referer ties to that canvas (`framersFor`); then the
 * directive is left off for that one response, and nothing else can get it. `sandbox` keeps
 * the documents' own origin (`allow-same-origin` is the render origin, not the
 * canvas's) so host components' storage and module imports work, and takes top
 * navigation, popups, dialogs and form submission away.
 */
function renderCsp(nonce: string, canvasOrigins: readonly string[]): string {
  const nameable = canvasOrigins.every((o) => !o.includes("["));
  return [
    `script-src 'nonce-${nonce}' 'strict-dynamic' 'report-sample'`,
    "object-src 'none'",
    "base-uri 'none'",
    ...(canvasOrigins.length === 0
      ? ["frame-ancestors 'none'"]
      : nameable
        ? [`frame-ancestors ${canvasOrigins.join(" ")}`]
        : []),
    "sandbox allow-scripts allow-same-origin",
  ].join("; ");
}

/**
 * Render a screen as standalone HTML. The viewport size for responsive Tailwind
 * comes from query params (?w=...&h=...) — defaults to the first viewport
 * preset if missing. Used by the canvas to mount a screen inside each frame
 * iframe at the frame's current size.
 */
export function createRenderRouter(
  ctxFor: () => DaemonContext,
  jit: TailwindJit,
  bundler: LiveBundler,
  canvasBundler: CanvasBundler,
): Hono {
  const r = new Hono();
  const stylesheets = new StylesheetStore();

  /**
   * The compiled Tailwind sheet every preview links. Named by its content, so
   * a URL means one sheet forever and the browser can keep it as long as it
   * likes; one no longer kept is gone, never replaced by another.
   */
  r.get("/stylesheet/:file", (c) => {
    const css = stylesheets.get(c.req.param("file"));
    if (css === undefined) return c.text("stylesheet not found", 404);
    return c.body(css, 200, {
      "Content-Type": "text/css; charset=utf-8",
      "Cache-Control": "public, max-age=31536000, immutable",
    });
  });

  /**
   * Root-relative live-island bundle URL, or undefined when the folder has
   * no `render:"live"` extensions. Cache-busted by the bundler version so a
   * host edit re-fetches. Folder-scoped, so it's the same for every screen.
   */
  const liveBundleUrl = (ctx: DaemonContext): string | undefined =>
    Object.keys(liveExtensions(ctx.folder.config.extensions)).length > 0
      ? `/api/live/bundle.js?v=${bundler.version}`
      : undefined;

  /**
   * The client-mount wiring for a screen — the same decision screenshots,
   * compare and export make (see `screenMount`), so what the canvas shows is
   * what every capture shows.
   */
  const canvasBundleFor = (ctx: DaemonContext) => makeCanvasBundle(ctx, canvasBundler);

  const parseViewport = (c: Context, dw: number, dh: number): Viewport => ({
    w: Number(c.req.query("w")) || dw,
    h: Number(c.req.query("h")) || dh,
  });

  /**
   * The shared tail of every preview route: JIT css → theme (`?theme`) →
   * dark (`?mode`) → renderScreen → HTML, with what the render guard could not
   * contain as a 500 error document.
   * `owner` picks the registry/pass owner when it isn't the rendered screen
   * (snippet previews resolve their snippet's library); `mounts` mounts the
   * installed-component bundle, and `liveIslands` the live-island one.
   */
  const renderPreview = async (
    c: Context,
    opts: {
      ctx: DaemonContext;
      screen: Screen;
      viewport: Viewport;
      owner?: PreviewScreen["owner"];
      mounts: boolean;
      liveIslands?: boolean;
      selectionRing?: boolean;
      candidates?: string[];
      /** A theme that exists only in memory, rendered instead of `?theme`'s. */
      theme?: Theme;
    },
  ): Promise<Response> => {
    const { ctx, screen, viewport } = opts;
    const f = ctx.folder;
    const owner = opts.owner ?? screen;
    const dark = c.req.query("mode") === "dark";
    const nonce = randomBytes(16).toString("base64");
    const canvasOrigins = canvasOriginsOf(c.req.raw);
    const headers: Record<string, string> = {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": renderCsp(nonce, canvasOrigins),
    };
    if (canvasOrigins.length === 0) headers["X-Frame-Options"] = "DENY";
    try {
      const snapshotCss = await jit.build(opts.candidates);
      const theme = opts.theme ?? themeByName(f, c.req.query("theme"));
      const canvasBundle = opts.mounts
        ? await canvasBundleFor(ctx)(screen, theme, dark)
        : undefined;
      const html = await renderFrame(ctx, {
        screen,
        theme,
        dark,
        viewport,
        snapshotCss,
        // A folder with no Tailwind has nothing to link.
        ...(snapshotCss
          ? { snapshotCssHref: `/api/render/stylesheet/${stylesheets.put(snapshotCss)}` }
          : {}),
        nonce,
        canvasOrigins,
        owner,
        ...(opts.liveIslands ? { liveBundleUrl: liveBundleUrl(ctx) } : {}),
        ...(canvasBundle ? { canvasBundle } : {}),
        ...(opts.selectionRing ? { selectionRing: true } : {}),
      });
      return c.body(html, 200, headers);
    } catch (err) {
      // Statuses stay as they were — the canvas reads them — but the body is
      // something a person can act on rather than a blank rect.
      return c.body(
        frameErrorDocument(err, screen.name, dark, { nonce, canvasOrigins }),
        500,
        headers,
      );
    }
  };

  /** One of the previews built in memory (`preview-screens.ts`), or why there is none. */
  const respond = (
    c: Context,
    ctx: DaemonContext,
    built: Result<PreviewScreen, PreviewError>,
    extra: { theme?: Theme; liveIslands?: boolean; candidates?: string[] } = {},
  ): Promise<Response> | Response => {
    if (!built.ok) return c.json({ error: built.error.message }, built.error.status);
    // Compiling a tile's own class names would skip the shared stylesheet, and a
    // Library page asks for dozens of tiles.
    const { viewport, candidates: _own, ...preview } = built.value;
    return renderPreview(c, {
      ctx,
      ...preview,
      viewport: parseViewport(c, viewport.w, viewport.h),
      ...extra,
    });
  };

  // Routed before `/:screenId`, which would otherwise take these as screens.
  r.get("/snippet/:snippetId", (c) => {
    const ctx = ctxFor();
    return respond(c, ctx, snippetPreview(ctx, c.req.param("snippetId")));
  });

  r.get("/snippet-body/:snippetId", (c) => {
    const ctx = ctxFor();
    return respond(c, ctx, snippetBodyPreview(ctx, c.req.param("snippetId")));
  });

  r.get("/component/:componentId", (c) => {
    const ctx = ctxFor();
    return respond(c, ctx, componentPreview(ctx, c.req.param("componentId"), c.req.query("props")));
  });

  r.get("/repo/:componentId", async (c) => {
    const ctx = ctxFor();
    const state = Number(c.req.query("state") ?? 0);
    return respond(c, ctx, await repoPreview(ctx, c.req.param("componentId"), state));
  });

  /**
   * The design-language specimen: generated on request, never stored. It
   * mounts like a board frame does, so a folder whose library renders from the
   * app's own files shows those here too.
   */
  r.get("/specimen", async (c) => {
    const ctx = ctxFor();
    // A Look sketchbook's direction: its proposed tokens over the theme, in
    // memory only, so a proposal is judged on real components before it is kept.
    const sketchbook = c.req.query("sketchbook");
    let theme: Theme | undefined;
    if (sketchbook) {
      const proposed = await proposalTheme(
        ctx,
        sketchbook,
        c.req.query("direction") ?? "",
        c.req.query("theme"),
      );
      if (!proposed.ok) return c.json({ error: proposed.error }, 404);
      theme = proposed.value;
    }
    const specimen = await specimenPreview(ctx, c.req.query("theme"), theme);
    return respond(c, ctx, ok(specimen), {
      liveIslands: true,
      candidates: specimen.candidates,
      ...(theme ? { theme } : {}),
    });
  });

  /**
   * A small picture of a screen as a frame shows it, for a board zoomed out
   * too far for a live page in every frame. 404 where none can be taken — no
   * headless browser installed, or a render that fails — and the canvas keeps
   * its plain stand-in. The query is the frame's own render URL's.
   */
  r.get("/picture/:screenId", async (c) => {
    const ctx = ctxFor();
    const f = ctx.folder;
    const screen = f.screens.get(c.req.param("screenId"));
    if (!screen || !ctx.pictures) return c.json({ error: "no picture" }, 404);
    const preset = f.config.viewportPresets[0] ?? { name: "default", w: 1440, h: 900 };
    const viewport = parseViewport(c, preset.w, preset.h);
    const theme = themeByName(f, c.req.query("theme"));
    const jpeg = await ctx.pictures.picture(
      ctx,
      screen,
      theme,
      c.req.query("mode") === "dark",
      viewport,
    );
    if (!jpeg) return c.json({ error: "no picture" }, 404);
    // Revalidated every time: the URL's version counter starts over with each
    // canvas session, so the same URL can name an older picture of the screen.
    const etag = `"${Bun.hash(jpeg).toString(36)}"`;
    const headers = { ETag: etag, "Cache-Control": "private, no-cache" };
    if (c.req.header("If-None-Match") === etag) return c.body(null, 304, headers);
    return c.body(new Uint8Array(jpeg), 200, { ...headers, "Content-Type": "image/jpeg" });
  });

  r.get("/:screenId", async (c) => {
    const ctx = ctxFor();
    const f = ctx.folder;
    const screen = f.screens.get(c.req.param("screenId"));
    if (!screen) return c.json({ error: "screen not found" }, 404);

    const preset = f.config.viewportPresets[0] ?? { name: "default", w: 1440, h: 900 };
    const viewport = parseViewport(c, preset.w, preset.h);

    return renderPreview(c, { ctx, screen, viewport, mounts: true, liveIslands: true });
  });

  return r;
}
