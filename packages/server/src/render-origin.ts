import { HOST_FILES_PREFIX } from "@velloo/renderer";
import { hostIsLoopback } from "./security.ts";

/**
 * The render origin: a second loopback port that serves the documents the
 * canvas shows in its frames, and nothing else.
 *
 * Those documents run design-authored markup, live islands and the host app's
 * own components. On the canvas's origin, any of that could reach into
 * `parent.document` — press approve on an agent's request, publish, edit the
 * design — or call the unauthenticated `/api/*` directly. On an origin of
 * their own they can do neither: the browser keeps them out of the canvas's
 * DOM, and the canvas's API refuses a request whose `Origin` is not the canvas
 * itself (`requestIsLocal`). What a rendered document needs from here is a
 * handful of reads — its own render, the bundles it imports, the host's files
 * and the design's assets — plus the client mount's diagnostics beacon.
 *
 * A real origin rather than an opaque sandbox, because host components keep
 * working there: `localStorage`, module imports and webfonts all behave as they
 * do in the app.
 */

/**
 * How the render origin tells the render routes which canvas origins may frame
 * a document and open its channel. Set only here, on requests to the render
 * port; the canvas port strips it, so a document fetched there names no framer
 * at all and is served `frame-ancestors 'none'`. A browser can't put a header
 * on a navigation, and a cross-origin fetch carrying one is preflighted, which
 * the daemon never answers.
 */
export const CANVAS_ORIGINS_HEADER = "x-velloo-canvas-origins";

/** The canvas page's mark on its `/api/render-origin` request (canvas `render-origin.ts`). */
export const CANVAS_REQUEST_HEADER = "x-velloo-canvas";

const LOOPBACK_ORIGIN = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}$/;

/** The canvas origins a render request carries; [] on the canvas port. */
export function canvasOriginsOf(req: Request): string[] {
  const raw = req.headers.get(CANVAS_ORIGINS_HEADER);
  if (!raw) return [];
  return raw
    .split(",")
    .map((o) => o.trim())
    .filter((o) => LOOPBACK_ORIGIN.test(o));
}

/** `req` with the canvas origins set to `origins`, whatever it arrived with. */
export function withCanvasOriginsHeader(req: Request, origins: readonly string[]): Request {
  const headers = new Headers(req.headers);
  if (origins.length > 0) headers.set(CANVAS_ORIGINS_HEADER, origins.join(", "));
  else headers.delete(CANVAS_ORIGINS_HEADER);
  return new Request(req, { headers });
}

/**
 * Which of the canvas's origins may frame the document this request is for.
 *
 * CSP can't name an IPv6 host — Chromium reads `http://[::1]:7300` as
 * `'none'` — so a canvas reached at one can't be listed in `frame-ancestors`,
 * and listing it would mean leaving the directive off for every canvas. It is
 * only ever named for a request that comes from it: the frame's own load,
 * whose `Referer` the canvas page's default policy sets to its origin and no
 * other page can forge. Anything else — another site framing the document,
 * a request without a Referer — gets the nameable origins alone, which the
 * browser enforces, or none at all, which is `frame-ancestors 'none'`.
 */
export function framersFor(req: Request, canvasOrigins: readonly string[]): string[] {
  const from = refererOrigin(req);
  return canvasOrigins.filter((o) => !o.includes("[") || o === from);
}

function refererOrigin(req: Request): string | null {
  const referer = req.headers.get("referer");
  if (!referer) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
}

/** The GET routes a rendered document loads from, by exact path or prefix. */
const READS = new Set(["/api/canvas/bundle.js", "/api/live/bundle.js", "/api/live/bundle-app.js"]);
const READ_PREFIXES = ["/api/render/", `${HOST_FILES_PREFIX}/`];
/** The one write: the client mount reporting what failed to draw, by beacon. */
const DIAGNOSTICS = "/api/canvas/runtime-diagnostics";

export interface RenderOriginRoutes {
  /** The daemon's API app (its own loopback guard still applies). */
  api(req: Request): Response | Promise<Response>;
  /** The canvas's origins as it has been reached — the only pages that may frame these documents. */
  canvasOrigins(): readonly string[];
  /** The design's assets and an HTML design's root-relative host files; null ⇒ none. */
  files(req: Request): Promise<Response | null>;
}

export function renderOriginAllows(method: string, pathname: string): boolean {
  if (method === "POST") return pathname === DIAGNOSTICS;
  if (method !== "GET" && method !== "HEAD") return false;
  return READS.has(pathname) || READ_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export async function serveRenderOrigin(
  req: Request,
  routes: RenderOriginRoutes,
): Promise<Response> {
  const url = new URL(req.url);
  if (!hostIsLoopback(url.host)) return new Response("forbidden", { status: 403 });
  if (url.pathname.startsWith("/api/") || url.pathname === "/ws") {
    if (!renderOriginAllows(req.method, url.pathname)) {
      return new Response("forbidden: not a render route", { status: 403 });
    }
    return routes.api(withCanvasOriginsHeader(req, framersFor(req, routes.canvasOrigins())));
  }
  // Never the canvas app: served here it would share an origin with the very
  // documents this port exists to keep away from it.
  if (req.method === "GET" || req.method === "HEAD") {
    const file = await routes.files(req);
    if (file) return file;
  }
  return new Response("not found", { status: 404 });
}
