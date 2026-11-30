import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type CaptureNodeRect, captureScreenshot } from "@velloo/renderer";
import { z } from "zod";
import { pinnedThemeForScreen, resolveNamedTheme } from "../design-folder.ts";
import type { CanvasBundler } from "../live/canvas-bundler.ts";
import type { LiveBundler } from "../live/component-bundler.ts";
import { CommentStoreError, type LocalCommentsService } from "../local-comments.ts";
import type { MutationContext } from "../mutations/index.ts";
import type { TailwindJit } from "../styles/tailwind-jit.ts";
import { SCREEN_VIEW_HTML } from "./apps-view.ts";
import { errorResult } from "./tools/result.ts";
import { resolveScreenshotMode } from "./tools/screenshot-capture.ts";
import {
  defaultViewport,
  makeCanvasBundle,
  makeLiveUrl,
  renderForCapture,
} from "./tools/screenshot-helpers.ts";

/*
 * MCP Apps (extension `io.modelcontextprotocol/ui`): `show_screen` asks the
 * host to draw a screen inline in the conversation, for the person rather than
 * the model. The view never reaches the daemon itself — Claude's sandbox
 * refuses loopback and the port is random anyway — so it renders and comments
 * through app-only tool calls the host relays over the agent's own connection.
 * Decisions and the host survey: specs/mcp-apps-inline-view.md.
 */

const UI_EXTENSION = "io.modelcontextprotocol/ui";
const MCP_APP_MIME = "text/html;profile=mcp-app";
export const SCREEN_VIEW_URI = "ui://velloo/screen-view.html";
const APP_ONLY = { ui: { visibility: ["app"] } };
/**
 * Claude drops a tool result over ~150k characters and the view never
 * hydrates; a full-page 1440px PNG of an ordinary screen is already near that.
 * The budget leaves room for the rects and threads beside the image.
 */
const PNG_BASE64_BUDGET = 110_000;
const MIN_SCALE = 0.25;

/** Whether the client's `initialize` says it renders MCP App views. */
export function clientRendersApps(body: unknown): boolean {
  const messages = Array.isArray(body) ? body : [body];
  return messages.some((message) => {
    if (typeof message !== "object" || message === null) return false;
    const { method, params } = message as { method?: unknown; params?: unknown };
    if (method !== "initialize") return false;
    const ui = (params as { capabilities?: { extensions?: Record<string, unknown> } } | undefined)
      ?.capabilities?.extensions?.[UI_EXTENSION] as { mimeTypes?: unknown } | undefined;
    return Array.isArray(ui?.mimeTypes) && ui.mimeTypes.includes(MCP_APP_MIME);
  });
}

/** The first frame showing the screen: where its comments anchor and the link opens. */
function hostOf(ctx: MutationContext, screenId: string) {
  for (const board of ctx.folder.boards.values()) {
    const frame = board.frames.find((f) => f.screen === screenId);
    if (frame) return { boardId: board.id, frameId: frame.id, w: frame.w, h: frame.h };
  }
  return null;
}

/** The canvas opened on the screen's board, with its frame brought into view. */
function canvasLink(
  origin: string | undefined,
  screenId: string,
  host: ReturnType<typeof hostOf>,
): string | null {
  if (!origin) return null;
  const url = new URL(origin);
  if (host) url.searchParams.set("board", host.boardId);
  url.searchParams.set("screen", screenId);
  if (host) url.searchParams.set("frame", host.frameId);
  return url.toString();
}

/** What the view shows changes when the screen, its snippets or its theme do. */
function versionOf(ctx: MutationContext, screenId: string, themeName: string | undefined): string {
  const screen = ctx.folder.screens.get(screenId);
  const theme = resolveNamedTheme(ctx.folder, themeName);
  return Bun.hash(
    JSON.stringify([screen, [...ctx.folder.snippets.values()], theme.ok ? theme.theme : null]),
  ).toString(36);
}

function roundRect({ path, x, y, w, h }: CaptureNodeRect): CaptureNodeRect {
  return { path, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

export function registerScreenViewApp(
  mcp: McpServer,
  ctx: MutationContext,
  comments: LocalCommentsService,
  jit: TailwindJit,
  bundler: LiveBundler,
  canvasBundler: CanvasBundler,
  assetOrigin?: string,
): void {
  const liveUrl = makeLiveUrl(ctx, bundler);
  const canvasBundle = makeCanvasBundle(ctx, canvasBundler);
  // The view needs no network, so no CSP is declared: the host's default
  // (`connect-src 'none'`) is exactly right.
  const uiMeta = { ui: { prefersBorder: true } };

  mcp.registerResource(
    "velloo-screen-view",
    SCREEN_VIEW_URI,
    { mimeType: MCP_APP_MIME, description: "Inline view of a Velloo screen", _meta: uiMeta },
    async () => ({
      contents: [
        { uri: SCREEN_VIEW_URI, mimeType: MCP_APP_MIME, text: SCREEN_VIEW_HTML, _meta: uiMeta },
      ],
    }),
  );

  mcp.registerTool(
    "show_screen",
    {
      description:
        "Show a screen to the person inline in the chat, live as you change it, so they can review it and comment on any element without leaving the conversation — use it when you want their eyes on a screen. The view is for them, not you: use `screenshot` to look yourself. Their comments arrive as visual feedback threads (list_comment_threads); the result carries a canvas link to the screen.",
      inputSchema: { screenId: z.string() },
      // The flat key is what hosts built before the nested form read.
      _meta: { ui: { resourceUri: SCREEN_VIEW_URI }, "ui/resourceUri": SCREEN_VIEW_URI },
    },
    async ({ screenId }) => {
      const screen = ctx.folder.screens.get(screenId);
      if (!screen) return errorResult(`Screen not found: ${screenId}`);
      const name = screen.name || screenId;
      const host = hostOf(ctx, screenId);
      const link = canvasLink(assetOrigin, screenId, host);
      return {
        content: [
          {
            type: "text",
            text: `Showing "${name}" inline.${link ? ` To open it in Velloo, give the person this link: ${link}` : ""}`,
          },
        ],
        structuredContent: {
          screenId,
          name,
          ...(host ? { boardId: host.boardId, frameId: host.frameId } : {}),
          ...(link ? { canvasUrl: link } : {}),
        },
      };
    },
  );

  mcp.registerTool(
    "screen_view_render",
    {
      description: "App-only: render a screen for the inline view.",
      inputSchema: { screenId: z.string(), since: z.string().optional() },
      _meta: APP_ONLY,
    },
    async ({ screenId, since }) => {
      const screen = ctx.folder.screens.get(screenId);
      if (!screen) return errorResult(`Screen not found: ${screenId}`);
      // What the canvas shows: the hosting board's theme and the frame's scheme.
      const pinned = pinnedThemeForScreen(ctx.folder, screenId);
      if (!pinned.ok) return errorResult(pinned.message);
      const mode = resolveScreenshotMode(ctx.folder, screenId, undefined);
      if (!mode.ok) return errorResult(mode.message);
      const version = `${versionOf(ctx, screenId, pinned.name)}-${mode.mode}`;
      const threads = (await comments.listAll("open", "all")).flatMap((t) =>
        t.anchor?.kind === "node" && t.anchor.screenId === screenId
          ? [{ id: t.id, bounds: t.anchor.bounds, body: t.messages[0]?.body ?? "" }]
          : [],
      );
      if (since === version) {
        return {
          content: [{ type: "text", text: "unchanged" }],
          structuredContent: { version, unchanged: true, threads },
        };
      }
      const theme = resolveNamedTheme(ctx.folder, pinned.name);
      if (!theme.ok) return errorResult(theme.message);
      // At the width the canvas draws it; the height only seeds a full-page capture.
      const host = hostOf(ctx, screenId);
      const viewport = host ? { w: host.w, h: host.h } : defaultViewport(ctx.folder);
      const html = await renderForCapture(ctx, screen, {
        theme: theme.theme,
        dark: mode.mode === "dark",
        viewport,
        snapshotCss: await jit.build(),
        liveUrl,
        canvasBundle,
        assetOrigin,
      });
      let scale = 1;
      let capture = await captureScreenshot({ html, viewport, fullPage: true });
      const size = Math.ceil(capture.png.byteLength / 3) * 4;
      if (size > PNG_BASE64_BUDGET) {
        // PNG bytes grow roughly with pixel area, so scale by the square root.
        scale = Math.max(MIN_SCALE, Math.sqrt(PNG_BASE64_BUDGET / size) * 0.95);
        capture = await captureScreenshot({
          html,
          viewport,
          fullPage: true,
          deviceScaleFactor: scale,
        });
      }
      return {
        content: [{ type: "text", text: `rendered ${screenId} @ ${version}` }],
        structuredContent: {
          version,
          screenId,
          name: screen.name || screenId,
          viewport,
          scale,
          png: capture.png.toString("base64"),
          rects: capture.nodeRects.map(roundRect),
          threads,
        },
      };
    },
  );

  mcp.registerTool(
    "screen_view_comment",
    {
      description: "App-only: leave a comment on a node from the inline view.",
      inputSchema: {
        screenId: z.string(),
        path: z.string().describe('data-node-path, dotted ("" = root)'),
        bounds: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }),
        body: z.string().trim().min(1).max(4000),
      },
      _meta: APP_ONLY,
    },
    async ({ screenId, path, bounds, body }) => {
      const host = hostOf(ctx, screenId);
      if (!host)
        return errorResult(`Screen ${screenId} is on no board; comments anchor to a frame.`);
      const at = { boardId: host.boardId, frameId: host.frameId };
      const locator = path === "" ? [] : path.split(".").map(Number);
      if (locator.some((step) => !Number.isInteger(step) || step < 0)) {
        return errorResult(`Not a node path: "${path}"`);
      }
      try {
        const thread = await comments.create({
          boardId: at.boardId,
          body,
          anchor: { kind: "node", ...at, screenId, locator, bounds },
        });
        return {
          content: [{ type: "text", text: `comment ${thread.id} left on ${screenId}` }],
          structuredContent: { threadId: thread.id },
        };
      } catch (error) {
        if (error instanceof CommentStoreError) return errorResult(error.message);
        throw error;
      }
    },
  );
}
