import type { ComponentRegistry, RenderPass } from "@velloo/provider";
import {
  type Screen,
  ScreenSchema,
  type Snippet,
  type Theme,
  ThemeSchema,
  type Viewport,
} from "@velloo/schema";
import { renderToString } from "react-dom/server";
import { buildRoot, buildTree } from "./build-tree.ts";
import { buildDocument } from "./document.ts";
import { type GuardedRender, type RenderFailure, renderGuarded } from "./render-guard.ts";
import { serializeTree } from "./serialize-tree.ts";
import { themeToCss } from "./theme-to-css.ts";

// The render-pass contract lives in @velloo/provider (the adapter owns it); re-exported
// here for the existing renderer import sites.
export type { RenderPass } from "@velloo/provider";

export interface RenderResult {
  html: string;
  bodyHtml: string;
  themeCss: string;
  /**
   * Components that threw and were replaced by a stand-in. Empty on a clean
   * render; the screen still rendered either way.
   */
  failures: RenderFailure[];
}

/**
 * Render just the inner body HTML for a screen — no document chrome, no
 * CSS. Used by inspect-style callers that only need the SSR'd subtree.
 * Pass `snippets` if the tree may contain `$snippet` instances.
 */
export function renderBody(
  screen: Screen,
  registry: ComponentRegistry,
  snippets?: Map<string, Snippet>,
): string {
  return renderBodyGuarded(screen, registry, snippets).html;
}

/** Attributes the renderer and providers add for the canvas, never for an app. */
const CANVAS_ATTRIBUTE = /^data-(?:node-path|node-text|snippet-id|snippet-path|velloo-.*)$/;

/**
 * The screen as the markup an app would serve: `renderBody` with the canvas's
 * bookkeeping attributes removed by a real HTML parser, so attribute text that
 * merely looks like a marker survives. An unbound snippet param's tag becomes
 * its bare `$name`, the spot a template variable goes.
 */
export async function renderNativeHtml(
  screen: Screen,
  registry: ComponentRegistry,
  snippets?: Map<string, Snippet>,
): Promise<string> {
  const rewriter = new HTMLRewriter()
    // React's SSR hoists a `<link rel="preload">` per image ahead of the body:
    // a resource hint for a document head, not markup for the app's template.
    .on('link[rel="preload"]', {
      element(element) {
        element.remove();
      },
    })
    .on("*", {
      element(element) {
        const param = element.getAttribute("data-velloo-param");
        if (param !== null) {
          element.replace(`$${param}`);
          return;
        }
        // React writes `autoComplete`, `maxLength`; a template author writes the
        // HTML spelling. The rewriter reads names lower-cased but writes back the
        // source's case unless an attribute is set anew — so re-set each one on
        // HTML elements. SVG keeps its case (`viewBox` is not `viewbox`).
        const html = element.namespaceURI === "http://www.w3.org/1999/xhtml";
        for (const [name, value] of [...element.attributes]) {
          if (CANVAS_ATTRIBUTE.test(name)) {
            element.removeAttribute(name);
          } else if (html) {
            element.removeAttribute(name);
            element.setAttribute(name, value);
          }
        }
      },
    });
  return rewriter.transform(new Response(renderBody(screen, registry, snippets))).text();
}

/**
 * As `renderBody`, but reporting which components had to be stood in for.
 * A caller that renders a node out of its usual surroundings needs to know a
 * stand-in appeared, because out there it may mean nothing worse than "this
 * one needs its parent".
 */
export function renderBodyGuarded(
  screen: Screen,
  registry: ComponentRegistry,
  snippets?: Map<string, Snippet>,
): GuardedRender {
  ScreenSchema.parse(screen);
  return renderGuarded(registry, (active) =>
    renderToString(buildRoot(screen.tree, { registry: active, snippets })),
  );
}

export interface RenderOptions {
  /** Viewport size to render at (frame size). */
  viewport: Viewport;
  /**
   * Tailwind CSS compiled against the design folder's components + screens.
   * The server's TailwindJit produces this; the renderer stays pure.
   */
  snapshotCss: string;
  /** Link `snapshotCss` from here instead of inlining it (`DocumentOptions`). */
  snapshotCssHref?: string | undefined;
  /** Component registry from the active provider. */
  registry: ComponentRegistry;
  /** Snippets registry — required if the screen tree contains $snippet nodes. */
  snippets?: Map<string, Snippet> | undefined;
  /** Render with the dark color block active. */
  dark?: boolean | undefined;
  /** Folder-scoped custom CSS (theme/custom.css) — injected last. */
  customCss?: string | undefined;
  /** Origin for root-relative asset URLs in out-of-origin renders. */
  baseHref?: string | undefined;
  /**
   * Root-relative URL of the live-island bundle. Set only when the screen
   * has `render:"live"` extension nodes; injects the client mount runtime.
   */
  liveBundleUrl?: string | undefined;
  /**
   * The active framework adapter's render pass (MUI/emotion). Absent for
   * Tailwind-class frameworks (shadcn / no-lib) — the SSR path is unchanged.
   */
  renderPass?: RenderPass | undefined;
  /**
   * Framework-native canvas bundle (#18): the installed-component `mountScreen`
   * URL + native theme options. When set, the document embeds the resolved tree
   * + this, and the canvas runtime client-mounts the exact installed version
   * over the SSR (which stays as the fallback). The SSR still runs — so a build
   * miss or mount failure is invisible.
   */
  canvasBundle?:
    | {
        url: string;
        themeOptions: unknown;
        preview?: unknown;
        /** Refs the bundle can't compile, drawn from their server render inside the mount. */
        staticRefs?: string[] | undefined;
      }
    | undefined;
  /**
   * Include the canvas iframe runtime script (selection channel). Defaults
   * true; standalone exports pass false — the document must carry no
   * canvas-facing behavior.
   */
  includeRuntime?: boolean | undefined;
  /**
   * Let the rendered document draw its own selection box. Boards leave this
   * off — the canvas draws that chrome in the parent. See DocumentOptions.
   */
  selectionRing?: boolean | undefined;
  /** CSP nonce for the document's inline scripts. See DocumentOptions. */
  scriptNonce?: string | undefined;
  /** Who may frame it and open its channel. See DocumentOptions. */
  canvasOrigins?: readonly string[] | undefined;
  /** The app's stylesheets the screen is styled by (an adapter with `hostStylesheets`). */
  hostStylesheets?: string[] | undefined;
  /** The app's own global CSS as text (see `DocumentOptions.appCss`). */
  appCss?: string | undefined;
}

/**
 * Render a single screen against a theme + viewport to a self-contained HTML
 * document. Pure: caller supplies the compiled CSS so we don't reach into the
 * file system here.
 */
export async function renderScreen(
  screen: Screen,
  theme: Theme,
  options: RenderOptions,
): Promise<RenderResult> {
  ScreenSchema.parse(screen);
  ThemeSchema.parse(theme);

  const pass = options.renderPass;
  const { html: bodyHtml, failures: bodyFailures } = renderGuarded(options.registry, (active) => {
    const element = buildRoot(screen.tree, { registry: active, snippets: options.snippets });
    return renderToString(pass ? pass.wrap(element) : element);
  });
  const themeCss = themeToCss(theme);

  const staticHtml: string[] = [];
  const staticFailures: RenderFailure[] = [];
  // Resolve the screen to plain JSON for the client mount only when a bundle is
  // supplied; null (an unresolvable tree) drops back to SSR-only cleanly.
  const canvasBundle = options.canvasBundle
    ? (() => {
        const staticRefs = options.canvasBundle.staticRefs ?? [];
        const tree = serializeTree(screen.tree, {
          snippets: options.snippets,
          ...(staticRefs.length > 0
            ? {
                staticFallback: {
                  refs: new Set(staticRefs),
                  // Inside the same render pass as the body: a stand-in rendered
                  // bare has no cssinjs/emotion cache or theme provider, so its
                  // markup carries class hashes no collected rule matches.
                  // Guarded like the body: one stand-in that throws would
                  // otherwise fail the whole capture, not just its own node.
                  render: (node, path, lockedPath) => {
                    const guarded = renderGuarded(options.registry, (active) => {
                      const element = buildTree(
                        node,
                        { registry: active, snippets: options.snippets },
                        path,
                        [],
                        lockedPath,
                      );
                      return renderToString(pass ? pass.wrap(element) : element);
                    });
                    staticFailures.push(...guarded.failures);
                    staticHtml.push(guarded.html);
                    return guarded.html;
                  },
                },
              }
            : {}),
        });
        return tree
          ? {
              url: options.canvasBundle.url,
              tree,
              themeOptions: options.canvasBundle.themeOptions,
              preview: options.canvasBundle.preview,
              ...(screen.route ? { pathname: screen.route } : {}),
            }
          : undefined;
      })()
    : undefined;
  // css() runs AFTER every renderToString and is handed all the markup (the body
  // and the mount's static stand-ins) so emotion can extract exactly the rules
  // it references.
  const adapterCss = pass ? pass.css([bodyHtml, ...staticHtml].join("")) : undefined;

  const html = buildDocument({
    viewport: options.viewport,
    bodyHtml,
    snapshotCss: options.snapshotCss,
    ...(options.snapshotCssHref ? { snapshotCssHref: options.snapshotCssHref } : {}),
    themeCss,
    adapterCss,
    customCss: options.customCss,
    googleFonts: theme.typography.googleFonts,
    baseHref: options.baseHref,
    title: screen.name,
    dark: options.dark,
    liveBundleUrl: options.liveBundleUrl,
    canvasBundle,
    ...(options.includeRuntime !== undefined ? { includeRuntime: options.includeRuntime } : {}),
    ...(options.selectionRing !== undefined ? { selectionRing: options.selectionRing } : {}),
    ...(options.scriptNonce !== undefined ? { scriptNonce: options.scriptNonce } : {}),
    ...(options.canvasOrigins !== undefined ? { canvasOrigins: options.canvasOrigins } : {}),
    ...(options.hostStylesheets ? { hostStylesheets: options.hostStylesheets } : {}),
    ...(options.appCss ? { appCss: options.appCss } : {}),
  });

  // A node the body already stood in for can't fail again in the mount; one
  // only the mount's stand-in rendered is reported once.
  const failures = [
    ...bodyFailures,
    ...staticFailures.filter(
      (f, i) =>
        !bodyFailures.some((b) => b.componentId === f.componentId && b.nodePath === f.nodePath) &&
        staticFailures.findIndex(
          (o) => o.componentId === f.componentId && o.nodePath === f.nodePath,
        ) === i,
    ),
  ];
  return { html, bodyHtml, themeCss, failures };
}
