import { resolveSnippetBodyForEdit, snippetParamPlaceholder } from "@velloo/renderer/build-tree";
import { err, ok, type Result } from "@velloo/result";
import {
  componentTypesIn,
  isComponentNode,
  isRepoNode,
  isSnippetInstance,
  type Node,
  type Screen,
  type Snippet,
  type Theme,
  type Viewport,
} from "@velloo/schema";
import { buildShowcaseTree } from "./library/showcases.ts";
import type { MutationContext } from "./mutations/context.ts";
import { classNamesIn, specimenScreen } from "./specimen.ts";
import { surfaceComponent } from "./surface-component.ts";

/**
 * What the canvas previews besides a design's own screens — snippets, library
 * components, the app's components, the design-language specimen — each as a
 * screen built in memory. The daemon and Velloo cloud both draw these, so a
 * Library tile is the same picture in either.
 */
export interface PreviewScreen {
  screen: Screen;
  /** Its size when the canvas doesn't name one. */
  viewport: Viewport;
  /** Whose library draws it, when that isn't the screen itself. */
  owner?: Pick<Snippet, "library">;
  /**
   * Whether the components mount in the browser, as a board frame's do. Tiles
   * stay on the lean server render unless they hold the app's own components,
   * which have nothing real to show without it.
   */
  mounts: boolean;
  /** Nothing draws selection chrome over a snippet being edited, so its document does. */
  selectionRing?: boolean;
  /** The class names to compile: this tree is in none of the files Tailwind scans. */
  candidates: string[];
}

export interface PreviewError {
  status: 400 | 404;
  message: string;
}

const missing = (what: string): Result<never, PreviewError> =>
  err({ status: 404, message: `${what} not found` });

const TILE: Viewport = { w: 480, h: 200 };
const SNIPPET: Viewport = { w: 480, h: 320 };

/** `min-h-screen` fills whatever size the canvas asked for; without it a preview sits top-left. */
const centered = (padding: string) =>
  `min-h-screen w-full flex items-center justify-center ${padding} ring-0 shadow-none bg-transparent rounded-none`;

/** A snippet as its library tile shows it: one instance, centered. */
export function snippetPreview(
  ctx: MutationContext,
  snippetId: string,
): Result<PreviewScreen, PreviewError> {
  const snippet = ctx.folder.snippets.get(snippetId);
  if (!snippet) return missing("snippet");
  // Required params get the placeholders the snippet editor shows, so a slot
  // reads the same in both. One with a default is left out: the body's own
  // `$param` lookup supplies it.
  const args = Object.fromEntries(
    snippet.params
      .filter((p) => p.default === undefined)
      .map((p) => [p.name, snippetParamPlaceholder(p)]),
  );
  const instance: Node = {
    $snippet: snippet.id,
    ...(Object.keys(args).length > 0 ? { args } : {}),
  };
  const tree: Node = {
    $ref: surfaceComponent(ctx.defaultProvider),
    props: { className: centered("p-6"), "data-velloo-snippet-preview": "true" },
    children: [instance],
  };
  return ok({
    screen: { id: `${snippet.id}__preview`, name: `${snippet.name} preview`, tree },
    viewport: SNIPPET,
    owner: snippet,
    mounts: usesRepo(tree, ctx.folder.snippets),
    candidates: classNamesIn(tree),
  });
}

/**
 * A snippet's body, for the snippet editor: `$param` references in props take
 * their defaults, and `$param` nodes stay as small tags so the body's paths
 * still match the snippet's tree, where the editor's clicks land.
 */
export function snippetBodyPreview(
  ctx: MutationContext,
  snippetId: string,
): Result<PreviewScreen, PreviewError> {
  const snippet = ctx.folder.snippets.get(snippetId);
  if (!snippet) return missing("snippet");
  const defaults = Object.fromEntries(
    snippet.params.map((p) => [p.name, snippetParamPlaceholder(p)]),
  );
  const tree = resolveSnippetBodyForEdit(snippet.tree, defaults, snippet.id);
  return ok({
    screen: { id: `${snippet.id}__body`, name: `${snippet.name} body`, tree },
    viewport: SNIPPET,
    owner: snippet,
    mounts: usesRepo(tree, ctx.folder.snippets),
    selectionRing: true,
    candidates: classNamesIn(tree),
  });
}

/**
 * One library component, centered: a Library tile, or a cell of the variants
 * matrix with `props` (a JSON object) over the showcase's own.
 */
export function componentPreview(
  ctx: MutationContext,
  componentId: string,
  props?: string,
): Result<PreviewScreen, PreviewError> {
  let overrides: Record<string, unknown> | undefined;
  if (props) {
    try {
      const parsed: unknown = JSON.parse(props);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        overrides = parsed as Record<string, unknown>;
      }
    } catch {
      return err({ status: 400, message: "invalid props JSON" });
    }
  }
  const tree: Node = {
    $ref: surfaceComponent(ctx.defaultProvider),
    props: { className: centered("p-4") },
    children: [buildShowcaseTree(componentId, overrides)],
  };
  // Drawn by the folder's default library, where the showcases live.
  return ok({
    screen: { id: `${componentId}__preview`, name: `${componentId} preview`, tree },
    viewport: TILE,
    mounts: false,
    candidates: classNamesIn(tree),
  });
}

/** One of the app's own components in one of its catalog preview states. */
export async function repoPreview(
  ctx: MutationContext,
  componentId: string,
  stateIndex = 0,
): Promise<Result<PreviewScreen, PreviewError>> {
  const catalog = ctx.repo ? await ctx.repo.catalog().catch(() => null) : null;
  const entry = catalog?.byId.get(componentId);
  if (!entry) return missing("repository component");
  const state = entry.states[stateIndex]?.props ?? {};
  const props: Record<string, unknown> =
    Object.keys(state).length > 0
      ? { ...state }
      : entry.acceptsChildren
        ? { children: entry.name }
        : {};
  const tree: Node = { $ref: entry.name, $repo: entry.identity, props };
  return ok({
    // A catalog key (`repo::./src/x#Name`) is not a valid screen id.
    screen: { id: "repo-preview", name: `${entry.name} preview`, tree },
    viewport: TILE,
    mounts: true,
    candidates: classNamesIn(tree),
  });
}

/** The design-language specimen, mounted as a board frame is. `theme` is one held only in memory. */
export async function specimenPreview(
  ctx: MutationContext,
  themeName?: string,
  theme?: Theme,
): Promise<PreviewScreen> {
  const screen = await specimenScreen(ctx, themeName, theme);
  return {
    screen,
    viewport: { w: 1280, h: 900 },
    mounts: true,
    candidates: classNamesIn(screen.tree),
  };
}

function usesRepo(
  node: Node,
  snippets: ReadonlyMap<string, Snippet>,
  seen = new Set<string>(),
): boolean {
  if (isSnippetInstance(node)) {
    const snippet = snippets.get(node.$snippet);
    if (!snippet || seen.has(snippet.id)) return false;
    return usesRepo(snippet.tree, snippets, new Set([...seen, snippet.id]));
  }
  if (!isComponentNode(node)) return false;
  return (
    isRepoNode(node) ||
    componentTypesIn(node.props ?? {}).some((type) => type.$repo !== undefined) ||
    (node.children ?? []).some((child) => usesRepo(child, snippets, seen))
  );
}
