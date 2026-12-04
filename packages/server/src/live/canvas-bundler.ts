import {
  type CanvasBundleSpec,
  type ComponentProvider,
  type FrameworkAdapter,
  type StyleChannelKind,
  styleChannelOf,
} from "@velloo/provider";
import { type HostApp, parseRepoKey, type Screen, type Theme } from "@velloo/schema";
import type { DesignFolder } from "../design-folder.ts";
import { extensionStaticRefs, type StaticRefNotes } from "../extensions/registry.ts";
import type { RepoComponents } from "../repo/catalog.ts";
import { aliasPairs, hostAppRootFrom, pathKey } from "./bundle-core.ts";
import {
  buildCanvasBundle,
  type CanvasBundleResult,
  type CanvasComponentDiagnostic,
  type RepoBundleInput,
} from "./canvas-bundle.ts";

const EMPTY: CanvasBundleResult = {
  code: "export function mountScreen() {}\n",
  errors: [],
  usable: false,
  diagnostics: [],
};

/** The client-mount wiring a render embeds: bundle URL, theme inputs, and static fallbacks. */
interface CanvasMountOption {
  url: string;
  themeOptions: unknown;
  /** What the preview entry receives: scheme, Velloo theme, each app's recipe theme. */
  preview?: unknown;
  staticRefs?: string[] | undefined;
}

/** A screen's client mount for a render or capture; undefined ⇒ it stays a server render. */
export type CanvasBundleFor = (
  screen: Screen,
  theme: Theme,
  dark: boolean,
) => Promise<CanvasMountOption | undefined>;

interface Entry {
  cached: CanvasBundleResult | null;
  buildPromise: Promise<CanvasBundleResult> | null;
}

export interface CanvasBundlerOptions {
  /** The folder's repository components: resolves `repo:` refs, previews and recipes. */
  repo?: RepoComponents | undefined;
  /** The style channel a library's screens render with (the `none` provider's CSS choice). */
  channelFor?: ((libraryId: string) => StyleChannelKind | undefined) | undefined;
  /**
   * Refs no browser bundle can have a source for — the folder's extensions —
   * and what stands in for each inside a mount. Read per build rather than
   * passed per call, because the callers that matter don't know: the
   * `/api/canvas/bundle.js` route has only the ids from the URL and must still
   * produce the same `staticRefs` the document was rendered against. Safe
   * because a `config-changed` broadcast clears the whole cache.
   */
  staticRefs?: (() => StaticRefNotes) | undefined;
  /**
   * A library's Velloo-owned refs — the helpers and bare primitives, by its
   * manifest, since a library can have its own `Box`. One drawn from its
   * server render inside a mount is its real implementation, not a stand-in.
   */
  vellooRefs?: ((libraryId: string) => Promise<ReadonlySet<string>>) | undefined;
  /** How many bundles (and runtime reports) are kept; default {@link MAX_ENTRIES}. */
  maxEntries?: number | undefined;
}

/** A bundle URL query flag: the frame's own runtime report is not recorded (see recordReported). */
export const UNREPORTED_BUNDLE = "unreported";

/**
 * Cache of framework-native browser bundles, keyed by library and the exact
 * component refs used by a screen. A source edit invalidates only the bundles
 * that compiled the edited file and bumps the URL version.
 *
 * A screen with repository components ALWAYS mounts, whether or not its
 * adapter declares a `canvasBundleSpec`: the spec is optional throughout the
 * build, and the adapter's own components are then drawn from their server
 * render inside the mount (`staticRefs`). Only a screen with no repository
 * components turns on the spec — without one it gets the inert stub and stays
 * on SSR. So "this adapter has no spec" never means "nothing mounts here".
 *
 * Mounting is per component, not per screen. A ref the bundle has no source
 * for — one of the folder's extensions, or a component file that won't compile
 * — is drawn from its own server render inside the mount, so it costs the
 * screen nothing: every component that does have a source still renders for
 * real beside it. Only a screen where nothing at all would mount stays on SSR.
 */
export class CanvasBundler {
  private entries = new Map<string, Entry>();
  private runtime = new Map<string, CanvasComponentDiagnostic[]>();
  private runtimeById = new Map<string, CanvasComponentDiagnostic>();
  private _version = 0;

  constructor(
    private readonly folderRoot: string,
    private readonly hostAppFor: () => HostApp | undefined,
    private readonly specFor: (libraryId: string) => CanvasBundleSpec | undefined,
    private readonly minify = false,
    private readonly opts: CanvasBundlerOptions = {},
  ) {}

  private get maxEntries(): number {
    return this.opts.maxEntries ?? MAX_ENTRIES;
  }

  /** Live entry count — the eviction bound is asserted in tests. */
  get size(): number {
    return this.entries.size;
  }

  /** Cache-bust token bumped on invalidate; the iframe fetches `?v=<version>`. */
  get version(): number {
    return this._version;
  }

  /**
   * Drop cached bundles. With `changed` files, only bundles that compiled one
   * of them go — editing one component leaves every unrelated screen's bundle
   * warm. Without, everything goes.
   */
  invalidate(changed?: readonly string[]): void {
    this.runtime.clear();
    this.runtimeById.clear();
    if (!changed || changed.length === 0) {
      this.entries.clear();
      this._version++;
      return;
    }
    const touched = new Set(changed.map(pathKey));
    let dropped = false;
    for (const [key, entry] of this.entries) {
      const inputs = entry.cached?.inputs;
      if (!inputs || inputs.some((input) => touched.has(pathKey(input)))) {
        this.entries.delete(key);
        dropped = true;
      }
    }
    if (dropped) this._version++;
  }

  sourceDirs(libraryIds: readonly string[]): string[] {
    const dirs = new Set<string>();
    for (const libraryId of libraryIds) {
      for (const dir of this.specFor(libraryId)?.sourceDirs?.() ?? []) dirs.add(dir);
    }
    for (const dir of this.opts.repo?.watchDirs() ?? []) dirs.add(dir);
    return [...dirs];
  }

  diagnostics(libraryId: string, componentIds: readonly string[]): CanvasComponentDiagnostic[] {
    return this.entries.get(this.cacheKey(libraryId, componentIds))?.cached?.diagnostics ?? [];
  }

  /**
   * Record what a mounted frame found. A frame whose bundle URL carries
   * {@link UNREPORTED_BUNDLE} asked not to be taken at its word from its own
   * report — the sweep mounts components without props they need, and judges
   * and records what it found itself.
   */
  recordReported(bundleUrl: string, items: unknown): void {
    if (new URL(bundleUrl, "http://velloo.local").searchParams.has(UNREPORTED_BUNDLE)) return;
    this.recordRuntime(bundleUrl, items);
  }

  /**
   * What a mounted frame found at runtime — a component that threw, a missing
   * provider, a stylesheet that never loaded — reported by the iframe for the
   * bundle URL it mounted. Only well-formed entries are kept: the page is the
   * user's own code on localhost, but still not trusted to shape our state.
   */
  recordRuntime(bundleUrl: string, items: unknown): void {
    const params = new URL(bundleUrl, "http://velloo.local").searchParams;
    const refs = params.get("refs");
    const lib = params.get("lib");
    if (!refs || !Array.isArray(items)) return;
    const clean: CanvasComponentDiagnostic[] = [];
    for (const item of items.slice(0, 500)) {
      if (!item || typeof item !== "object") continue;
      const { id, status, code, note, name, remedy } = item as Record<string, unknown>;
      if (typeof id !== "string" || typeof status !== "string") continue;
      clean.push({
        id: id.slice(0, 300),
        status: status.slice(0, 20) as CanvasComponentDiagnostic["status"],
        ...(typeof code === "string"
          ? { code: code.slice(0, 40) as NonNullable<CanvasComponentDiagnostic["code"]> }
          : {}),
        ...(typeof note === "string" ? { note: note.slice(0, 600) } : {}),
        ...(typeof name === "string" ? { name: name.slice(0, 120) } : {}),
        ...(typeof remedy === "string" ? { remedy: remedy.slice(0, 400) } : {}),
      });
    }
    this.runtime.set(refsKey(refs.split(",")), clean);
    // Also per component, so what one frame found answers for that component
    // anywhere: the Library asks about a shelf, a screen mounted a different
    // set, and without this the only runtime verdict it could ever see would
    // be from the component's own preview. Adapter components are kept too —
    // a build check cannot tell whether one actually rendered — but under
    // their library, since two libraries in one folder can both have a
    // `Button`. A report that names no library can't be attributed, so it
    // only answers for the exact set it mounted.
    for (const entry of clean) {
      const key = entry.id.startsWith("repo:") ? entry.id : lib ? libraryKey(lib, entry.id) : null;
      if (key) this.runtimeById.set(key, entry);
    }
    while (this.runtime.size > this.maxEntries) {
      const oldest = this.runtime.keys().next();
      if (oldest.done) break;
      this.runtime.delete(oldest.value);
    }
    while (this.runtimeById.size > this.maxEntries) {
      const oldest = this.runtimeById.keys().next();
      if (oldest.done) break;
      this.runtimeById.delete(oldest.value);
    }
  }

  /** The latest runtime report for a screen's refs, if a frame has mounted it. */
  runtimeDiagnostics(componentIds: readonly string[]): CanvasComponentDiagnostic[] | undefined {
    return this.runtime.get(refsKey(componentIds));
  }

  /** What any mounted frame last found about these repository components, in id order. */
  runtimeForComponents(componentIds: readonly string[]): CanvasComponentDiagnostic[] {
    return componentIds
      .map((id) => this.runtimeById.get(id))
      .filter((entry): entry is CanvasComponentDiagnostic => entry !== undefined);
  }

  /** The same for one library's own components, which are only unique within it. */
  runtimeForLibrary(
    libraryId: string,
    componentIds: readonly string[],
  ): CanvasComponentDiagnostic[] {
    return this.runtimeForComponents(componentIds.map((id) => libraryKey(libraryId, id)));
  }

  /** Whether this library can mount a screen with these refs at all. */
  canMount(libraryId: string, componentIds: readonly string[]): boolean {
    const spec = this.specFor(libraryId);
    const hasRepo =
      this.opts.repo !== undefined && componentIds.some((id) => id.startsWith("repo:"));
    if (hasRepo) return true;
    return spec !== undefined && !spec.onlyWithRepository;
  }

  async build(libraryId: string, componentIds: readonly string[]): Promise<CanvasBundleResult> {
    if (!this.canMount(libraryId, componentIds)) return EMPTY;
    const spec = this.specFor(libraryId);
    const key = this.cacheKey(libraryId, componentIds);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { cached: null, buildPromise: null };
      this.entries.set(key, entry);
    }
    if (entry.cached) {
      // Re-insert so `evict` drops the least recently used, not the oldest built.
      this.entries.delete(key);
      this.entries.set(key, entry);
      return entry.cached;
    }
    if (entry.buildPromise) return entry.buildPromise;
    const repo = this.repoInput(componentIds);
    const primary = repo ? repo.host(repo.primaryApp) : undefined;
    const hostApp = this.hostAppFor();
    const hostRoot = primary?.hostRoot ?? hostAppRootFrom(this.folderRoot, hostApp);
    const channel = this.opts.channelFor?.(libraryId);
    const scopedSpec: CanvasBundleSpec | undefined = spec
      ? { ...spec, components: (ids) => spec.components(ids, { channel }) }
      : undefined;
    const current = entry;
    const build = async () =>
      buildCanvasBundle(
        hostRoot,
        scopedSpec,
        componentIds,
        primary?.aliases ?? aliasPairs(hostApp, hostRoot),
        this.minify,
        repo,
        this.opts.staticRefs?.(),
        await this.opts.vellooRefs?.(libraryId),
      );
    current.buildPromise = build().then(
      (r) => {
        current.cached = r;
        current.buildPromise = null;
        this.evict();
        return r;
      },
      (error: unknown) => {
        // `buildCanvasBundle` is contractually never-throwing, but a bug or an
        // unwritable tmpdir must not park a rejected promise in the cache —
        // every later call would re-throw it and 500 the frame render forever.
        current.buildPromise = null;
        return {
          ...EMPTY,
          errors: [{ message: error instanceof Error ? error.message : String(error) }],
        };
      },
    );
    return current.buildPromise;
  }

  /**
   * The repository side of a build: the app most of the screen's components
   * come from mounts it (its React, its preview entry); the rest resolve
   * against their own apps.
   */
  private repoInput(componentIds: readonly string[]): RepoBundleInput | undefined {
    const repo = this.opts.repo;
    if (!repo) return undefined;
    const apps = componentIds
      .filter((id) => id.startsWith("repo:"))
      .map((id) => parseRepoKey(id)?.app);
    if (apps.length === 0) return undefined;
    const counts = new Map<string | undefined, number>();
    for (const app of apps) counts.set(app, (counts.get(app) ?? 0) + 1);
    const primaryApp = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    return {
      host: (app) => repo.host(app),
      preview: (app) => repo.preview(app),
      recipes: (app) => repo.recipes(app),
      primaryApp,
    };
  }

  private cacheKey(libraryId: string, componentIds: readonly string[]): string {
    const channel = this.opts.channelFor?.(libraryId) ?? "";
    return `${libraryId}:${channel}:${[...new Set(componentIds)].sort().join(",")}`;
  }

  /**
   * Bound the cache. Entries are keyed by the exact ref set a screen uses, and
   * `/api/canvas/status`, `/bundle.js` and the `component_status` tool all key
   * off caller-supplied ids — so without a cap a long design session accretes a
   * full `Bun.build` output per distinct ref set and never gives it back.
   */
  private evict(): void {
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (oldest.done) return;
      this.entries.delete(oldest.value);
    }
  }
}

/**
 * The bundler a design folder's captures and canvas share, wired to the folder's
 * live config so a `config-changed` reload is seen on the next build. One
 * definition because the daemon and `velloo publish` must mount a screen the
 * same way, or a published preview stops matching the canvas.
 */
export function folderCanvasBundler(
  folder: DesignFolder,
  providers: Record<string, ComponentProvider>,
  repo: RepoComponents,
  minify: boolean,
): CanvasBundler {
  return new CanvasBundler(
    folder.root,
    () => folder.config.hostApp,
    (libraryId) => (providers[libraryId] as FrameworkAdapter | undefined)?.canvasBundleSpec,
    minify,
    {
      repo,
      channelFor: (libraryId) => {
        const provider = providers[libraryId];
        return provider
          ? styleChannelOf(provider, folder.config.styling?.framework).kind
          : undefined;
      },
      staticRefs: () => extensionStaticRefs(folder.config.extensions),
      vellooRefs: async (libraryId) => {
        // A manifest that fails to load leaves the refs reported as fallbacks,
        // which is only less precise — never a reason to lose the mount.
        try {
          const manifest = (await providers[libraryId]?.loadManifest()) ?? [];
          return new Set(
            manifest.filter((entry) => entry.source === "velloo").map((entry) => entry.id),
          );
        } catch {
          return new Set<string>();
        }
      },
    },
  );
}

/** Roughly a screen's worth of distinct ref sets per library, times a few. */
const MAX_ENTRIES = 48;

function refsKey(ids: readonly string[]): string {
  return [...new Set(ids)].sort().join(",");
}

function libraryKey(libraryId: string, id: string): string {
  return `${libraryId}\u0000${id}`;
}
