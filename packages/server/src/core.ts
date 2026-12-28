/**
 * `@velloo/server/core` — velloo's design core, for hosts other than the
 * daemon.
 *
 * Velloo cloud edits and renders designs with this, not with a second
 * implementation: the same folder model, the same validated mutations, the
 * same frame document. What the daemon gets from disk and from the app's
 * repository, a host provides itself:
 *
 * - the folder's files — `loadDesignFolderFromFiles`, from a file map;
 * - where writes go — a `FolderStore` on `folder.store` (`collectingFolderStore`
 *   turns each mutation into a changeset);
 * - the app's components — a `RepoComponentsView` on `ctx.repo` backed by an
 *   uploaded catalog, and an uploaded palette bundle for the frame's client
 *   mount (`paletteMount`);
 * - Tailwind's input — `TailwindJit` scans `designFiles` instead of a folder.
 *
 * Importing this loads neither Playwright nor the code generator: a test pins
 * that (`__tests__/core-imports.test.ts`).
 */

import type { FrameworkAdapter } from "@velloo/provider";
import type { RenderOptions } from "@velloo/renderer/render-to-html";
import { collectSerializedRefs, serializeTree } from "@velloo/renderer/serialize-tree";
import type { Screen, Theme } from "@velloo/schema";
import type { MutationContext } from "./mutations/context.ts";
import { libraryIdForScreen, providerForScreen } from "./mutations/lookup.ts";

export { expandPrompt, type ThreadLookup } from "./agent/context.ts";
export {
  activeBoards,
  type DesignFolder,
  loadDesignFolder,
  loadDesignFolderFromFiles,
  orderedBoards,
  themeByName,
} from "./design-folder.ts";
export { type EditConflict, editConflicts } from "./edit-guard.ts";
export {
  collectingFolderStore,
  type FolderReader,
  type FolderStore,
  memoryFolderReader,
} from "./folder-store.ts";
export {
  createDesignToolSurface,
  DESIGN_OPERATIONS,
  type DesignSurfaceTool,
  type DesignToolSurface,
} from "./mcp/design-surface.ts";
export type { RepoComponentsView } from "./mutations/context.ts";
export * from "./mutations/index.ts";
export { libraryIdForScreen, providerForScreen } from "./mutations/lookup.ts";
export { resolveLocator } from "./path.ts";
export {
  componentPreview,
  type PreviewError,
  type PreviewScreen,
  repoPreview,
  snippetBodyPreview,
  snippetPreview,
  specimenPreview,
} from "./preview-screens.ts";
export { createServerProviderLoader, resolveProviders } from "./providers.ts";
export {
  type FrameRenderInput,
  frameCsp,
  frameErrorDocument,
  renderFrame,
} from "./render-frame.ts";
export { createDesignApi } from "./routes/design-api.ts";
export * as mutationBodies from "./routes/mutate-schemas.ts";
export { TailwindJit } from "./styles/tailwind-jit.ts";
export { extraThemeBlock } from "./styles/theme-block.ts";

/** An uploaded palette: one library's bundle and exactly the refs it mounts. */
export interface UploadedPalette {
  /** Where frames load the bundle from — the host's own URL for it. */
  url: string;
  refs: ReadonlySet<string>;
  /** Refs the bundle leaves to the server render (`CloudKitLibrary.staticRefs`). */
  staticRefs?: readonly string[];
}

/**
 * Whether a screen's components mount from the uploaded palette, and the
 * frame's client-mount option when they do. A screen whose refs aren't all in
 * the palette keeps velloo's server render, where a missing component draws
 * velloo's "not in this library" stand-in.
 */
export function paletteMount(
  ctx: MutationContext,
  screen: Screen,
  palettes: Readonly<Record<string, UploadedPalette>>,
  theme: Theme,
  dark: boolean,
):
  | { mounted: true; option: NonNullable<RenderOptions["canvasBundle"]> }
  | { mounted: false; missing: string[] } {
  const refs = collectSerializedRefs(serializeTree(screen.tree, { snippets: ctx.folder.snippets }));
  const palette = palettes[libraryIdForScreen(ctx, screen)];
  if (!palette || refs.length === 0) return { mounted: false, missing: [] };
  const missing = refs.filter((ref) => !palette.refs.has(ref));
  if (missing.length > 0) return { mounted: false, missing };
  const provider = providerForScreen(ctx, screen) as FrameworkAdapter;
  return {
    mounted: true,
    option: {
      url: palette.url,
      themeOptions: provider.themeToNative?.(theme, dark) ?? null,
      ...(palette.staticRefs && palette.staticRefs.length > 0
        ? { staticRefs: [...palette.staticRefs] }
        : {}),
    },
  };
}
