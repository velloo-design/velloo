import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  type CaptureNodeRect,
  CHROMIUM_INSTALL_CMD,
  captureScreenshotJpeg,
  chromiumExecutable,
} from "@velloo/renderer";
import {
  type Board,
  CommentBoundsSchema,
  type CommentThreadView,
  type Frame,
  isArchived,
  nodeFingerprint,
} from "@velloo/schema";
import { z } from "zod";
import { resolveNamedTheme } from "../design-folder.ts";
import type { CanvasBundler } from "../live/canvas-bundler.ts";
import type { LiveBundler } from "../live/component-bundler.ts";
import { CommentStoreError, type LocalCommentsService } from "../local-comments.ts";
import { boardArchived } from "../mutations/errors.ts";
import type { MutationContext } from "../mutations/index.ts";
import { pathAt } from "../path.ts";
import type { TailwindJit } from "../styles/tailwind-jit.ts";
import { SCREEN_VIEW_HTML } from "./apps-view.ts";
import { errorResult, type McpResult } from "./tools/result.ts";
import { makeCanvasBundle, makeLiveUrl, renderForCapture } from "./tools/screenshot-helpers.ts";

/*
 * MCP Apps (extension `io.modelcontextprotocol/ui`): `show_screen` asks the
 * host to draw one frame of a screen inline in the conversation, for the
 * person rather than the model. The view never reaches the daemon itself —
 * Claude's sandbox refuses loopback and the port is random anyway — so it
 * renders and comments through app-only tool calls the host relays over the
 * agent's own connection. Decisions and the host survey:
 * specs/mcp-apps-inline-view.md.
 */

const UI_EXTENSION = "io.modelcontextprotocol/ui";
const MCP_APP_MIME = "text/html;profile=mcp-app";
export const SCREEN_VIEW_URI = "ui://velloo/screen-view.html";
const APP_ONLY = { ui: { visibility: ["app"] } };
/**
 * Claude drops a tool result over ~150k characters and the view never
 * hydrates. The budget leaves room for the rects and threads beside the image.
 * The capture is a JPEG: a screen with photographs measured 2.3M base64
 * characters as a full-size PNG and still 177k at quarter scale, against 370k
 * and 35k as a JPEG at this quality.
 */
const IMAGE_BASE64_BUDGET = 110_000;
const JPEG_QUALITY = 80;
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

interface Placement {
  board: Board;
  frame: Frame;
}

/**
 * The frame the view shows — the one named, else the screen's first on a live
 * board. Its board's theme, its width and its scheme are what the view
 * renders, and its comments are the view's. Archived boards are refused, not
 * skipped past when named: the person filed them away.
 */
function placementOf(
  ctx: MutationContext,
  screenId: string,
  named: { boardId?: string | undefined; frameId?: string | undefined },
): Placement | McpResult {
  const { boardId, frameId } = named;
  const placements: Placement[] = [];
  for (const board of ctx.folder.boards.values()) {
    for (const frame of board.frames) {
      if (frame.screen === screenId) placements.push({ board, frame });
    }
  }
  // Frame ids are unique within a board, not across boards.
  const matching = placements.filter(
    (p) =>
      (boardId === undefined || p.board.id === boardId) &&
      (frameId === undefined || p.frame.id === frameId),
  );
  const chosen = matching.find((p) => !isArchived(p.board)) ?? matching[0];
  if (!chosen) {
    if (boardId === undefined && frameId === undefined) {
      return errorResult(`Screen "${screenId}" is on no board; place it with add_frame first.`);
    }
    const where = [boardId && `board "${boardId}"`, frameId && `frame "${frameId}"`]
      .filter(Boolean)
      .join(", ");
    return errorResult(`Screen "${screenId}" has no frame matching ${where}.`);
  }
  if (isArchived(chosen.board)) {
    return errorResult(
      boardArchived(chosen.board.id, chosen.board.name, `Frame "${chosen.frame.id}"`),
    );
  }
  return chosen;
}

const isPlacement = (value: Placement | McpResult): value is Placement => "frame" in value;

/** The canvas opened on the frame's board, with the frame brought into view. */
function canvasLink(origin: string | undefined, screenId: string, at: Placement): string | null {
  if (!origin) return null;
  const url = new URL(origin);
  url.searchParams.set("board", at.board.id);
  url.searchParams.set("screen", screenId);
  url.searchParams.set("frame", at.frame.id);
  return url.toString();
}

function roundRect({ path, x, y, w, h }: CaptureNodeRect): CaptureNodeRect {
  return { path, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

interface ViewThread {
  id: string;
  bounds: { x: number; y: number; w: number; h: number };
  body: string;
}

/**
 * The open threads on one frame, oldest first so a pin keeps its number.
 * A thread's bounds are in its own frame's coordinates, so another frame's
 * threads, even of the same screen, would land in the wrong place.
 */
export function threadsOnFrame(
  threads: readonly CommentThreadView[],
  boardId: string,
  frameId: string,
): ViewThread[] {
  return threads
    .filter(
      (t) =>
        t.status === "open" &&
        t.anchor?.kind === "node" &&
        t.anchor.boardId === boardId &&
        t.anchor.frameId === frameId,
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .flatMap((t) =>
      t.anchor?.kind === "node"
        ? [{ id: t.id, bounds: t.anchor.bounds, body: t.messages[0]?.body ?? "" }]
        : [],
    );
}

export function registerScreenViewApp(
  mcp: McpServer,
  ctx: MutationContext,
  comments: LocalCommentsService,
  jit: TailwindJit,
  bundler: LiveBundler,
  canvasBundler: CanvasBundler,
  assetOrigin?: string,
  findBrowser: () => Promise<string | null> = chromiumExecutable,
): void {
  const liveUrl = makeLiveUrl(ctx, bundler);
  const canvasBundle = makeCanvasBundle(ctx, canvasBundler);
  // The view needs no network, so no CSP is declared: the host's default
  // (`connect-src 'none'`) is exactly right.
  const uiMeta = { ui: { prefersBorder: true } };

  /**
   * Everything the image depends on: the screen, snippets, extensions, the
   * frame's width and scheme, its board's theme and the app's compiled
   * components. Anything outside this set never changes what is drawn.
   */
  const versionOf = (screenId: string, at: Placement): string =>
    Bun.hash(
      JSON.stringify([
        ctx.folder.screens.get(screenId),
        [...ctx.folder.snippets.values()],
        ctx.folder.config.extensions,
        at.frame.w,
        at.frame.scheme,
        resolveNamedTheme(ctx.folder, at.board.theme),
        bundler.version,
        canvasBundler.version,
      ]),
    ).toString(36);

  const threadsOn = async (at: Placement) =>
    threadsOnFrame(await comments.listCached("open"), at.board.id, at.frame.id);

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
        "Show one frame of a screen to the person inline in the chat, live as you change it, so they can review it and comment on any element without leaving the conversation — use it when you want their eyes on a screen. `boardId`/`frameId` pick the frame (its width, scheme and board theme); default is the screen's first frame on a live board. The view is for them, not you: use `screenshot` to look yourself. Their comments arrive as visual feedback threads on that frame (list_comment_threads); the result carries a canvas link to it.",
      inputSchema: {
        screenId: z.string(),
        boardId: z.string().optional(),
        frameId: z.string().optional(),
      },
      // The flat key is what hosts built before the nested form read.
      _meta: { ui: { resourceUri: SCREEN_VIEW_URI }, "ui/resourceUri": SCREEN_VIEW_URI },
    },
    async ({ screenId, boardId, frameId }) => {
      const screen = ctx.folder.screens.get(screenId);
      if (!screen) return errorResult(`Screen not found: ${screenId}`);
      const at = placementOf(ctx, screenId, { boardId, frameId });
      if (!isPlacement(at)) return at;
      // Without it the view could only show an install hint to someone who
      // may never open a terminal; the agent can tell them what to run.
      if (!(await findBrowser())) {
        return errorResult(
          `Velloo's inline view needs a headless browser, which isn't installed yet: run \`${CHROMIUM_INSTALL_CMD}\` in a terminal once, then show the screen again (no restart needed).`,
        );
      }
      const name = screen.name || screenId;
      const link = canvasLink(assetOrigin, screenId, at);
      return {
        content: [
          {
            type: "text",
            text: `Showing "${name}" (frame ${at.frame.id}) inline.${link ? ` To open it in Velloo, give the person this link: ${link}` : ""}`,
          },
        ],
        structuredContent: {
          screenId,
          name,
          boardId: at.board.id,
          frameId: at.frame.id,
          ...(link ? { canvasUrl: link } : {}),
        },
      };
    },
  );

  mcp.registerTool(
    "screen_view_render",
    {
      description: "App-only: render a frame of a screen for the inline view.",
      inputSchema: {
        screenId: z.string(),
        boardId: z.string(),
        frameId: z.string(),
        since: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async ({ screenId, boardId, frameId, since }) => {
      const screen = ctx.folder.screens.get(screenId);
      if (!screen) return errorResult(`Screen not found: ${screenId}`);
      const at = placementOf(ctx, screenId, { boardId, frameId });
      if (!isPlacement(at)) return at;
      const theme = resolveNamedTheme(ctx.folder, at.board.theme);
      if (!theme.ok) return errorResult(theme.message);
      const version = versionOf(screenId, at);
      const threads = await threadsOn(at);
      if (since === version) {
        return {
          content: [{ type: "text", text: "unchanged" }],
          structuredContent: { version, unchanged: true, threads },
        };
      }
      // At the width the canvas draws it; the height only seeds a full-page capture.
      const viewport = { w: at.frame.w, h: at.frame.h };
      const html = await renderForCapture(ctx, screen, {
        theme: theme.theme,
        dark: at.frame.scheme === "dark",
        viewport,
        snapshotCss: await jit.build(),
        liveUrl,
        canvasBundle,
        assetOrigin,
      });
      let scale = 1;
      let capture = await captureScreenshotJpeg({
        html,
        viewport,
        fullPage: true,
        quality: JPEG_QUALITY,
      });
      let size = Math.ceil(capture.jpeg.byteLength / 3) * 4;
      // Image bytes grow roughly with pixel area, so each try scales by the
      // square root of the overshoot; a guess that still lands over gets one
      // more go before the floor.
      for (let tries = 0; size > IMAGE_BASE64_BUDGET && scale > MIN_SCALE && tries < 3; tries++) {
        scale = Math.max(MIN_SCALE, scale * Math.sqrt(IMAGE_BASE64_BUDGET / size) * 0.95);
        capture = await captureScreenshotJpeg({
          html,
          viewport,
          fullPage: true,
          deviceScaleFactor: scale,
          quality: JPEG_QUALITY,
        });
        size = Math.ceil(capture.jpeg.byteLength / 3) * 4;
      }
      // A host drops an oversize result without telling the view, which
      // would then wait forever; an error it can show instead.
      if (size > IMAGE_BASE64_BUDGET) {
        return errorResult(
          `This frame is too large to show inline, even at ${Math.round(MIN_SCALE * 100)}% scale. Open it in Velloo instead.`,
        );
      }
      return {
        content: [{ type: "text", text: `rendered ${screenId}/${frameId} @ ${version}` }],
        structuredContent: {
          version,
          screenId,
          frameId,
          name: screen.name || screenId,
          viewport,
          scale,
          mimeType: "image/jpeg",
          // Still called `png` because a view from an earlier build reads
          // that key (a host can keep one open across an upgrade); browsers
          // decode a data: image by its bytes, so the JPEG shows there too.
          png: capture.jpeg.toString("base64"),
          rects: capture.nodeRects.map(roundRect),
          threads,
        },
      };
    },
  );

  mcp.registerTool(
    "screen_view_comment",
    {
      description: "App-only: leave a comment on a node of a frame from the inline view.",
      inputSchema: {
        screenId: z.string(),
        boardId: z.string(),
        frameId: z.string(),
        path: z.string().describe('data-node-path, dotted ("" = root)'),
        bounds: CommentBoundsSchema,
        body: z.string().trim().min(1).max(4000),
      },
      _meta: APP_ONLY,
    },
    async ({ screenId, boardId, frameId, path, bounds, body }) => {
      const screen = ctx.folder.screens.get(screenId);
      if (!screen) return errorResult(`Screen not found: ${screenId}`);
      const at = placementOf(ctx, screenId, { boardId, frameId });
      if (!isPlacement(at)) return at;
      const steps = path === "" ? [] : path.split(".").map(Number);
      if (steps.some((step) => !Number.isInteger(step) || step < 0)) {
        return errorResult(`Not a node path: "${path}"`);
      }
      // The path is from the view's last render, which can trail the tree by a
      // poll; a node that is gone is refused rather than pinned to a neighbour.
      const node = pathAt(screen.tree, steps);
      if (!node) {
        return errorResult("That element has changed since the view drew it; try again.");
      }
      // The canvas's own anchor: by `$id` when the node has one, so the
      // comment follows it through edits, with a fingerprint to find it again.
      const id = "$id" in node && typeof node.$id === "string" ? node.$id : undefined;
      const fingerprint = nodeFingerprint(node);
      try {
        const thread = await comments.create({
          boardId: at.board.id,
          body,
          anchor: {
            kind: "node",
            boardId: at.board.id,
            frameId: at.frame.id,
            screenId,
            locator: id ? `@${id}` : steps,
            bounds,
            ...(fingerprint ? { fingerprint } : {}),
          },
        });
        return {
          content: [{ type: "text", text: `comment ${thread.id} left on ${screenId}/${frameId}` }],
          structuredContent: { threadId: thread.id },
        };
      } catch (error) {
        if (error instanceof CommentStoreError) return errorResult(error.message);
        throw error;
      }
    },
  );
}
