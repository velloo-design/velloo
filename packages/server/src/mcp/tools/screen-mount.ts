import { collectSerializedRefs, serializeTree } from "@velloo/renderer/serialize-tree";
import type { Screen } from "@velloo/schema";
import type { CanvasBundleResult } from "../../live/canvas-bundle.ts";
import type { CanvasBundler } from "../../live/canvas-bundler.ts";
import type { DaemonContext } from "../../mutations/context.ts";
import { libraryIdForScreen } from "../../mutations/lookup.ts";

/**
 * How a screen renders in the canvas and in every capture. Mounting is per
 * component: a ref the bundle has no source for — one of the folder's
 * extensions, or a file that won't compile — is drawn from its own server
 * render inside the mount, so it costs its neighbours nothing. `server` is
 * only for a screen where nothing would mount at all.
 */
export type ScreenMount =
  /** The adapter has no browser mount, or the screen uses no components. */
  | { kind: "none" }
  | { kind: "mounted"; libraryId: string; refs: string[]; bundle: CanvasBundleResult }
  /**
   * Every component on the screen is one of the folder's extensions, which
   * Velloo draws itself: the server render already IS the screen, so there is
   * nothing to mount and nothing to warn about. Live islands still mount.
   */
  | { kind: "extensions-only"; libraryId: string; reason: string; bundle: CanvasBundleResult }
  | {
      kind: "server";
      libraryId: string;
      reason: string;
      bundle?: CanvasBundleResult;
    };

export async function screenMount(
  ctx: DaemonContext,
  canvasBundler: CanvasBundler,
  screen: Screen,
): Promise<ScreenMount> {
  const refs = collectSerializedRefs(serializeTree(screen.tree, { snippets: ctx.folder.snippets }));
  if (refs.length === 0) return { kind: "none" };
  const libraryId = libraryIdForScreen(ctx, screen);
  if (!canvasBundler.canMount(libraryId, refs)) return { kind: "none" };
  // The bundler declares extensions static (`extensionStaticRefs`), so each is
  // drawn from its server render inside the mount beside the components that
  // do mount for real.
  const bundle = await canvasBundler.build(libraryId, refs);
  if (bundle.usable) return { kind: "mounted", libraryId, refs, bundle };
  const blocked = bundle.diagnostics.filter((entry) => entry.status === "unavailable");
  const extensionsOnly =
    blocked.length === 0 &&
    bundle.errors.length === 0 &&
    bundle.diagnostics.length > 0 &&
    bundle.diagnostics.every((entry) => entry.code === "extension");
  if (extensionsOnly) {
    const ids = bundle.diagnostics.map((entry) => entry.id);
    return {
      kind: "extensions-only",
      libraryId,
      reason: `every component it uses is an extension (${ids.join(", ")}), which Velloo draws on the server itself, so there is nothing to client-mount`,
      bundle,
    };
  }
  const reason = blocked.length
    ? `${blocked.map((entry) => entry.id).join(", ")} ${blocked.length === 1 ? "has" : "have"} no source that compiles for the browser`
    : `the browser bundle failed to build: ${bundle.errors[0]?.message ?? "no components resolved"}`;
  return { kind: "server", libraryId, reason, bundle };
}
