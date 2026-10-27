import { RenderGuardLimitError } from "@velloo/renderer/render-guard";
import { type RenderOptions, renderScreen } from "@velloo/renderer/render-to-html";
import type { Screen, Snippet, Theme, Viewport } from "@velloo/schema";
import type { MutationContext } from "./mutations/context.ts";
import {
  hostStylesheetsForScreen,
  registryForScreen,
  renderPassForScreen,
} from "./mutations/lookup.ts";
import { appStylesheetFor } from "./repo/app-stylesheet.ts";
import { renderErrorDocument } from "./routes/render-error.ts";

/**
 * One frame document: the HTML a canvas frame loads for a screen. The daemon's
 * `/api/render` route and any other host that shows frames (Velloo cloud, from
 * an uploaded component bundle) call this, so a frame is the same document
 * wherever it is served.
 */
export interface FrameRenderInput {
  screen: Screen;
  theme: Theme;
  dark: boolean;
  viewport: Viewport;
  /** Compiled Tailwind for the folder (see `TailwindJit`). */
  snapshotCss: string;
  /** Where that stylesheet is served, for a document that links it instead of carrying it. */
  snapshotCssHref?: string;
  /** The origins the canvas talks to the frame from, when it is on another. */
  canvasOrigins?: readonly string[];
  /** Nonce for the document's inline runtimes; send it in the frame's CSP. */
  nonce: string;
  /** Whose library draws the screen, when that isn't the screen itself (snippet previews). */
  owner?: Pick<Screen, "library"> | Pick<Snippet, "library">;
  /** The client mount of the app's components, when the screen has one. */
  canvasBundle?: RenderOptions["canvasBundle"];
  liveBundleUrl?: string | undefined;
  selectionRing?: boolean;
  /**
   * The app's global stylesheet. The daemon reads it from the repository
   * (`ctx.repo`); a host without one passes what setup uploaded.
   */
  appCss?: string;
  /** Where root-relative URLs resolve: a capture server, when the frame is rendered for a screenshot. */
  baseHref?: string;
}

export async function renderFrame(ctx: MutationContext, input: FrameRenderInput): Promise<string> {
  const { screen, theme, dark } = input;
  const owner = input.owner ?? screen;
  const { html } = await renderScreen(screen, theme, {
    viewport: input.viewport,
    snapshotCss: input.snapshotCss,
    ...(input.snapshotCssHref ? { snapshotCssHref: input.snapshotCssHref } : {}),
    registry: registryForScreen(ctx, owner),
    renderPass: renderPassForScreen(ctx, owner, theme, dark),
    snippets: ctx.folder.snippets,
    customCss: ctx.folder.customCss,
    appCss: input.appCss ?? (await appStylesheetFor(ctx.repo, screen.tree)),
    dark,
    ...(input.liveBundleUrl ? { liveBundleUrl: input.liveBundleUrl } : {}),
    ...(input.canvasBundle ? { canvasBundle: input.canvasBundle } : {}),
    ...(input.selectionRing ? { selectionRing: true } : {}),
    scriptNonce: input.nonce,
    ...(input.canvasOrigins ? { canvasOrigins: input.canvasOrigins } : {}),
    ...(input.baseHref ? { baseHref: input.baseHref } : {}),
    hostStylesheets: hostStylesheetsForScreen(ctx, owner),
  });
  return html;
}

/**
 * The content security policy of a frame whose host serves it its bundles (the
 * daemon's frames, on an origin of their own, have a stricter one: `renderCsp`). Frame documents inline design-authored
 * SVG behind a sanitizer, so only the document's own origin (the live and
 * canvas bundles) and its nonce'd inline runtimes may run script: a sanitizer
 * bypass has nothing to execute. Styles, fonts and images stay open; designs
 * load Google Fonts and remote imagery.
 */
export const frameCsp = (nonce: string): string =>
  `script-src 'self' 'nonce-${nonce}'; object-src 'none'; base-uri 'self'`;

/**
 * The document a frame shows when its screen fails to render. A frame is an
 * iframe, so its only way of saying anything is a document.
 */
export function frameErrorDocument(
  err: unknown,
  screenName: string,
  dark: boolean,
  opts: { nonce?: string; canvasOrigins?: readonly string[] } = {},
): string {
  const page =
    err instanceof RenderGuardLimitError
      ? {
          title: "Too many broken components",
          lede: "Each of these could have been replaced with a placeholder on its own, but a screen with this many is not worth drawing around. Every other screen is unaffected.",
          detail: err.failures
            .map((failure) => `${failure.componentId}: ${failure.reason}`)
            .join("\n"),
          hint: "Most of these are parts placed without their parent. Fix a few and the rest of the screen draws again.",
        }
      : {
          title: "This screen didn't render",
          lede: "Something failed that the canvas could not pin on a single node, so it could not stand in for it and draw the rest. Every other screen is unaffected.",
          detail: err instanceof Error ? err.message : String(err),
          hint: "The message above is the renderer's own. It usually names the snippet or the node it choked on.",
        };
  return renderErrorDocument({
    ...page,
    screenName,
    dark,
    ...(opts.nonce ? { scriptNonce: opts.nonce } : {}),
    ...(opts.canvasOrigins ? { canvasOrigins: opts.canvasOrigins } : {}),
  });
}
