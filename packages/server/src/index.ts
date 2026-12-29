import { existsSync } from "node:fs";
import { extname, join, sep } from "node:path";
import { keyframesToCss } from "@velloo/codegen";
import type { FrameworkAdapter } from "@velloo/provider";
import { chromiumExecutable, chromiumInstallCmd } from "@velloo/renderer";
import {
  isCssIdent,
  sanitizeCssTokenValue,
  spacingCssTokens,
  typesetSafelist,
  typesetThemeTokens,
} from "@velloo/schema";
import type { ServerWebSocket } from "bun";
import type { ActivityEvent } from "./activity.ts";
import type { AgentAdapter } from "./agent/adapter.ts";
import { expandPrompt } from "./agent/context.ts";
import { agentLaunchFor } from "./agent/launch.ts";
import { defaultAgentAdapters } from "./agent/registry.ts";
import { AgentSessionManager, agentSessionsDir, legacyAgentSessionsDir } from "./agent/sessions.ts";
import { createApp } from "./app.ts";
import { Broadcaster } from "./broadcaster.ts";
import type { CanvasAuth, CanvasPublish, CloudAuth } from "./cloud.ts";
import { CommentSyncScheduler } from "./comment-sync.ts";
import {
  type DesignFolder,
  loadDesignFolder,
  reloadAnnotations,
  reloadBoard,
  reloadConfig,
  reloadNotes,
  reloadScreen,
  reloadSnippet,
  reloadTheme,
} from "./design-folder.ts";
import { createFrameFitter } from "./frame-fit.ts";
import { createFramePictures } from "./frame-pictures.ts";
import { ASSET_MIME } from "./fs.ts";
import { folderCanvasBundler } from "./live/canvas-bundler.ts";
import { LiveBundler, liveExtensions } from "./live/component-bundler.ts";
import { folderIdentity, LocalCommentsService } from "./local-comments.ts";
import {
  createMcpServer,
  createStdioMcpServer,
  type McpServerHandle,
  type StdioMcpServerHandle,
} from "./mcp/server.ts";
import type { SessionPublishing } from "./mcp/tools/publish.ts";
import {
  failedAppComponents,
  framePicture,
  measureContentHeight,
} from "./mcp/tools/screenshot-helpers.ts";
import type { MutationContext } from "./mutations/index.ts";
import { resolveProviders } from "./providers.ts";
import { PublishRequests } from "./publish-request.ts";
import { PublishRunner } from "./publish-run.ts";
import {
  CANVAS_ORIGINS_HEADER,
  CANVAS_REQUEST_HEADER,
  serveRenderOrigin,
  withCanvasOriginsHeader,
} from "./render-origin.ts";
import { createRepoComponents } from "./repo/store.ts";
import { hostAssetRequest } from "./routes/host-files.ts";
import type { AppRoutes } from "./routes/sketchbook.ts";
import { hostIsLoopback, requestIsLocal } from "./security.ts";
import { linkBuiltScreens } from "./sketchbook/sketchbook.ts";
import { findHostTailwindConfig } from "./styles/host-tailwind-config.ts";
import { TailwindJit } from "./styles/tailwind-jit.ts";
import type { CanvasUpdates } from "./updates.ts";
import {
  CONFIG_WATCH_PATH,
  type WatchEvent,
  type Watcher,
  watchDesignFolder,
  watchSourcePaths,
} from "./watcher.ts";

/**
 * How (and whether) to attach an MCP server. Omit for a canvas-only server
 * (`velloo run`). `http` listens on its own port; `stdio` binds this process's
 * stdin/stdout, so the process must be agent-spawned and keep stdout clean.
 */
export type McpTransportOptions =
  { transport: "http"; port?: number | undefined } | { transport: "stdio" };

export interface ServerOptions {
  folder: string;
  /** Canvas port. Default 7300; pass 0 for an OS-assigned free port. */
  port?: number | undefined;
  host?: string | undefined;
  /** Attach an MCP server to this process. Omit for canvas only. */
  mcp?: McpTransportOptions | undefined;
  /**
   * velloo-cloud credentials, resolved by the CLI from
   * `~/.velloo/credentials.json`. Enables the opt-in `send_feedback` tool.
   */
  cloud?: CloudAuth | undefined;
  /**
   * Live login state + logout for the canvas account menu, provided by the CLI.
   * Omit ⇒ the canvas reports logged out.
   */
  auth?: CanvasAuth | undefined;
  /**
   * Publish-to-cloud for the canvas, provided by the CLI (it owns the
   * credential and the cloud transport). Omit ⇒ the canvas can't publish.
   */
  publish?: CanvasPublish | undefined;
  /**
   * Self-update for the canvas menu, provided by the CLI (it alone knows how
   * this velloo was installed). Omit ⇒ the canvas offers no upgrade.
   */
  updates?: CanvasUpdates | undefined;
  /**
   * Directory holding the built canvas SPA, resolved by the CLI (which owns
   * the canvas dependency). Omit ⇒ `/` answers with a "canvas not built" page,
   * which is all an MCP-only server needs.
   */
  canvasDist?: string | undefined;
  /**
   * The local CLI agents the canvas's Agent tab can run. Omit for the installed
   * ones Velloo has adapters for; pass `[]` to turn the tab off.
   */
  agentAdapters?: AgentAdapter[] | undefined;
  /**
   * The command that runs `velloo mcp` for this design — how an agent whose
   * MCP config can only hold a stdio server reaches this daemon. Provided by
   * the CLI, which alone knows how this velloo was installed.
   */
  agentMcpCommand?: string[] | undefined;
  /** The environment that command needs to find this daemon (its cloud). */
  agentMcpEnv?: Record<string, string> | undefined;
  /**
   * The app's routes, for the pages the sketchbook offers to redesign.
   * Provided by the CLI, which owns the route scanner. Omit ⇒ no routes.
   */
  appRoutes?: AppRoutes | undefined;
}

export interface ServerHandle {
  url: string;
  port: number;
  /** Present only when an HTTP MCP transport was attached. */
  mcpUrl?: string | undefined;
  mcpPort?: number | undefined;
  /**
   * What keeps the daemon up, for idle-shutdown decisions: canvas sockets, MCP
   * sessions of clients outside it, and Agent-tab sessions at work. An agent
   * the daemon started is not an outside client — its MCP session isn't
   * counted, and while it is idle neither is the agent.
   */
  connections(): { canvas: number; mcp: number; agents: number };
  close(): Promise<void>;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

/**
 * The canvas app's own policy. Nothing frames it — its iframes hold rendered
 * designs, which carry their own `frame-ancestors 'self'` — and a page that
 * could frame it could steer clicks onto agent approvals or publish. Scripts
 * by origin: the built `index.html` has no inline script (the pre-paint theme
 * script is `/theme-boot.js` for exactly this), and the bundle is cached
 * static HTML that no per-response nonce could reach.
 */
const CANVAS_APP_CSP = [
  "script-src 'self' 'report-sample'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join("; ");

/** Headers for a file of the canvas bundle; documents also get the framing policy. */
function canvasAppHeaders(contentType: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
  };
  if (contentType.startsWith("text/html")) {
    headers["Content-Security-Policy"] = CANVAS_APP_CSP;
    headers["X-Frame-Options"] = "DENY";
  }
  return headers;
}

async function serveStatic(req: Request, canvasDist: string): Promise<Response | null> {
  const url = new URL(req.url);
  const requested = url.pathname === "/" ? "/index.html" : url.pathname;
  const fsPath = join(canvasDist, requested);
  if (!(fsPath === canvasDist || fsPath.startsWith(canvasDist + sep)) || !existsSync(fsPath))
    return null;
  const file = Bun.file(fsPath);
  if (!(await file.exists())) return null;
  const type = MIME[extname(fsPath)] ?? "application/octet-stream";
  return new Response(file, { headers: canvasAppHeaders(type) });
}

/**
 * Mirror the folder themes' font roles and raw color palette into a Tailwind
 * @theme block so `font-<role>` and scale/role color utilities (`bg-primary-600`,
 * `text-success-500`) compile. Values are overridden at render time by
 * themeToCss's :root vars; the JIT only needs the token to exist so the
 * utility is generated when a className references it.
 */
export function extraThemeBlock(folder: DesignFolder): string {
  // Merge across every named theme so utilities compile for whichever theme a
  // board renders with — values are overridden per render by themeToCss.
  const fonts: Record<string, string> = {};
  const palette: Record<string, string> = {};
  const spacing: Record<string, string> = {};
  const shadows: Record<string, string> = {};
  const animation: Record<string, string> = {};
  const keyframes: Record<string, Record<string, Record<string, string>>> = {};
  for (const theme of folder.themes.values()) {
    for (const [role, stack] of Object.entries(theme.typography.fontFamily ?? {})) {
      fonts[role] = stack;
    }
    for (const [name, value] of Object.entries(theme.palette ?? {})) palette[name] = value;
    // A name defined only in dark still needs its utility generated; the light
    // value is a placeholder the render-time :root/.dark vars override.
    for (const [name, value] of Object.entries(theme.paletteDark ?? {})) palette[name] ??= value;
    // Named spacing tokens (`--spacing-icon-rail`) make `w-icon-rail` / `h-header`
    // / `p-sidebar` compile — Tailwind v4 derives every spacing utility from them.
    for (const [name, value] of spacingCssTokens(theme.spacing)) spacing[name] = String(value);
    for (const [name, value] of Object.entries(theme.shadows ?? {})) {
      if (typeof value === "string" || typeof value === "number") shadows[name] = String(value);
    }
    for (const [name, value] of Object.entries(theme.animation ?? {})) animation[name] = value;
    for (const [name, steps] of Object.entries(theme.keyframes ?? {})) keyframes[name] = steps;
  }
  const lines = [
    ...Object.entries(fonts)
      .filter(([role]) => isCssIdent(role))
      .map(([role, stack]) => `  --font-${role}: ${sanitizeCssTokenValue(stack)};`),
    ...Object.entries(palette).map(([name, value]) => `  --color-${name}: ${value};`),
    ...Object.entries(spacing).map(([name, value]) => `  --spacing-${name}: ${value};`),
    ...Object.entries(shadows).map(([name, value]) => `  --shadow-${name}: ${value};`),
    ...Object.entries(animation).map(([name, value]) => `  --animate-${name}: ${value};`),
    // The typeset scale. Placeholder values — every one is overridden per render
    // by themeToCss; the JIT only needs the token to exist so `text-h1` and
    // friends are generated.
    ...typesetThemeTokens(),
  ];
  const keyframesCss = keyframesToCss(
    Object.keys(keyframes).length > 0 ? keyframes : undefined,
    "  ",
  );
  // The typeset ladder's class literals live in @velloo/schema (a `.ts` module
  // the oxide scanner never reads) and no screen JSON references them, so
  // safelist them explicitly. This is what let the ladder stop being duplicated
  // into `heading.tsx` purely to be scanned.
  const safelist = typesetSafelist()
    .map((pattern) => `@source inline("${pattern}");`)
    .join("\n");
  const themeBlock =
    lines.length === 0 && keyframesCss === ""
      ? ""
      : `@theme {\n${[...lines, keyframesCss].filter(Boolean).join("\n")}\n}`;
  return [safelist, themeBlock].filter(Boolean).join("\n\n");
}

/**
 * Serve the design folder's assets/ directory at /assets/*.
 *
 * Null on a miss, because /assets/ is a SHARED namespace: the canvas's own
 * Vite bundles ship at /assets/index-*.js, so anything not found here has to
 * fall through to the dist handler. `serveNonApi` turns the eventual miss into
 * a 404.
 */
export async function serveFolderAsset(req: Request, folderRoot: string): Promise<Response | null> {
  const url = new URL(req.url);
  if (!url.pathname.startsWith("/assets/")) return null;
  const fsPath = join(folderRoot, decodeURIComponent(url.pathname));
  if (!fsPath.startsWith(join(folderRoot, "assets") + sep)) return null;
  const file = Bun.file(fsPath);
  if (!(await file.exists())) return null;
  // Folder assets are restricted to image/font types on write (fs.ts allowlist);
  // anything else pre-dating the allowlist (or hand-placed) is served inert as a
  // download, never as active content (text/html, text/javascript) from the
  // canvas origin.
  const assetType = ASSET_MIME[extname(fsPath).toLowerCase()];
  const headers: Record<string, string> = {
    "Content-Type": assetType ?? "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
  };
  if (!assetType) {
    headers["Content-Disposition"] = "attachment";
  }
  // Assets share the canvas origin, and an SVG *navigated to directly* is a
  // document whose scripts would run there. `<img>`/CSS embedding never runs
  // script, so a script-inert CSP costs nothing and closes the direct path —
  // for cloud-generated art (sanitized upstream, re-checked in
  // cloud-generate.ts) and anything else that lands in assets/.
  if (assetType === "image/svg+xml") {
    headers["Content-Security-Policy"] = "script-src 'none'";
  }
  return new Response(file, { headers });
}

/**
 * Everything that isn't /api/*: the folder's assets, then the canvas bundle,
 * then the SPA.
 *
 * The last step is why this is one function. /assets/* is a file namespace,
 * not an app route, so a miss there must be a 404 — falling through to the SPA
 * answered 200 with index.html, which an `<img>` renders as a broken image
 * indistinguishable from a corrupt file, and which makes any existence check
 * (a deleted asset, a typo'd src) silently succeed.
 */
export async function serveNonApi(
  req: Request,
  folderRoot: string,
  canvasDist: string | undefined,
  /** Answers a design document's root-relative host URL (HTML/htmx designs); null ⇒ not one. */
  hostAsset?: (req: Request) => Promise<Response> | null,
): Promise<Response> {
  const assetResponse = await serveFolderAsset(req, folderRoot);
  if (assetResponse) return assetResponse;

  const staticResponse = canvasDist ? await serveStatic(req, canvasDist) : null;
  if (staticResponse) return staticResponse;

  const hostResponse = hostAsset?.(req);
  if (hostResponse) return hostResponse;

  if (new URL(req.url).pathname.startsWith("/assets/")) {
    return new Response("asset not found", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  if (req.method === "GET") return serveSpaFallback(canvasDist);
  return new Response("Not found", { status: 404 });
}

/**
 * The canvas bundle and its SPA fallback, for a server with no design behind
 * it — `velloo init`'s setup page, which runs before the design exists.
 */
export async function serveCanvasApp(req: Request, canvasDist: string): Promise<Response> {
  const staticResponse = await serveStatic(req, canvasDist);
  if (staticResponse) return staticResponse;
  if (req.method === "GET") return serveSpaFallback(canvasDist);
  return new Response("Not found", { status: 404 });
}

async function serveSpaFallback(canvasDist: string | undefined): Promise<Response> {
  const file = canvasDist ? Bun.file(join(canvasDist, "index.html")) : null;
  if (file && (await file.exists())) {
    return new Response(file, { headers: canvasAppHeaders("text/html; charset=utf-8") });
  }
  return new Response(
    "<!doctype html><h1>Velloo canvas not built</h1>" +
      "<p>Run <code>bun run --cwd packages/canvas build</code> from the repo root.</p>",
    { status: 200, headers: canvasAppHeaders("text/html; charset=utf-8") },
  );
}

export async function createServer(opts: ServerOptions): Promise<ServerHandle> {
  const folder: DesignFolder = await loadDesignFolder(opts.folder);
  const { providers, defaultProvider } = await resolveProviders(folder.config, folder.root);
  const broadcaster = new Broadcaster();
  const bundler = new LiveBundler(
    folder.root,
    () => folder.config,
    () => liveExtensions(folder.config.extensions),
  );
  const repo = createRepoComponents(folder, providers);
  const canvasBundler = folderCanvasBundler(folder, providers, repo, false);
  const sourceDirs = () => [
    ...bundler.hostSourceDirs(),
    ...canvasBundler.sourceDirs(Object.keys(providers)),
  ];
  const jit = new TailwindJit(
    Object.values(providers),
    join(folder.root, "screens"),
    undefined,
    () => extraThemeBlock(folder),
    () => sourceDirs(),
    () => findHostTailwindConfig(folder.root, folder.config.hostApp),
    folder.config.styling?.framework,
  );
  const broadcast = (e: WatchEvent | ActivityEvent) => {
    if (e.type === "screen-changed" || e.type === "theme-changed" || e.type === "snippet-changed") {
      jit.invalidate();
    }
    // Whoever edited it — an agent or a person in the canvas — the frames
    // that follow this screen catch up with it.
    if (e.type === "screen-changed") ctx.frames?.later(e.screenId);
    // A screen landing on a sketchbook's build board may be one it forgot to record.
    if (e.type === "board-changed") void linkBuiltScreens(ctx, e.boardId).catch(() => {});
    // A Look's threads name it by its theme, so they follow a rename.
    if (e.type === "theme-changed" && e.renamed) {
      const { from, to } = e.renamed;
      void comments.renameLook(from, to).catch(() => {});
    }
    // A live extension was added/updated/removed — rebuild the bundle and
    // bump its version so the iframe re-fetches, and rescan Tailwind so the
    // new host component's utility classes compile. A host-source change
    // may have touched any of that, so it invalidates too.
    if (e.type === "config-changed" || e.type === "folder-reloaded") {
      bundler.invalidate();
      canvasBundler.invalidate();
      repo.invalidate();
      jit.invalidate();
      ctx.pictures?.invalidate();
    }
    // A config change can name new app roots (`hostApps`, a live extension's
    // app) whose source edits must refresh the canvas too.
    if (e.type === "config-changed") watchSources();
    broadcaster.broadcast(e);
  };
  const ctx: MutationContext = {
    folder,
    providers,
    defaultProvider,
    canvasBundler,
    repo,
    broadcast,
  };
  // Publishing borrows the daemon's warm pipeline — same folder, same resolved
  // providers, same compiled Tailwind the canvas is already rendering with.
  const publishRunner = opts.publish
    ? new PublishRunner(opts.publish, () => ({
        folder,
        providers,
        defaultProvider,
        snapshotCss: () => jit.build(),
      }))
    : undefined;
  const comments = new LocalCommentsService(() => ctx, undefined, opts.cloud, publishRunner);
  publishRunner?.setMigrator((threadIds, toSlug) => comments.migrate(threadIds, toSlug));
  const publishRequests = publishRunner && new PublishRequests(publishRunner, broadcast);
  const publishing: SessionPublishing = {
    requests: publishRequests,
    auth: opts.auth,
    canvasOpen: () => broadcaster.size() > 0,
  };
  // The MCP endpoint is bound after the app; sessions start later still.
  let httpMcp: McpServerHandle | undefined;
  const adapters = opts.agentAdapters ?? defaultAgentAdapters();
  const agents =
    adapters.length > 0
      ? new AgentSessionManager({
          adapters,
          broadcast: (frame) => broadcaster.broadcast(frame),
          launch: () =>
            agentLaunchFor(folder, httpMcp?.url, opts.agentMcpCommand, opts.agentMcpEnv),
          expand: (body) => expandPrompt(body, folder, (id) => comments.get(id).catch(() => null)),
          storeDir: agentSessionsDir(folderIdentity(folder), folder.root),
          legacyStoreDir: legacyAgentSessionsDir(folderIdentity(folder)),
        })
      : undefined;
  await agents?.load();
  const app = createApp(
    () => ctx,
    jit,
    bundler,
    canvasBundler,
    opts.auth,
    publishRunner,
    opts.cloud,
    comments,
    opts.updates,
    agents,
    opts.appRoutes,
    publishRequests,
  );

  // Refresh the machine-local projection of cloud-owned conversations. This
  // never writes annotations (or any other design-folder file).
  const commentSync = opts.cloud
    ? new CommentSyncScheduler(
        () => comments.refreshShared(),
        () => broadcaster.size(),
      )
    : undefined;

  let watcher: Watcher | null = null;
  let sourceWatcher: Watcher | null = null;
  let watchedSources = "";
  let closed = false;
  function watchSources(): void {
    if (closed) return;
    const dirs = [...new Set(sourceDirs())].sort();
    if (sourceWatcher && dirs.join("\n") === watchedSources) return;
    sourceWatcher?.close();
    watchedSources = dirs.join("\n");
    sourceWatcher = watchSourcePaths(dirs, (changed) => {
      // An attributed edit to app source rebuilds only what compiled or
      // cataloged that file; anything else (config, an unattributed poll hit)
      // still reloads everything.
      if (changed.length > 0 && changed.every((file) => !/\.(json|css)$/.test(file))) {
        repo.invalidate(changed);
        canvasBundler.invalidate(changed);
        bundler.invalidate();
        jit.invalidate();
        ctx.pictures?.invalidate();
        // Straight to clients: `broadcast` would invalidate everything again.
        broadcaster.broadcast({ type: "folder-reloaded" });
        return;
      }
      broadcast({ type: "folder-reloaded" });
    });
  }
  watchSources();
  watcher = watchDesignFolder(folder.root, async (event, path) => {
    try {
      if (path === CONFIG_WATCH_PATH) {
        const reload = await reloadConfig(folder);
        if (reload.needsRestart.length > 0) {
          console.error(
            `velloo: .design/config.json changed ${reload.needsRestart.join(", ")}, which the canvas ` +
              "resolved at startup — restart it (velloo stop, then velloo run) to apply those. " +
              "The rest of the edit is live.",
          );
        }
        if (!reload.changed) return;
      } else if (event.type === "screen-changed") {
        await reloadScreen(folder, event.screenId);
      } else if (event.type === "board-changed") {
        await reloadBoard(folder, event.boardId);
      } else if (event.type === "theme-changed") {
        await reloadTheme(folder);
      } else if (event.type === "snippet-changed") {
        await reloadSnippet(folder, event.snippetId);
      } else if (event.type === "annotations-changed") {
        await reloadAnnotations(folder, event.screenId);
      } else if (event.type === "notes-changed") {
        await reloadNotes(folder, event.boardId);
      }
      broadcast(event);
    } catch (err) {
      console.error("velloo: failed to reload after change:", err);
      // The file on disk changed but the in-memory state didn't — tell
      // clients instead of letting them keep rendering stale state.
      broadcast({
        type: "reload-error",
        source: event.type,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // An HTML design's root-relative host URLs, answered from its stored copies.
  const hostAsset = (request: Request): Promise<Response> | null => {
    if (!Object.values(ctx.providers).some((p) => (p as FrameworkAdapter).hostStylesheets)) {
      return null;
    }
    const hostRequest = hostAssetRequest(request);
    return hostRequest ? Promise.resolve(app.fetch(hostRequest)) : null;
  };

  const hostname = opts.host ?? "127.0.0.1";
  const hostLiteral = hostname.includes(":") ? `[${hostname}]` : hostname;
  // The canvas's origins as it has actually been reached — its bound address,
  // plus every loopback name a canvas has asked for the render origin from
  // (`localhost` for `127.0.0.1`, the Vite dev server's port). Only these may
  // frame a render document or open its channel.
  const canvasOrigins = new Set<string>();

  // A start that fails stops what it started. The watchers above run before any
  // port is bound, and one left behind went on reading the design folder —
  // after a daemon retrying a taken port, or a test, had moved on or removed it.
  const abandonStart = (): void => {
    closed = true;
    commentSync?.stop();
    watcher?.close();
    sourceWatcher?.close();
  };

  let server: ReturnType<typeof Bun.serve>;
  try {
    server = Bun.serve({
      port: opts.port ?? 7300,
      hostname,
      async fetch(incoming: Request, srv): Promise<Response | undefined> {
        // Only the render port may say who frames a render document; here it
        // frames nothing (see CANVAS_ORIGINS_HEADER).
        const req = incoming.headers.has(CANVAS_ORIGINS_HEADER)
          ? withCanvasOriginsHeader(incoming, [])
          : incoming;
        const url = new URL(req.url);

        if (url.pathname === "/api/render-origin") {
          // Asking registers the asker as a canvas origin, so only the canvas's
          // own page may. It marks its request with a header of its own: a page
          // elsewhere can't add one to a plain cross-site GET, and adding one to
          // a fetch makes it a CORS request whose preflight the daemon never
          // answers. Unlike Fetch Metadata, every browser sends it (Safari before
          // 16.4 has none). Where Fetch Metadata is sent, it must agree.
          const site = req.headers.get("sec-fetch-site");
          if (
            !requestIsLocal({ host: url.host, origin: req.headers.get("origin") }) ||
            req.headers.get(CANVAS_REQUEST_HEADER) !== "1" ||
            (site !== null && site !== "same-origin")
          ) {
            return new Response("forbidden", { status: 403 });
          }
          canvasOrigins.add(`http://${url.host}`);
          return Response.json({ origin: renderOrigin });
        }

        if (url.pathname === "/ws") {
          // Same loopback guard as the API: a cross-origin page must not be able
          // to open the broadcast channel and observe design-change events.
          if (!requestIsLocal({ host: url.host, origin: req.headers.get("origin") })) {
            return new Response("forbidden", { status: 403 });
          }
          if (srv.upgrade(req, { data: {} })) return undefined;
          return new Response("expected websocket upgrade", { status: 400 });
        }

        if (url.pathname.startsWith("/api/")) {
          return app.fetch(req);
        }

        // Static reads only need the rebinding guard: headless screenshot pages
        // fetch fonts and images from here with an opaque `Origin: null`.
        if (!hostIsLoopback(url.host)) return new Response("forbidden", { status: 403 });
        return serveNonApi(req, folder.root, opts.canvasDist, hostAsset);
      },
      websocket: {
        open(ws: ServerWebSocket<unknown>) {
          broadcaster.register(ws);
          commentSync?.watcherJoined();
        },
        close(ws: ServerWebSocket<unknown>) {
          broadcaster.unregister(ws);
        },
        message() {
          // Client-to-server WS messages are ignored; the channel is one-way.
        },
      },
    });
  } catch (err) {
    abandonStart();
    throw err;
  }

  // Frames load their documents from here, so design code never shares an
  // origin with the canvas (see render-origin.ts). Bound after the canvas,
  // whose port is the one that can be taken: a daemon retrying a failed start
  // must not leave a listener behind still serving this folder's renders.
  let renderServer: ReturnType<typeof Bun.serve>;
  try {
    renderServer = Bun.serve({
      port: 0,
      hostname,
      fetch: (req: Request) =>
        serveRenderOrigin(req, {
          api: (request) => app.fetch(request),
          canvasOrigins: () => [...canvasOrigins],
          files: async (request) =>
            (await serveFolderAsset(request, folder.root)) ?? (await hostAsset(request)),
        }),
    });
  } catch (err) {
    abandonStart();
    server.stop(true);
    throw err;
  }
  const renderOrigin = `http://${hostLiteral}:${renderServer.port}`;

  const port = server.port ?? opts.port ?? 7300;
  canvasOrigins.add(`http://${hostLiteral}:${port}`);
  const assetOrigin = `http://${hostLiteral}:${port}/`;
  const captureDeps = { jit, bundler, canvasBundler, assetOrigin };
  ctx.frames = createFrameFitter(ctx, (screen, viewport) =>
    measureContentHeight(ctx, captureDeps, screen, viewport),
  );
  ctx.screenCheck = {
    browserInstalled: async () => (await chromiumExecutable()) !== null,
    installCommand: chromiumInstallCmd(),
    run: (screen) => failedAppComponents(ctx, captureDeps, screen),
  };
  ctx.pictures = createFramePictures((screen, theme, dark, viewport) =>
    framePicture(ctx, captureDeps, screen, theme, dark, viewport),
  );
  commentSync?.start();

  // MCP is optional and transport-pluggable. `velloo run` omits it (canvas
  // only); `velloo mcp` attaches stdio (default) or HTTP. Either way the MCP
  // reuses this ctx/jit/bundler, so screenshots resolve /assets against the
  // canvas above.
  let stdioMcp: StdioMcpServerHandle | undefined;
  try {
    if (opts.mcp?.transport === "http") {
      httpMcp = await createMcpServer(ctx, {
        port: opts.mcp.port ?? 7301,
        host: opts.host ?? "127.0.0.1",
        jit,
        bundler,
        canvasBundler,
        comments,
        assetOrigin,
        cloud: opts.cloud,
        publishing,
      });
    } else if (opts.mcp?.transport === "stdio") {
      stdioMcp = await createStdioMcpServer(ctx, {
        jit,
        bundler,
        canvasBundler,
        comments,
        assetOrigin,
        cloud: opts.cloud,
        publishing,
      });
    }
  } catch (err) {
    // Same as a failed bind: nothing of this attempt may outlive it.
    abandonStart();
    server.stop(true);
    renderServer.stop(true);
    throw err;
  }

  return {
    url: `http://${hostLiteral}:${port}`,
    port,
    mcpUrl: httpMcp?.url,
    mcpPort: httpMcp?.port,
    connections: () => ({
      canvas: broadcaster.size(),
      mcp: httpMcp?.sessions() ?? 0,
      agents: agents?.busyCount() ?? 0,
    }),
    async close() {
      commentSync?.stop();
      await agents?.closeAll();
      closed = true;
      watcher?.close();
      sourceWatcher?.close();
      await httpMcp?.close();
      await stdioMcp?.close();
      server.stop(true);
      renderServer.stop(true);
    },
  };
}

export type {
  BoardLimitReached,
  CanvasAccount,
  CanvasAuth,
  CanvasAuthStatus,
  CanvasCloudAccess,
  CanvasGuest,
  CanvasGuestInvite,
  CanvasGuests,
  CanvasLogin,
  CanvasPublish,
  CanvasPublishDestinations,
  CanvasPublishedBoard,
  CanvasPublishProgress,
  CanvasPublishRequest,
  CanvasPublishResult,
  CanvasPublishSlot,
  CloudAuth,
  PublishHost,
  SignInRequired,
} from "./cloud.ts";
export {
  asBoardLimit,
  asSignInRequired,
  boardLimitReached,
  componentsNotRendered,
  signInRequired,
} from "./cloud.ts";
export { SharedCommentsClient, type SharedRefreshResult } from "./cloud-comments.ts";
export type { DesignFolder } from "./design-folder.ts";
export {
  activeBoards,
  loadDesignFolder,
  orderedBoards,
  pinnedThemeForScreen,
  resolveNamedTheme,
} from "./design-folder.ts";
export { findDesignSystemIn } from "./design-system.ts";
export {
  type DesignEntry,
  type DesignPick,
  type DesignPickReason,
  type DesignSet,
  designRenameConflict,
  designsFor,
  type FoundRepoManifest,
  findDesigns,
  findOwningManifest,
  followDesignRename,
  pickDesign,
  readRepoManifestAt,
  recordedDesignName,
} from "./designs.ts";
export {
  codegenTargetFor,
  type EmitFrameworkContext,
  emitFrameworkContextFor,
} from "./emit-context.ts";
export {
  type ExportFormat,
  type ExportMode,
  type ExportOptions,
  type ExportPipeline,
  exportBoardHtml,
  exportBoardPdf,
  exportBoardPng,
  exportFilename,
  exportFrameHtml,
  exportFramePdf,
  exportFramePng,
  exportScreenHtml,
  exportScreenPdf,
  exportScreenPng,
  findFrame,
} from "./export/core.ts";
export { STANDALONE_WARN_BYTES, type StandaloneResult } from "./export/standalone.ts";
// Re-export key types and helpers for downstream consumers.
export {
  hostStylesheetsForScreen,
  providerForScreen,
  registryForScreen,
  renderPassForScreen,
} from "./extensions/registry.ts";
export { topUpTokens } from "./feedback-tokens.ts";
export { realOr, writeJsonAtomic, writeText } from "./fs.ts";
export {
  appSourceHostFiles,
  captureHostSource,
  storedHostSource,
} from "./host-file-sources.ts";
export { shipHostFiles } from "./host-files.ts";
export { resolveHostPackage } from "./host-resolve.ts";
export { hostAppRootFrom, tsconfigAliases } from "./live/bundle-core.ts";
export { LiveBundler, liveExtensions } from "./live/component-bundler.ts";
export { LocalCommentsService, localCommentsPath } from "./local-comments.ts";
export { type McpSessionOptions, withMcpSessionUrl } from "./mcp/designs.ts";
export {
  type FormatGateUpgradeResult,
  runStdioFormatGate,
  type StdioFormatGateHandle,
} from "./mcp/format-gate.ts";
export { runStdioMcpProxy, type StdioMcpProxyHandle } from "./mcp/proxy.ts";
export {
  DEFAULT_MCP_SURFACE,
  MCP_SURFACE_MODES,
  type McpSurfaceMode,
  type McpSurfaceSelection,
  parseMcpSurfaceSelection,
  parseMcpSurfaceUrl,
  withMcpSurfaceUrl,
} from "./mcp/surface.ts";
// Verification cores (dark-mode audit / class validation / contrast), exported
// for headless consumers (render, export, and publish).
export {
  type DarkModeAuditResult,
  darkModeAuditTree,
} from "./mutations/dark-mode-audit.ts";
export { reachableSnippetIds } from "./mutations/snippet-refs.ts";
export { writeHostFiles } from "./mutations/store-host-files.ts";
// Pre-flight render check, shared by the export and publish surfaces so a
// broken component is caught before it ships as a placeholder.
export {
  type PreflightSource,
  preflightScreens,
  type ScreenRenderFailure,
  screensForBoards,
  screensForExportTarget,
} from "./preflight.ts";
export {
  type LocalDesign,
  listLocalDesigns,
  localDesignOf,
  localDesignsAt,
  managedDesignId,
  managedDesignPath,
  removeLocalDesign,
  resolveAppPath,
  writeLocalDesign,
} from "./project-location.ts";
export { createServerProviderLoader, resolveProviders } from "./providers.ts";
export { createCaptureMount } from "./repo/capture-mount.ts";
export {
  findRepoManifest,
  readRepoFeedback,
  writeRepoFeedback,
} from "./repo-config.ts";
export { hostAssetRequest, hostFilesFetch } from "./routes/host-files.ts";
export type { AppRoutes } from "./routes/sketchbook.ts";
export { hostIsLoopback, requestIsLocal } from "./security.ts";
export { readSketchbooks } from "./sketchbook/sketchbook.ts";
export { type ClassReport, validateClassNames } from "./styles/class-validation.ts";
export { findHostTailwindConfig } from "./styles/host-tailwind-config.ts";
export { TailwindJit } from "./styles/tailwind-jit.ts";
export {
  type ContrastResult,
  scoreThemeContrast,
  scoreThemeContrastBoth,
} from "./theme/contrast.ts";
export { derivePalette } from "./theme/derive-palette.ts";
export { emitDesignMdPair } from "./theme/emit-design-md.ts";
export { findFontLoader } from "./theme/font-loaders.ts";
export { mergeThemeCss, NO_DARK_PALETTE, type NotImported } from "./theme/import-css.ts";
export { mapDesignMd } from "./theme/import-design-md.ts";
export { applyFonts } from "./theme/set-fonts.ts";
export { expandStylesheetImports } from "./theme/stylesheet-imports.ts";
export { nearestTailwindConfigFile } from "./theme/tailwind-config-file.ts";
export { recordThemeSource } from "./theme/theme-source.ts";
export type { CanvasUpdateResult, CanvasUpdateStatus, CanvasUpdates } from "./updates.ts";
export { readFeedbackContactOk, writeFeedbackContactOk } from "./user-prefs.ts";
export type { WatchEvent } from "./watcher.ts";
