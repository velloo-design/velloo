import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import type { CloudUploadKind } from "@velloo/protocol/cloud-design";
import type { ComponentProvider } from "@velloo/provider";
import type { Node } from "@velloo/schema";
import type { DesignFolder } from "../design-folder.ts";
import { designSystemDoc } from "../design-system.ts";
import type { CanvasBundleResult } from "../live/canvas-bundle.ts";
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

/** A palette bundle over this fails setup: frames would load it on every open. */
export const CLOUD_KIT_BUNDLE_LIMIT_BYTES = 10 * 1024 * 1024;

/** Node's own modules: a browser bundle that imports one was built from server code. */
const NODE_BUILTINS =
  /(?:^|["'\s])(?:node:[a-z_/]+|fs|fs\/promises|path|os|child_process|net|tls|dns|http2?|https|zlib|stream|worker_threads|cluster|crypto|module|v8|vm|readline|perf_hooks|async_hooks)(?:["'\s]|$)/;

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
  /**
   * Refs the bundle doesn't carry but the mount draws from the server render
   * (velloo's own components with no browser source). The frame's client mount
   * must be told, or it treats them as missing.
   */
  staticRefs: string[];
}

/** Something that stops setup: the file it is about and what to do. */
export interface CloudKitFailure {
  file: string;
  message: string;
  fix: string;
}

export interface CloudKit {
  format: number;
  files: CloudKitFile[];
  libraries: Record<string, CloudKitLibrary>;
  /** Why parts of the kit won't render in the cloud, in words a person can act on. */
  problems: string[];
  /** What stops setup. Empty when the kit can upload. */
  failures: CloudKitFailure[];
}

const encode = (text: string) => new TextEncoder().encode(text);

/**
 * What about one library's palette bundle stops setup: a build that failed, an
 * import of a module that only runs on a server, or a bundle over the size
 * limit. Each names the file and the fix. Components the bundler left out
 * (server-only components, ones with no browser source) don't stop setup —
 * they show a stand-in, as they do on the local canvas.
 */
export function bundleFailures(
  path: string,
  built: Pick<CanvasBundleResult, "usable" | "errors" | "code">,
): CloudKitFailure[] {
  const out: CloudKitFailure[] = [];
  const serverOnly = built.errors.filter((e) => NODE_BUILTINS.test(e.message));
  for (const error of serverOnly) {
    out.push({
      file: error.importPath ?? path,
      message: `imports a module that only runs on a server (${error.message})`,
      fix: "Move the server code out of that component, or leave the component out of the design with hostApp.components.exclude in .design/config.json, then run setup again.",
    });
  }
  if (!built.usable) {
    if (serverOnly.length === 0) {
      const first = built.errors[0];
      out.push({
        file: first?.importPath ?? path,
        message: `didn't build for the browser: ${first?.message ?? "no component compiled"}`,
        fix: "Fix that build error (the local canvas shows the same one), or leave the component out with hostApp.components.exclude in .design/config.json, then run setup again.",
      });
    }
    return out;
  }
  if (built.code.length > CLOUD_KIT_BUNDLE_LIMIT_BYTES) {
    out.push({
      file: path,
      message: `is ${(built.code.length / 1024 / 1024).toFixed(1)} MB, over the ${CLOUD_KIT_BUNDLE_LIMIT_BYTES / 1024 / 1024} MB limit for a palette bundle`,
      fix: "Leave out components designers don't need with hostApp.components.exclude in .design/config.json, then run setup again.",
    });
  }
  return out;
}

export async function buildCloudKit(
  folder: DesignFolder,
  providers: Record<string, ComponentProvider>,
): Promise<CloudKit> {
  const repo = createRepoComponents(folder, providers);
  const bundler = folderCanvasBundler(folder, providers, repo, true);
  const files: CloudKitFile[] = [];
  const libraries: Record<string, CloudKitLibrary> = {};
  const problems: string[] = [];
  const failures: CloudKitFailure[] = [];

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
    const path = `bundles/${libraryId}.js`;
    const blocking = bundleFailures(path, built);
    if (blocking.length > 0) {
      failures.push(...blocking);
      continue;
    }
    const serverOnlyComponents = built.diagnostics.filter((d) => d.code === "server-only");
    if (serverOnlyComponents.length > 0) {
      problems.push(
        `${serverOnlyComponents.length} of your components only run on a server and show a stand-in in the cloud, as they do on the local canvas: ${serverOnlyComponents
          .slice(0, 6)
          .map((d) => d.name ?? d.id)
          .join(", ")}${serverOnlyComponents.length > 6 ? ", …" : ""}`,
      );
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
    files.push({ path, bytes: encode(built.code), type: "text/javascript", kind: "bundle" });
    libraries[libraryId] = {
      bundle: path,
      refs: refs.filter((ref) => !unavailable.includes(ref)),
      unavailable,
      staticRefs: [...(built.staticRefs ?? [])].sort(),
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

  return { format: CLOUD_KIT_FORMAT, files, libraries, problems, failures };
}
