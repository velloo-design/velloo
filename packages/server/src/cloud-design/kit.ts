import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import type { CloudUploadKind } from "@velloo/protocol/cloud-design";
import type { ComponentProvider } from "@velloo/provider";
import type { Node } from "@velloo/schema";
import type { DesignFolder } from "../design-folder.ts";
import { designSystemDoc } from "../design-system.ts";
import { folderCanvasBundler } from "../live/canvas-bundler.ts";
import { appStylesheetFor } from "../repo/app-stylesheet.ts";
import { createRepoComponents } from "../repo/store.ts";

/**
 * The app's component kit: what velloo cloud needs to render and validate a
 * design without the repository. Built here, on the developer's machine, with
 * the same bundler the local canvas uses — the cloud never builds or runs the
 * repository; it only serves these files to sandboxed frames.
 *
 * - `bundles/<library>.js` — one palette bundle per library, over every
 *   component the library and the app offer, not only the ones the screens use
 *   today: the cloud's palette is exactly what this bundle mounts.
 * - `catalog.json` — the components' names and props, for the inspector and
 *   for validating edits.
 * - `styles/app.css` — the app's global stylesheet, already compiled.
 * - `rules/DESIGN.md` — the repository's design rules, when they live outside
 *   the design folder.
 */

/** Bumped when a kit's layout changes in a way an older cloud would misread. */
export const CLOUD_KIT_FORMAT = 1;

export interface CloudKitFile {
  path: string;
  bytes: Uint8Array;
  type: string;
  kind: Extract<CloudUploadKind, "bundle" | "catalog" | "style" | "rules">;
}

export interface CloudKitLibrary {
  /** Kit path of the library's palette bundle. */
  bundle: string;
  /** The refs the bundle mounts: the cloud palette for this library. */
  refs: string[];
  /** Refs the bundler could not compile for the browser; the cloud shows a stand-in. */
  unavailable: string[];
}

export interface CloudKit {
  format: number;
  files: CloudKitFile[];
  libraries: Record<string, CloudKitLibrary>;
  /** Why parts of the kit won't render in the cloud, in words a person can act on. */
  problems: string[];
}

const encode = (text: string) => new TextEncoder().encode(text);

export async function buildCloudKit(
  folder: DesignFolder,
  providers: Record<string, ComponentProvider>,
): Promise<CloudKit> {
  const repo = createRepoComponents(folder, providers);
  const bundler = folderCanvasBundler(folder, providers, repo, true);
  const files: CloudKitFile[] = [];
  const libraries: Record<string, CloudKitLibrary> = {};
  const problems: string[] = [];

  const catalog = await repo.catalog().catch((error: unknown) => {
    problems.push(
      `Your app's own components couldn't be read (${error instanceof Error ? error.message : String(error)}); the cloud offers only the libraries' components.`,
    );
    return null;
  });
  const repoRefs = (catalog?.entries ?? []).map((entry) => entry.key);

  const manifests: Record<string, unknown> = {};
  for (const [libraryId, provider] of Object.entries(providers)) {
    const manifest = await provider.loadManifest().catch(() => []);
    manifests[libraryId] = manifest;
    const refs = [...new Set([...manifest.map((d) => d.id), ...repoRefs])].sort();
    if (refs.length === 0) continue;
    if (!bundler.canMount(libraryId, refs)) {
      problems.push(
        `The "${libraryId}" library can't run in the browser, so the cloud draws its screens with Velloo's own components instead of yours.`,
      );
      continue;
    }
    const built = await bundler.build(libraryId, refs);
    if (!built.usable) {
      const first = built.errors[0]?.message ?? "no component compiled";
      problems.push(`The "${libraryId}" components didn't build for the browser: ${first}`);
      continue;
    }
    const unavailable = built.diagnostics
      .filter((entry) => entry.status === "unavailable")
      .map((entry) => entry.id)
      .sort();
    if (unavailable.length > 0) {
      problems.push(
        `${unavailable.length} component${unavailable.length === 1 ? "" : "s"} in "${libraryId}" didn't compile for the browser and will show a stand-in: ${unavailable.slice(0, 8).join(", ")}${unavailable.length > 8 ? ", …" : ""}`,
      );
    }
    const path = `bundles/${libraryId}.js`;
    files.push({ path, bytes: encode(built.code), type: "text/javascript", kind: "bundle" });
    libraries[libraryId] = {
      bundle: path,
      refs: refs.filter((ref) => !unavailable.includes(ref)),
      unavailable,
    };
  }

  files.push({
    path: "catalog.json",
    bytes: encode(
      JSON.stringify({
        format: CLOUD_KIT_FORMAT,
        libraries: manifests,
        repo: catalog?.entries ?? [],
      }),
    ),
    type: "application/json",
    kind: "catalog",
  });

  // A tree with no repository component is the default app's (see appStylesheetFor).
  const plain: Node = { $ref: "Box", props: {}, children: [] };
  const appCss = await appStylesheetFor(repo, plain).catch(() => "");
  if (appCss) {
    files.push({ path: "styles/app.css", bytes: encode(appCss), type: "text/css", kind: "style" });
  }

  const rules = designSystemDoc(folder);
  if (rules) {
    const inside = !relative(folder.root, rules.absolutePath).startsWith("..");
    if (!inside) {
      files.push({
        path: "rules/DESIGN.md",
        bytes: new Uint8Array(await readFile(rules.absolutePath)),
        type: "text/markdown",
        kind: "rules",
      });
    }
  }

  return { format: CLOUD_KIT_FORMAT, files, libraries, problems };
}
