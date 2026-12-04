import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ComponentGroup, FrameworkRecipe } from "@velloo/provider";
import {
  type Config,
  type HostApp,
  type RepoComponentOverride,
  type RepoComponentRef,
  RepoComponentsManifestSchema,
  repoKey,
} from "@velloo/schema";
import { resolveHostPackage } from "../host-resolve.ts";
import { aliasPairs, hostAppRootFrom, pathKey } from "../live/bundle-core.ts";
import {
  type DeclarationIndex,
  emptyIndex,
  indexLocalDeclarations,
  indexPackageDeclarations,
  packageExportNames,
  propsFor,
  type RepoPropDescriptor,
  resolveDeclaration,
  variantPropsFor,
} from "./declarations.ts";
import {
  type DiscoveredComponent,
  type DiscoveryResult,
  discoverRepoComponents,
} from "./discover.ts";
import { type PreviewEntry, resolvePreviewEntry } from "./preview.ts";
import { recipeForSpecifier, recipesForHost } from "./recipes/index.ts";
import {
  declaresName,
  docCommentOf,
  type HookCall,
  type ModuleScan,
  scanModule,
} from "./source-scan.ts";
import { collectStoryStates, type PreviewState } from "./stories.ts";

/**
 * The repository component catalog: what the app's own code renders, with
 * extracted props, preview states and provenance, laid over the active
 * provider rather than replacing it. Built lazily per host app and cached
 * until one of the files it read changes.
 */

export interface RepoCatalogEntry {
  /**
   * What agents write: the JSX name, qualified (`Mantine.Button`) only when the
   * name would otherwise collide with a provider component, helper, extension
   * or another repository component.
   */
  id: string;
  /** The JSX name the app writes — what the node's `$ref` and emitted code use. */
  name: string;
  identity: RepoComponentRef;
  key: string;
  source: "package" | "local";
  packageName?: string | undefined;
  /** Compound root: `Tabs` for `Tabs.List`. */
  family: string;
  group?: ComponentGroup | undefined;
  description?: string | undefined;
  props: RepoPropDescriptor[];
  acceptsChildren: boolean;
  /** Compound parts the family declares (`List`, `Tab`, `Panel`). */
  parts?: string[] | undefined;
  states: PreviewState[];
  /** Host-relative call sites, most useful first. */
  provenance: string[];
  /** Built-in framework recipe that speaks for this component. */
  recipe?: string | undefined;
  /** Style props the component accepts per instance. */
  styleProps: string[];
  /**
   * Application data the component reaches for itself — a store, a context, a
   * query — rather than taking as props. Such a component has little to preview
   * from props alone, and needs that data present in the preview entry.
   */
  dataSources?: HookCall[] | undefined;
  /** Why the id was qualified, when it was. */
  qualifiedBecause?: string | undefined;
  /** Found only as a part of a family the app uses, not at a call site. */
  viaFamily?: boolean | undefined;
  /**
   * Set for what the app renders that is not a part to show or check on its
   * own: an icon (one of hundreds its pack exports, placed by name) or a
   * context provider (it draws nothing itself).
   */
  kind?: "icon" | "provider" | undefined;
  /**
   * The id of the component this one is a flat-named part of: `PanelBody` of
   * `Panel`, exported beside it from the same module. The shadcn way of
   * writing a compound, which has no `Panel.Body` to say so.
   */
  partOf?: string | undefined;
  /**
   * Other import paths the app reaches this module by (`./src/components/panel`
   * beside `@/components/panel`). A node saved under one of them is this
   * component: `byKey` answers for each.
   */
  alsoImportedAs?: string[] | undefined;
  proxy?: string | undefined;
}

export interface RepoAppSummary {
  app?: string | undefined;
  hostRoot: string;
  recipes: string[];
  preview: { kind: PreviewEntry["kind"]; label: string };
  wrappers: DiscoveryResult["wrappers"];
  globalStyles: DiscoveryResult["globalStyles"];
  entries: string[];
  skipped: DiscoveryResult["skipped"];
}

export interface RepoCatalog {
  entries: RepoCatalogEntry[];
  /**
   * Entries by id — and, for one whose id is its bare name, also by the
   * qualified form (`Mantine.AppShell`): agents qualify names that don't clash
   * once they have seen others that do, and both mean the same component.
   */
  byId: Map<string, RepoCatalogEntry>;
  byKey: Map<string, RepoCatalogEntry>;
  apps: RepoAppSummary[];
  /** Stale override keys or props, and other catalog-level problems. */
  warnings: string[];
}

/** Packages whose root-level elements are routing structure. */
const ROUTER_PACKAGES = new Set([
  "react-router",
  "react-router-dom",
  "@remix-run/react",
  "@tanstack/react-router",
  "wouter",
]);
const ROUTER_PARTS = /^(\w*Router|Routes?|Outlet|RouterProvider|Switch|Redirect|Navigate)$/;

const withoutExtension = (path: string): string =>
  path
    .replace(/^\.\//, "")
    .replace(/\.(tsx|jsx|ts|js|mts|mjs)$/, "")
    .replace(/\/index$/, "");

/**
 * The catalog's entries a screen could be built from. Discovery records what
 * the app's entries render, and for an app with no components of its own that
 * is its pages and its router: `<Route element={<Reports />}>` finds `Route`
 * and `Reports`, neither of which is a part to design with. A page is a
 * component defined in a file the app enters at; the router's own elements are
 * named by package. Icons and context providers are rendered too, and are no
 * more a part than a page is.
 */
export function buildingBlocks(catalog: RepoCatalog): RepoCatalogEntry[] {
  const entryFiles = new Set(
    catalog.apps.flatMap((app) => app.entries.map((file) => withoutExtension(file))),
  );
  return catalog.entries.filter((entry) => {
    if (entry.kind) return false;
    return entry.source === "package"
      ? !(ROUTER_PACKAGES.has(entry.packageName ?? "") && ROUTER_PARTS.test(entry.name))
      : !entryFiles.has(withoutExtension(entry.identity.importPath));
  });
}

/**
 * The icons the app renders, by the pack they come from. They are listed as a
 * count and a few names rather than one entry each: an app that uses sixty of
 * a pack's thousand icons has not chosen sixty components, and any other icon
 * the pack exports is placed the same way (`resolveName`).
 */
export function iconSources(
  catalog: RepoCatalog,
): { source: string; inUse: number; examples: string[] }[] {
  const bySource = new Map<string, string[]>();
  for (const entry of catalog.entries) {
    if (entry.kind !== "icon") continue;
    const source = entry.packageName ?? "app";
    bySource.set(source, [...(bySource.get(source) ?? []), entry.id]);
  }
  return [...bySource].map(([source, ids]) => ({
    source,
    inUse: ids.length,
    examples: ids.slice(0, 6),
  }));
}

export interface RepoComponentsOptions {
  folderRoot: string;
  config: () => Config;
  /** Ids already taken by the default provider, helpers and extensions. */
  reservedIds: () => Set<string>;
  /** Modules a framework adapter owns (see `DiscoverOptions.owned`). */
  owned?:
    | ((specifier: string, resolved: string | null, exportName?: string) => boolean)
    | undefined;
}

const OVERRIDES_FILE = "repo-components.json";

export class RepoComponents {
  private cached: Promise<RepoCatalog> | null = null;
  /** Each app's global stylesheets, from the last catalog built: what a design with no entry loads. */
  private globalStyles = new Map<string | undefined, RepoAppSummary["globalStyles"]>();
  private readFiles = new Set<string>();
  private packageIndexes = new Map<string, { stamp: string; index: DeclarationIndex }>();
  private exportNames = new Map<string, Set<string>>();

  constructor(private readonly opts: RepoComponentsOptions) {}

  catalog(): Promise<RepoCatalog> {
    if (!this.cached) {
      this.cached = this.build().catch((error: unknown) => {
        this.cached = null;
        throw error;
      });
    }
    return this.cached;
  }

  /**
   * Drop the cached catalog when a changed file is one it was built from, or
   * when the change is unattributed (`changed` empty/absent). Returns whether
   * it dropped — callers use that to decide what else to rebuild.
   */
  invalidate(changed?: readonly string[]): boolean {
    if (!this.cached) return false;
    const relevant =
      !changed ||
      changed.length === 0 ||
      changed.some(
        (file) =>
          this.readFiles.has(pathKey(file)) ||
          /(^|[\\/])(package\.json|tsconfig[^\\/]*\.json|repo-components\.json)$/.test(file) ||
          /\.stories\.[jt]sx?$/.test(file) ||
          /[\\/]preview(\.[\w-]+)?\.[jt]sx?$/.test(file),
      );
    if (relevant) this.cached = null;
    return relevant;
  }

  /** Every host app this folder can draw components from. */
  apps(): { app: string | undefined; hostApp: HostApp | undefined; hostRoot: string }[] {
    const config = this.opts.config();
    const out: { app: string | undefined; hostApp: HostApp | undefined; hostRoot: string }[] = [
      {
        app: undefined,
        hostApp: config.hostApp,
        hostRoot: hostAppRootFrom(this.opts.folderRoot, config.hostApp),
      },
    ];
    for (const [app, hostApp] of Object.entries(config.hostApps ?? {})) {
      out.push({ app, hostApp, hostRoot: hostAppRootFrom(this.opts.folderRoot, hostApp) });
    }
    return out;
  }

  host(app: string | undefined): {
    hostRoot: string;
    hostApp: HostApp | undefined;
    aliases: { from: string; to: string }[];
  } {
    const found = this.apps().find((entry) => entry.app === app) ?? this.apps()[0];
    const hostApp = found?.hostApp;
    const hostRoot = found?.hostRoot ?? hostAppRootFrom(this.opts.folderRoot, undefined);
    return { hostRoot, hostApp, aliases: aliasPairs(hostApp, hostRoot) };
  }

  recipes(app: string | undefined): FrameworkRecipe[] {
    return recipesForHost(this.host(app).hostRoot);
  }

  /**
   * Every recipe any of the folder's host apps resolves, deduplicated. For the
   * artifacts a folder produces as a whole (`emit_theme`) the question isn't
   * which app a node came from — a library that renders on any screen needs its
   * theme written.
   */
  allRecipes(): FrameworkRecipe[] {
    const byId = new Map<string, FrameworkRecipe>();
    for (const { app } of this.apps()) {
      for (const recipe of this.recipes(app)) byId.set(recipe.id, recipe);
    }
    return [...byId.values()];
  }

  preview(app: string | undefined): PreviewEntry {
    const { hostRoot, hostApp } = this.host(app);
    return resolvePreviewEntry({
      folderRoot: this.opts.folderRoot,
      hostRoot,
      hostApp,
      app,
      recipes: this.recipes(app),
      globalStyles: this.globalStyles.get(app),
    });
  }

  /** Source directories whose edits can change the catalog or a mounted component. */
  watchDirs(): string[] {
    const dirs = new Set<string>();
    for (const { hostRoot, hostApp } of this.apps()) {
      for (const dir of ["src", "app", "pages", "components", "lib"]) {
        if (existsSync(join(hostRoot, dir))) dirs.add(join(hostRoot, dir));
      }
      for (const root of hostApp?.components?.include ?? []) {
        const abs = join(hostRoot, root);
        if (existsSync(abs)) dirs.add(statSync(abs).isDirectory() ? abs : dirname(abs));
      }
    }
    return [...dirs];
  }

  private async build(): Promise<RepoCatalog> {
    const warnings: string[] = [];
    const overrides = this.readOverrides(warnings);
    const drafts: RepoCatalogEntry[] = [];
    const apps: RepoAppSummary[] = [];
    const readFiles = new Set<string>();

    for (const { app, hostApp, hostRoot } of this.apps()) {
      if (!existsSync(hostRoot)) continue;
      const aliases = aliasPairs(hostApp, hostRoot);
      const discovery = await discoverRepoComponents({
        hostRoot,
        aliases,
        app,
        include: hostApp?.components?.include,
        exclude: hostApp?.components?.exclude,
        owned: this.opts.owned,
      });
      for (const file of discovery.files) readFiles.add(file);
      const recipes = recipesForHost(hostRoot);
      const stories = await collectStoryStates(hostRoot);
      const storyStates = new Map(stories.map((entry) => [entry.key, entry.states]));
      const localIndex = emptyIndex();
      const indexed = new Set<string>();
      for (const component of discovery.components) {
        if (component.source === "local" && component.file) {
          indexLocalDeclarations(component.file, localIndex, indexed);
        }
      }
      // Two local modules can both declare `NumberFieldProps`; each component
      // reads its own module's declarations first, the app's others after.
      const fileIndexes = new Map<string, DeclarationIndex>();
      const localIndexFor = (file: string | undefined): DeclarationIndex => {
        if (!file) return localIndex;
        const cached = fileIndexes.get(file);
        if (cached) return cached;
        const own = emptyIndex();
        indexLocalDeclarations(file, own, new Set());
        const merged: DeclarationIndex = {
          props: new Map([...localIndex.props, ...own.props]),
          literalAliases: new Map([...localIndex.literalAliases, ...own.literalAliases]),
          staticMembers: new Map([...localIndex.staticMembers, ...own.staticMembers]),
          variantTables: new Map([...localIndex.variantTables, ...own.variantTables]),
          objectKeys: new Map([...localIndex.objectKeys, ...own.objectKeys]),
        };
        fileIndexes.set(file, merged);
        return merged;
      };
      const modules = new Map<string, ModuleRead | null>();
      const known = new Set(discovery.components.map((c) => keyOf(c.identity)));
      for (const component of discovery.components) {
        const index =
          component.source === "package" && component.packageName
            ? this.packageIndex(component.packageName, hostRoot)
            : localIndexFor(component.file);
        const recipe = recipeForSpecifier(component.identity.importPath);
        const activeRecipe = recipe && recipes.includes(recipe) ? recipe : undefined;
        const draft = entryFor(component, index, storyStates, activeRecipe);
        if (component.source === "local") {
          const declared = declarationFacts(component, modules, readFiles);
          if (declared.hooks.length > 0) draft.dataSources = declared.hooks;
          if (declared.description && !component.identity.member) {
            draft.description = declared.description;
          }
        }
        drafts.push(draft);
        // Parts of a used compound family are placeable even when this app
        // happens not to render every one of them.
        if (!component.identity.member) {
          const parts = index.staticMembers.get(component.identity.exportName) ?? [];
          for (const part of parts) {
            const identity = { ...component.identity, member: part };
            if (known.has(keyOf(identity))) continue;
            known.add(keyOf(identity));
            const partComponent: DiscoveredComponent = {
              ...component,
              name: `${component.name}.${part}`,
              identity,
              usages: [],
            };
            drafts.push({
              ...entryFor(partComponent, index, storyStates, activeRecipe),
              viaFamily: true,
            });
          }
        }
      }
      for (const draft of drafts) {
        if (draft.identity.member) continue;
        const parts = drafts
          .filter(
            (other) =>
              other.identity.member &&
              other.identity.importPath === draft.identity.importPath &&
              other.identity.exportName === draft.identity.exportName &&
              other.identity.app === draft.identity.app,
          )
          .map((other) => other.identity.member as string);
        if (parts.length > 0) draft.parts = parts;
      }
      const preview = resolvePreviewEntry({
        folderRoot: this.opts.folderRoot,
        hostRoot,
        hostApp,
        app,
        recipes,
        globalStyles: discovery.globalStyles,
      });
      this.globalStyles.set(app, discovery.globalStyles);
      apps.push({
        ...(app ? { app } : {}),
        hostRoot,
        recipes: recipes.map((recipe) => recipe.id),
        preview: { kind: preview.kind, label: preview.label },
        wrappers: discovery.wrappers,
        globalStyles: discovery.globalStyles,
        entries: discovery.entries,
        skipped: discovery.skipped,
      });
    }

    const entries = applyOverrides(drafts, overrides, warnings);
    assignIds(entries, this.opts.reservedIds());
    linkParts(entries);
    entries.sort((a, b) => a.family.localeCompare(b.family) || a.name.localeCompare(b.name));
    this.readFiles = new Set([...readFiles].map(pathKey));
    return {
      entries,
      byId: idsWithAliases(entries),
      byKey: keysWithSpellings(entries),
      apps,
      warnings,
    };
  }

  /**
   * A name the catalog doesn't list, resolved against the packages the app
   * already renders components from — `IconActivity` from the icon pack whose
   * other icons the app uses, picked from data where no JSX tag names it. The
   * catalog stays what the app renders; this only answers for a name asked for.
   */
  async resolveName(name: string): Promise<RepoCatalogEntry | null> {
    const catalog = await this.catalog();
    const [root, ...members] = name.split(".");
    if (!root || !/^[A-Z]/.test(root)) return null;
    const packages = new Map<string, { app: string | undefined; hostRoot: string }>();
    for (const entry of catalog.entries) {
      if (entry.source !== "package" || !entry.packageName || packages.has(entry.packageName)) {
        continue;
      }
      const app = catalog.apps.find((summary) => summary.app === entry.identity.app);
      if (app) packages.set(entry.packageName, { app: entry.identity.app, hostRoot: app.hostRoot });
    }
    const matches = [...packages].filter(([pkg, { hostRoot }]) =>
      this.packageExports(pkg, hostRoot).has(root),
    );
    // Two packages exporting the name is a guess we won't make.
    if (matches.length !== 1) return null;
    const [packageName, { app, hostRoot }] = matches[0] as [
      string,
      { app: string | undefined; hostRoot: string },
    ];
    const identity: RepoComponentRef = {
      importPath: packageName,
      exportName: root,
      ...(members.length > 0 ? { member: members.join(".") } : {}),
      ...(app ? { app } : {}),
    };
    const entry = entryFor(
      { name, identity, source: "package", packageName, usages: [] },
      this.packageIndex(packageName, hostRoot),
      new Map(),
      recipeForSpecifier(packageName),
    );
    entry.id = name;
    return entry;
  }

  private packageExports(packageName: string, hostRoot: string): Set<string> {
    let stamp = "";
    try {
      const pkgJson = resolveHostPackage(`${packageName}/package.json`, hostRoot);
      if (!pkgJson) return new Set();
      stamp = `${pkgJson}:${statSync(pkgJson).mtimeMs}`;
    } catch {
      return new Set();
    }
    const cached = this.exportNames.get(stamp);
    if (cached) return cached;
    const names = packageExportNames(packageName, hostRoot);
    this.exportNames.set(stamp, names);
    return names;
  }

  private packageIndex(packageName: string, hostRoot: string): DeclarationIndex {
    let stamp = "";
    try {
      const pkgJson = resolveHostPackage(`${packageName}/package.json`, hostRoot);
      if (!pkgJson) return emptyIndex();
      stamp = `${pkgJson}:${statSync(pkgJson).mtimeMs}`;
    } catch {
      return emptyIndex();
    }
    const cached = this.packageIndexes.get(stamp);
    if (cached) return cached.index;
    const index = indexPackageDeclarations(packageName, hostRoot);
    this.packageIndexes.set(stamp, { stamp, index });
    return index;
  }

  private readOverrides(warnings: string[]): Map<string, RepoComponentOverride> {
    const path = join(this.opts.folderRoot, OVERRIDES_FILE);
    if (!existsSync(path)) return new Map();
    try {
      const parsed = RepoComponentsManifestSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
      if (!parsed.success) {
        warnings.push(
          `${OVERRIDES_FILE} is invalid: ${parsed.error.issues[0]?.message ?? "schema mismatch"}`,
        );
        return new Map();
      }
      return new Map(Object.entries(parsed.data.components));
    } catch (error) {
      warnings.push(
        `${OVERRIDES_FILE} could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
      return new Map();
    }
  }
}

/** `importPath#Export[.Member]` — the override-file key (app-independent). */
function keyOf(identity: RepoComponentRef): string {
  return `${identity.importPath}#${identity.exportName}${identity.member ? `.${identity.member}` : ""}`;
}

interface ModuleRead {
  scan: ModuleScan;
  source: string;
}

/**
 * What a local component's own module says about it: the hooks it calls and
 * the doc comment above it. That module is not always the one the app imports
 * — a barrel re-exports it — so the re-export carrying the name is followed.
 */
function declarationFacts(
  component: DiscoveredComponent,
  modules: Map<string, ModuleRead | null>,
  readFiles: Set<string>,
): { hooks: HookCall[]; description?: string | undefined } {
  const read = (file: string): ModuleRead | null => {
    if (modules.has(file)) return modules.get(file) ?? null;
    let module: ModuleRead | null = null;
    try {
      const source = readFileSync(file, "utf8");
      module = { scan: scanModule(source), source };
      readFiles.add(file);
    } catch {
      module = null;
    }
    modules.set(file, module);
    return module;
  };
  const wanted = component.identity.exportName;
  let file = component.file;
  for (let hop = 0; file && hop < 6; hop++) {
    const module = read(file);
    if (!module) break;
    const { scan, source } = module;
    const local =
      wanted === "default" ? (scan.defaultExportName ?? component.name) : component.name;
    const hooks = scan.hooks[local] ?? scan.hooks[wanted];
    if (hooks || declaresName(source, local) || declaresName(source, wanted)) {
      return {
        hooks: hooks ?? [],
        description: docCommentOf(source, local) ?? docCommentOf(source, wanted),
      };
    }
    // Declared elsewhere: follow the re-export that carries this name.
    const next = scan.reExports.find(
      (re) => re.names === null || re.names.some((entry) => entry.exported === wanted),
    );
    const resolved = next ? resolveDeclaration(dirname(file), next.specifier) : null;
    if (!resolved) break;
    file = resolved;
  }
  return { hooks: [] };
}

/** React's, not the component's — seen at call sites, never settable in a design. */
const REACT_OWN = new Set(["key", "ref"]);

function entryFor(
  component: DiscoveredComponent,
  index: DeclarationIndex,
  stories: Map<string, PreviewState[]>,
  recipe: FrameworkRecipe | undefined,
): RepoCatalogEntry {
  const family = component.name.split(".")[0] ?? component.name;
  const declared = propsFor(declarationName(component), index) ?? [];
  const byName = new Map(declared.map((prop) => [prop.name, prop]));
  if (!component.identity.member) {
    for (const prop of variantPropsFor(declarationName(component), index)) {
      // A variant table knows the option set a `string`-typed prop can't.
      if (byName.get(prop.name)?.control !== "enum") byName.set(prop.name, prop);
    }
  }
  // Every literal call site before any expression one: a prop the app passes
  // as `cap="ink"` in one place and `cap={c}` in another takes a literal.
  for (const usage of component.usages) {
    for (const [name, value] of Object.entries(usage.props)) {
      if (byName.has(name) || REACT_OWN.has(name)) continue;
      byName.set(name, observedProp(name, value));
    }
  }
  for (const usage of component.usages) {
    for (const name of usage.expressions) {
      if (byName.has(name) || REACT_OWN.has(name)) continue;
      byName.set(name, expressionProp(name));
    }
  }
  const props = [...byName.values()];
  const states: PreviewState[] = [
    ...(component.identity.member
      ? []
      : (stories.get(
          `${component.source === "local" ? "local" : component.identity.importPath}#${component.identity.exportName === "default" ? family : component.identity.exportName}`,
        ) ?? [])),
    ...component.usages
      .filter((usage) => Object.keys(usage.props).length > 0 || usage.text)
      .map(
        (usage): PreviewState => ({
          name: `As used at ${usage.at}`,
          props: {
            ...Object.fromEntries(
              Object.entries(usage.props).filter(([name]) => !REACT_OWN.has(name)),
            ),
            ...(usage.text ? { children: usage.text } : {}),
          },
          source: "usage",
          at: usage.at,
          ...(usage.expressions.length > 0 ? { dropped: usage.expressions } : {}),
        }),
      ),
  ];
  const styleProps = recipe
    ? recipe.styleProps
    : ["className", "style", "sx"].filter((name) => byName.has(name));
  const kind = kindOf(component, family);
  return {
    id: component.name,
    name: component.name,
    identity: component.identity,
    key: repoKey(component.identity),
    source: component.source,
    ...(component.alsoImportedAs?.length ? { alsoImportedAs: component.alsoImportedAs } : {}),
    ...(component.packageName ? { packageName: component.packageName } : {}),
    family,
    group: recipe?.groups?.[family] ?? (kind === "icon" ? "visuals" : groupFor(family)),
    ...(kind ? { kind } : {}),
    props,
    acceptsChildren: byName.has("children") || component.usages.some((usage) => usage.hasChildren),
    states,
    provenance: component.usages.map((usage) => usage.at),
    ...(recipe ? { recipe: recipe.id } : {}),
    styleProps,
  };
}

/** Packages that export nothing but icons, one component each. */
const ICON_PACKAGE =
  /^(lucide-react|react-feather|react-icons|@tabler\/icons-react|@radix-ui\/react-icons|@heroicons\/react|@phosphor-icons\/react|@mui\/icons-material|@ant-design\/icons|@remixicon\/react|@carbon\/icons-react|@primer\/octicons-react|@fortawesome\/[\w-]+)$/;

function kindOf(component: DiscoveredComponent, family: string): RepoCatalogEntry["kind"] {
  if (component.identity.member) return undefined;
  if (/Provider$/.test(family)) return "provider";
  if (component.source === "package") {
    return ICON_PACKAGE.test(component.packageName ?? "") ? "icon" : undefined;
  }
  // The app's own: `IconGithub`, `ArrowIcon`. A lone `Icon` takes a name and is a part.
  return /^Icon[A-Z0-9]|[a-z0-9]Icon$/.test(family) ? "icon" : undefined;
}

/** The declaration name to look up: `Tabs.List` → `TabsList`, default exports by their local name. */
function declarationName(component: DiscoveredComponent): string {
  const root =
    component.identity.exportName === "default"
      ? component.name.split(".")[0]
      : component.identity.exportName;
  return [root, component.identity.member].filter(Boolean).join(".");
}

/** Handler, ref and render-prop names: what an expression there can't be but code. */
const CODE_PROP = /^(?:on[A-Z]|render[A-Z]|ref$)|Ref$/;

/**
 * A prop the app only ever passes as an expression, with no declaration to
 * say what it takes. `tone={row.status}` is a string in a variable, which a
 * design sets as a literal; only a handler, ref or render prop is code.
 */
function expressionProp(name: string): RepoPropDescriptor {
  if (CODE_PROP.test(name)) {
    return {
      name,
      type: "unknown",
      optional: true,
      control: "string",
      serializable: false,
      constraint:
        "The app passes code here (a handler, ref or render function); leave it to the app.",
    };
  }
  return {
    name,
    type: "unknown (observed as an expression)",
    optional: true,
    control: "string",
    serializable: true,
  };
}

function observedProp(name: string, value: unknown): RepoPropDescriptor {
  const control =
    typeof value === "boolean" ? "boolean" : typeof value === "number" ? "number" : "string";
  return {
    name,
    type: `${typeof value} (observed)`,
    optional: true,
    control,
    serializable: true,
  };
}

function applyOverrides(
  entries: RepoCatalogEntry[],
  overrides: Map<string, RepoComponentOverride>,
  warnings: string[],
): RepoCatalogEntry[] {
  // An override keyed by a spelling the catalog no longer leads with is still that component's.
  const overrideFor = (entry: RepoCatalogEntry): RepoComponentOverride | undefined =>
    spellingsOf(entry)
      .map((identity) => overrides.get(keyOf(identity)))
      .find((override) => override !== undefined);
  const byKey = new Set(entries.flatMap((entry) => spellingsOf(entry).map(keyOf)));
  for (const key of overrides.keys()) {
    if (!byKey.has(key))
      warnings.push(`${OVERRIDES_FILE}: "${key}" matches no discovered component`);
  }
  const out: RepoCatalogEntry[] = [];
  for (const entry of entries) {
    const override = overrideFor(entry);
    if (!override) {
      out.push(entry);
      continue;
    }
    if (override.exclude) continue;
    const props = new Map(entry.props.map((prop) => [prop.name, prop]));
    for (const prop of override.props ?? []) {
      props.set(prop.name, { ...props.get(prop.name), ...prop, serializable: true });
    }
    const known = new Set(props.keys());
    const states = Object.entries(override.states ?? {}).map(([name, stateProps]): PreviewState => {
      for (const propName of Object.keys(stateProps)) {
        if (!known.has(propName) && propName !== "children") {
          warnings.push(
            `${OVERRIDES_FILE}: state "${name}" of ${keyOf(entry.identity)} sets unknown prop "${propName}"`,
          );
        }
      }
      return { name, props: stateProps, source: "manifest" };
    });
    out.push({
      ...entry,
      props: [...props.values()],
      states: [...states, ...entry.states],
      ...(override.description ? { description: override.description } : {}),
      ...(override.proxy ? { proxy: override.proxy } : {}),
    });
  }
  return out;
}

/**
 * Give every entry an id an agent can write. A family whose root name is taken
 * — by the provider (`Button`), a helper (`Text`), an extension, or another
 * source's component of the same name — is qualified with its source's
 * namespace (`Mantine.Button`, `App.Button`). The qualification is reported,
 * so the shadowing rule is visible rather than an ordering accident.
 */
function assignIds(entries: RepoCatalogEntry[], reserved: Set<string>): void {
  const sourcesByFamily = new Map<string, Set<string>>();
  for (const entry of entries) {
    const sources = sourcesByFamily.get(entry.family) ?? new Set<string>();
    sources.add(
      `${entry.identity.app ?? ""}:${entry.identity.importPath}#${entry.identity.exportName}`,
    );
    sourcesByFamily.set(entry.family, sources);
  }
  for (const entry of entries) {
    const takenByProvider = reserved.has(entry.family);
    const shared = (sourcesByFamily.get(entry.family)?.size ?? 0) > 1;
    if (!takenByProvider && !shared) continue;
    entry.id = `${namespaceOf(entry)}.${entry.name}`;
    entry.qualifiedBecause = takenByProvider
      ? `"${entry.family}" is also this folder's provider or helper component`
      : `"${entry.family}" is exported by more than one source`;
  }
  // Two sources in the same namespace (two local `NumberField`s) still share an
  // id — and an id is what selection, URLs and compose tags key on. Name them by
  // the shortest tail of their module path that tells them apart.
  const byId = new Map<string, RepoCatalogEntry[]>();
  for (const entry of entries) byId.set(entry.id, [...(byId.get(entry.id) ?? []), entry]);
  for (const group of byId.values()) {
    const sources = new Set(group.map((entry) => entry.identity.importPath));
    if (sources.size < 2) continue;
    const segments = new Map(
      group.map((entry) => [
        entry,
        entry.identity.importPath
          .split("/")
          .filter((part) => part && part !== "." && part !== ".." && part !== "index"),
      ]),
    );
    const longest = Math.max(...[...segments.values()].map((parts) => parts.length));
    for (let depth = 1; depth <= longest; depth++) {
      const tail = (entry: RepoCatalogEntry) =>
        pascal((segments.get(entry) ?? []).slice(-depth).join("-"));
      if (new Set(group.map(tail)).size < sources.size && depth < longest) continue;
      for (const entry of group) {
        entry.id = `${tail(entry)}.${entry.name}`;
        entry.qualifiedBecause = `"${entry.family}" is exported by more than one module (${entry.identity.importPath})`;
      }
      break;
    }
  }
}

/**
 * Mark flat-named parts. Within one module, an export whose name continues
 * another's at a capital (`ManifestHeadCell` after `Manifest`) is a part of
 * it; the shortest such name is the root, so a part of a part still points at
 * the component a designer starts from.
 */
function linkParts(entries: RepoCatalogEntry[]): void {
  const byModule = new Map<string, RepoCatalogEntry[]>();
  for (const entry of entries) {
    // A package's flat names are its own vocabulary (`Text`, `TextInput`); only
    // the app's files follow the one-module-per-compound convention.
    if (entry.source !== "local" || entry.identity.member || entry.kind) continue;
    const module = `${entry.identity.app ?? ""}:${entry.identity.importPath}`;
    byModule.set(module, [...(byModule.get(module) ?? []), entry]);
  }
  for (const siblings of byModule.values()) {
    for (const entry of siblings) {
      const root = siblings
        .filter(
          (other) =>
            other !== entry &&
            entry.name.startsWith(other.name) &&
            /[A-Z]/.test(entry.name[other.name.length] ?? ""),
        )
        .sort((a, b) => a.name.length - b.name.length)[0];
      if (root) entry.partOf = root.id;
    }
  }
}

/** Every spelling an entry answers to: its own, then the others. */
function spellingsOf(entry: RepoCatalogEntry): RepoComponentRef[] {
  return [
    entry.identity,
    ...(entry.alsoImportedAs ?? []).map((importPath) => ({ ...entry.identity, importPath })),
  ];
}

/**
 * Entries by runtime key, under every spelling of their module. A design saved
 * before two spellings were known to be one component holds whichever its
 * author composed with, and must go on finding the component.
 */
function keysWithSpellings(entries: RepoCatalogEntry[]): Map<string, RepoCatalogEntry> {
  const byKey = new Map<string, RepoCatalogEntry>();
  for (const entry of entries) {
    for (const identity of spellingsOf(entry).reverse()) byKey.set(repoKey(identity), entry);
  }
  // An entry's own key is never given up to another's alternate spelling.
  for (const entry of entries) byKey.set(entry.key, entry);
  return byKey;
}

/** Whether `identity` names this entry, by any spelling of its module. */
export function entryAnswersTo(entry: RepoCatalogEntry, identity: RepoComponentRef): boolean {
  return spellingsOf(entry).some((own) => repoKey(own) === repoKey(identity));
}

function idsWithAliases(entries: RepoCatalogEntry[]): Map<string, RepoCatalogEntry> {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  for (const entry of entries) {
    if (entry.id !== entry.name) continue;
    const alias = `${namespaceOf(entry)}.${entry.name}`;
    if (!byId.has(alias)) byId.set(alias, entry);
  }
  return byId;
}

/** `@mantine/core` → `Mantine`, `react-bootstrap` → `ReactBootstrap`, local → `App`. */
function namespaceOf(entry: Pick<RepoCatalogEntry, "source" | "packageName" | "identity">): string {
  const app = entry.identity.app ? pascal(entry.identity.app) : "";
  if (entry.source === "local" || !entry.packageName) return app ? `${app}App` : "App";
  const name = entry.packageName.startsWith("@")
    ? (entry.packageName.slice(1).split("/")[0] ?? entry.packageName)
    : entry.packageName;
  return pascal(name);
}

function pascal(value: string): string {
  return value
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`)
    .join("");
}

const GROUP_RULES: [RegExp, ComponentGroup][] = [
  [/^(Icon|Avatar|Image|Logo|Illustration|Svg)/, "visuals"],
  [/(Button|Action|Toggle|Fab)$/, "actions"],
  [
    /(Input|Select|Checkbox|Radio|Switch|Slider|Field|Form|Textarea|Picker|Autocomplete|Combobox|Rating|Chip)/,
    "forms",
  ],
  [/(Alert|Toast|Notification|Progress|Loader|Spinner|Skeleton|Snackbar|Banner)/, "feedback"],
  [/(Nav|Menu|Tabs|Breadcrumb|Pagination|Stepper|Link|Sidebar|Tab$)/, "navigation"],
  [/(Modal|Dialog|Drawer|Popover|Tooltip|HoverCard|Sheet|Overlay)/, "overlays"],
  [
    /(Grid|Stack|Group|Container|Flex|Box|Center|Shell|Layout|Paper|Card|Space|Divider|Section|Row|Col)/,
    "layout",
  ],
  [/^(Text|Title|Heading|Typography|Code|Blockquote|Mark|Highlight|Kbd|Label)$/, "typography"],
];

function groupFor(family: string): ComponentGroup {
  for (const [pattern, group] of GROUP_RULES) if (pattern.test(family)) return group;
  return "display";
}
