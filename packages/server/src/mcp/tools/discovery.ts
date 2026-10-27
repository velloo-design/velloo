import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import { detectTailwindMajor } from "@velloo/codegen/detect-tailwind";
import {
  COMPONENT_GROUPS,
  type ComponentDescriptor,
  type FrameworkAdapter,
  type Manifest,
  styleChannelOf,
  UNGROUPED_LABEL,
} from "@velloo/provider";
import { collectSerializedRefs, serializeTree } from "@velloo/renderer/serialize-tree";
import {
  DEFAULT_TYPESET_NAME,
  isComponentNode,
  isParamRef,
  isSnippetInstance,
  isTextNode,
  liveFlowEdges,
  type Node,
  nodeId,
  repoKey,
  type Screen,
  type Snippet,
  type ThemeSource,
  typesetScale,
} from "@velloo/schema";
import { z } from "zod";
import {
  activeBoards,
  type DesignFolder,
  orderedBoards,
  resolveNamedTheme,
} from "../../design-folder.ts";
import { designSystemDoc } from "../../design-system.ts";
import { flowSpec } from "../../flow.ts";
import {
  libraryStatus,
  uncheckedForManifest,
  unmountedScreenStatus,
  withObservation,
} from "../../live/adapter-fidelity.ts";
import { hostAppRootFrom } from "../../live/bundle-core.ts";
import type { CanvasComponentDiagnostic } from "../../live/canvas-bundle.ts";
import {
  boardNotFound,
  invalidPath,
  screenNotFound,
  snippetNotFound,
} from "../../mutations/errors.ts";
import type { DaemonContext } from "../../mutations/index.ts";
import { libraryIdForScreen, providerForScreen } from "../../mutations/lookup.ts";
import { unusedSnippetIds } from "../../mutations/snippet-refs.ts";
import { pathAt, resolveLocator } from "../../path.ts";
import {
  buildingBlocks,
  iconSources,
  type RepoCatalog,
  type RepoCatalogEntry,
} from "../../repo/catalog.ts";
import { componentsTheAppGives } from "../../repo/library-files.ts";
import { noteScreenRead } from "../../screen-reads.ts";
import { readSketchbooks } from "../../sketchbook/files.ts";
import { screenInspirations } from "../../sketchbook/links.ts";
import { sketchbooksUnderWay } from "../../sketchbook/under-way.ts";
import { javaScriptTheme } from "../../theme/theme-source.ts";
import { shadowedByVelloo, shadowedDiagnostics } from "../diagnostics.ts";
import { printJsx } from "../jsx-print.ts";
import { compileRestrictedJsx, snippetJsxTags } from "../restricted-jsx.ts";
import { lookWithFiles, otherLooks } from "./looks.ts";
import { ListComponentsOutput } from "./outputs.ts";
import { errorResult, jsonResult, structuredResult } from "./result.ts";
import { PathSchema } from "./schemas.ts";
import { screenMount } from "./screen-mount.ts";

/**
 * Snippets mark a param required by the *absence* of `default`/`optional`. Agents reliably
 * miss inferred-from-absence contracts, so surface it as an explicit `required` flag — this
 * is the pre-call visibility that prevents the SnippetParamMismatch first-try failure.
 */
function withRequiredFlag<T extends { default?: unknown; optional?: boolean | undefined }>(
  param: T,
): T & { required: boolean } {
  return { ...param, required: param.default === undefined && !param.optional };
}

interface ComponentSummary {
  id: string;
  category: ComponentDescriptor["category"];
  source: ComponentDescriptor["source"];
  props: string[];
  designModeNotes?: string;
}

function shortClass(cls: string, max = 40): string {
  const trimmed = cls.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

/**
 * `full` mode returns whole descriptors, but a few props enumerate huge
 * value sets — `Icon.name` is ~4k lucide names (~68 KB), ~700× the rest of
 * the descriptor. Send a sample plus a remaining-count so the agent learns
 * the prop is free-form without paying for the whole list (the descriptor's
 * `example` shows a real value to copy).
 */
const MAX_ENUM_VALUES = 40;

function trimLargeEnums<T extends { props: { enumValues?: (string | number)[] | undefined }[] }>(
  entry: T,
): T {
  if (!entry.props.some((p) => p.enumValues && p.enumValues.length > MAX_ENUM_VALUES)) {
    return entry;
  }
  const props = entry.props.map((p) =>
    p.enumValues && p.enumValues.length > MAX_ENUM_VALUES
      ? {
          ...p,
          enumValues: p.enumValues.slice(0, MAX_ENUM_VALUES),
          enumValuesTruncated: p.enumValues.length - MAX_ENUM_VALUES,
        }
      : p,
  );
  return { ...entry, props };
}

interface OutlineNode {
  ref?: string;
  snippet?: string;
  param?: string;
  /** Text beside elements: a node with no element of its own. */
  text?: string;
  $id?: string;
  classSnippet?: string;
  children?: OutlineNode[];
}

function nodeToOutline(node: Node): OutlineNode {
  if (isParamRef(node)) return { param: node.$param };
  if (isSnippetInstance(node)) {
    const out: OutlineNode = { snippet: node.$snippet };
    const id = nodeId(node);
    if (id) out.$id = id;
    return out;
  }
  if (isTextNode(node)) return { text: node.$text };
  if (!isComponentNode(node)) return {};
  const out: OutlineNode = { ref: node.$ref };
  const id = nodeId(node);
  if (id) out.$id = id;
  const cls = typeof node.props?.className === "string" ? (node.props.className as string) : "";
  if (cls) out.classSnippet = shortClass(cls);
  if (node.children && node.children.length > 0) {
    out.children = node.children.map(nodeToOutline);
  }
  return out;
}

function toOutline(screen: Screen): { id: string; name: string; tree: OutlineNode } {
  return { id: screen.id, name: screen.name, tree: nodeToOutline(screen.tree) };
}

/** Read the design folder's on-disk manifest, falling back to the active provider's. */
async function loadManifestForCtx(ctx: DaemonContext): Promise<Manifest> {
  const onDisk = join(ctx.folder.root, ".design", "manifest.json");
  try {
    const raw = await readFile(onDisk, "utf8");
    return JSON.parse(raw) as Manifest;
  } catch {
    return ctx.defaultProvider.loadManifest();
  }
}

function toSummary(c: ComponentDescriptor): ComponentSummary {
  const out: ComponentSummary = {
    id: c.id,
    category: c.category,
    source: c.source,
    props: c.props.map((p) => p.name),
  };
  if (c.designModeNotes) out.designModeNotes = c.designModeNotes;
  return out;
}

/**
 * Build-time diagnostics refined by what the mounted frame found at runtime
 * (a throw, a missing provider, an unstyled render), and by which failed
 * components have a proxy standing in on this screen.
 */
function withRuntime(
  built: CanvasComponentDiagnostic[],
  runtime: CanvasComponentDiagnostic[] | undefined,
  proxied: Set<string>,
): CanvasComponentDiagnostic[] {
  const byId = new Map(built.map((entry) => [entry.id, { ...entry }]));
  for (const entry of runtime ?? []) {
    const current = byId.get(entry.id);
    byId.set(entry.id, { ...(current ?? {}), ...entry });
  }
  for (const entry of byId.values()) {
    if (entry.status === "unavailable" && proxied.has(entry.id)) entry.status = "proxy";
  }
  return [...byId.values()];
}

/** Repository keys whose nodes on this screen name a proxy snippet. */
function proxiedKeys(screen: Screen, snippets: Map<string, Snippet>): Set<string> {
  const out = new Set<string>();
  const visit = (node: Node, seen: Set<string>): void => {
    if (isSnippetInstance(node)) {
      const snippet = snippets.get(node.$snippet);
      if (snippet && !seen.has(snippet.id)) visit(snippet.tree, new Set([...seen, snippet.id]));
      return;
    }
    if (!isComponentNode(node)) return;
    if (node.$repo?.proxy) out.add(repoKey(node.$repo));
    for (const child of node.children ?? []) visit(child, seen);
  };
  visit(screen.tree, new Set());
  return out;
}

/** A catalog entry as `list_components` shows it. */
function repoListEntry(entry: RepoCatalogEntry) {
  const own = entry.props.filter((prop) => !prop.inherited);
  const familyId = entry.identity.member
    ? entry.id.slice(0, entry.id.length - entry.identity.member.length - 1)
    : (entry.partOf ?? entry.id);
  const notes = [
    // What its author wrote above it: the one line that says when to use it.
    entry.description,
    // A part's call sites are its root's; repeating them per part buries the root's note.
    entry.partOf
      ? undefined
      : entry.provenance.length > 0
        ? `Used at ${entry.provenance[0]}${entry.provenance.length > 1 ? ` (+${entry.provenance.length - 1})` : ""}.`
        : entry.viaFamily
          ? `Part of ${familyId}.`
          : undefined,
    entry.qualifiedBecause ? `Qualified: ${entry.qualifiedBecause}.` : undefined,
  ].filter(Boolean);
  return {
    id: entry.id,
    kind: "repo" as const,
    category: "ui" as const,
    source: entry.packageName ?? "app",
    group: `repo:${entry.packageName ?? "app"}`,
    family: familyId,
    ...(entry.kind ? { role: entry.kind } : {}),
    ...(notes.length > 0 ? { designModeNotes: notes.join(" ") } : {}),
    importPath: entry.identity.importPath,
    exportName: entry.identity.exportName,
    ...(entry.identity.member ? { member: entry.identity.member } : {}),
    ...(entry.identity.app ? { app: entry.identity.app } : {}),
    ...(entry.recipe ? { recipe: entry.recipe } : {}),
    props: own,
    ...(own.length < entry.props.length ? { inheritedProps: entry.props.length - own.length } : {}),
    acceptsChildren: entry.acceptsChildren,
    styleProps: entry.styleProps,
    // What it reads for itself: preview it with that data present, or accept a
    // fallback. Props alone won't fill a component that reads a store.
    ...(entry.dataSources ? { dataSources: entry.dataSources.map((hook) => hook.name) } : {}),
    states: entry.states.slice(0, 4),
    ...(entry.parts ? { parts: entry.parts } : {}),
    provenance: entry.provenance,
    availableInDesign: true,
    installedInApp: true,
  };
}

type RepoListEntry = ReturnType<typeof repoListEntry>;

function repoSummary(entry: RepoListEntry): Record<string, unknown> {
  return {
    id: entry.id,
    kind: "repo",
    importPath: entry.importPath,
    props: entry.props.map((prop) => prop.name),
    ...(entry.states.length > 0 ? { states: entry.states.map((state) => state.name) } : {}),
    ...(entry.designModeNotes ? { designModeNotes: entry.designModeNotes } : {}),
    availableInDesign: true,
    installedInApp: true,
  };
}

function repoShelfLabel(group: string): string {
  const source = group.slice("repo:".length);
  return source === "app" ? "Repo · this app's components" : `Repo · ${source}`;
}

/** The setup state an agent needs before trusting the Repo shelves. */
function repoIndexNote(catalog: RepoCatalog, recipeNotes: string[]): Record<string, unknown> {
  // Pages and a router are on the shelves because the app renders them, but
  // they are not parts: say so rather than send the agent to set up a preview
  // entry for components it will never place.
  const icons = iconSources(catalog);
  const iconNote =
    icons.length > 0
      ? {
          icons,
          iconsNote:
            'Icons are counted, not listed: place any icon its pack exports by name, used here or not. `kind: "repo"` with `mode: "summary"` lists the ones in use.',
        }
      : {};
  if (buildingBlocks(catalog).length === 0) {
    return {
      note: "The Repo shelves hold only this app's pages and its router — nothing to build a screen from. Compose with the library and plain HTML; no preview entry is needed.",
      ...iconNote,
    };
  }
  return {
    note: "Repo shelves are the app's own components: compose them by id, before rebuilding the same thing from library parts. A name that clashes with a Velloo primitive is qualified (`<Mantine.Button>`); fill a `slot` prop with an element (`leftSection={<IconBolt />}`). They render for real inside the preview entry (check it once with preview_status) and emit their exact imports.",
    ...(recipeNotes.length > 0 ? { recipeNotes } : {}),
    ...iconNote,
    apps: catalog.apps.map((app) => ({
      ...(app.app ? { app: app.app } : {}),
      preview: app.preview.label,
      ...(app.recipes.length > 0 ? { recipes: app.recipes } : {}),
    })),
    ...(catalog.warnings.length > 0 ? { warnings: catalog.warnings } : {}),
  };
}

/**
 * What the folder's framework says about itself beyond the brief's paragraph
 * (`FrameworkAdapter.mcpNotes`), and the Tailwind v3 caveat for a host app the
 * canvas's v4 compiler is ahead of.
 */
function frameworkNotes(ctx: DaemonContext): string[] {
  const provider = ctx.defaultProvider as FrameworkAdapter;
  const channel = styleChannelOf(provider, ctx.folder.config.styling?.framework);
  const v3 =
    channel.needsTailwindJit &&
    detectTailwindMajor(hostAppRootFrom(ctx.folder.root, ctx.folder.config.hostApp)) === 3;
  return [
    ...(provider.mcpNotes?.(channel.kind) ?? []),
    ...(v3
      ? [
          "The host app is on Tailwind v3 (the canvas compiles v4). Prefer classes spelled the same in both; avoid v4-only utilities (`inset-shadow-*`, `text-shadow-*`, `bg-linear-*` angles, container queries, `starting:`) — mutations flag them. When writing app code, apply `emit_code`'s `tailwindV3Compat` renames; `emit_theme` emits a v3 preset.",
        ]
      : []),
  ];
}

/**
 * Where the app keeps its theme, when that is JavaScript `import_theme` can't
 * read: the file `velloo init` read it from, or the library whose defaults it
 * is on — what to compare this theme with when porting a page.
 */
function appThemeNote(source: ThemeSource | undefined): Record<string, unknown> {
  const js = javaScriptTheme(source);
  if (!js) return {};
  const note = js.file
    ? `The app's theme is JavaScript, read by \`velloo init\` from \`${js.file}\`: compare with it and \`set_theme\` what differs.`
    : js.defaults
      ? `The app sets no theme of its own, so this is ${js.defaults}'s: \`set_theme\` what the app changes.`
      : "The app is themed in JavaScript: compare with its theme object and `set_theme` what differs.";
  return { appTheme: note };
}

/** The two shelves that aren't the library's: what this folder added itself. */
const EXTENSION_SHELF = { id: "extensions", label: "Extensions (this app's own)" } as const;
const SNIPPET_SHELF = { id: "snippets", label: "Snippets (your compositions)" } as const;

interface FamilyIndexEntry {
  id: string;
  /** Sub-components of this family, omitted when it is a lone component. */
  pieces?: string[];
  designModeNotes?: string;
}

interface ComponentIndex {
  groups: { group: string; label: string; families: FamilyIndexEntry[] }[];
  totals: { components: number; families: number };
  /** Only the exceptions — everything unlisted renders and is installed. */
  unavailableInDesign?: string[];
  notInstalledInApp?: string[];
}

interface IndexInput {
  id: string;
  group?: string | undefined;
  family?: string | undefined;
  designModeNotes?: string | undefined;
  availableInDesign: boolean;
  installedInApp: boolean;
}

/**
 * The browsing view: families on shelves, sub-pieces folded into their root.
 *
 * A per-entry list of 292 components spends ~27 of its 43 KB restating
 * `source`/`category`/`availableInDesign`/`installedInApp` that are identical
 * for all but a handful, and spends the rest on sub-piece names presented as
 * peers of their own root. This states the constants once, reports only the
 * exceptions, and lets the family shape carry the composition — so the default
 * first call costs roughly a fifth as much while saying more. Prop names come
 * from `mode: "summary"`/`"full"`, which are unchanged.
 */
export function componentIndex(
  entries: readonly IndexInput[],
  groupOrder: readonly { id: string; label: string }[],
  labelFor: (group: string | undefined) => string,
): ComponentIndex {
  const byGroup = new Map<string, Map<string, FamilyIndexEntry>>();
  for (const entry of entries) {
    // Ungrouped and family-less entries (a provider that sets neither, an
    // extension) still have to appear, so both fall back rather than drop.
    const group = entry.group ?? "";
    const familyId = entry.family ?? entry.id;
    const families = byGroup.get(group) ?? new Map<string, FamilyIndexEntry>();
    const family = families.get(familyId) ?? { id: familyId };
    if (entry.id !== familyId) family.pieces = [...(family.pieces ?? []), entry.id];
    // A note on the root describes the family; one on a piece (FieldError's
    // `errors` shape) would be lost here, so it is appended to the root's.
    if (entry.designModeNotes) {
      family.designModeNotes =
        entry.id === familyId
          ? [entry.designModeNotes, family.designModeNotes].filter(Boolean).join(" ")
          : [family.designModeNotes, `${entry.id}: ${entry.designModeNotes}`]
              .filter(Boolean)
              .join(" ");
    }
    families.set(familyId, family);
    byGroup.set(group, families);
  }
  const order = [...groupOrder.map((g) => g.id), ""];
  const groups = [...byGroup.entries()]
    .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
    .map(([group, families]) => ({
      group: group === "" ? "other" : group,
      label: labelFor(group === "" ? undefined : group),
      families: [...families.values()]
        .map((family) => (family.pieces ? { ...family, pieces: family.pieces.sort() } : family))
        .sort((a, b) => a.id.localeCompare(b.id)),
    }));
  const index: ComponentIndex = {
    groups,
    totals: {
      components: entries.length,
      families: groups.reduce((sum, g) => sum + g.families.length, 0),
    },
  };
  const unavailable = entries.filter((e) => !e.availableInDesign).map((e) => e.id);
  const uninstalled = entries.filter((e) => !e.installedInApp).map((e) => e.id);
  if (unavailable.length > 0) index.unavailableInDesign = unavailable;
  if (uninstalled.length > 0) index.notInstalledInApp = uninstalled;
  return index;
}

/**
 * `list_boards`' payload, extracted so the selection rule is testable without
 * standing up an MCP session. Honors config.boardOrder so the agent sees the
 * same order as the canvas + /api/design (reorder_boards' effect would
 * otherwise be invisible here), and hides archived boards unless asked.
 */
export function listBoardsPayload(
  folder: DesignFolder,
  opts: { includeFrames?: boolean | undefined; includeArchived?: boolean | undefined } = {},
): Record<string, unknown>[] {
  const entries = opts.includeArchived ? orderedBoards(folder) : activeBoards(folder);
  const groups = new Map((folder.config.boardGroups ?? []).map((g) => [g.id, g.name]));
  return entries.map(([id, board]) => ({
    id,
    name: board.name,
    frameCount: board.frames.length,
    ...(board.group ? { group: groups.get(board.group) ?? board.group } : {}),
    ...(board.archivedAt ? { archivedAt: board.archivedAt } : {}),
    ...(opts.includeFrames ? { frames: board.frames, groups: board.groups } : {}),
  }));
}

export function registerDiscoveryTools(mcp: McpServer, ctx: DaemonContext): void {
  mcp.registerTool(
    "list_screens",
    {
      description:
        "List every screen in the design folder. Pass `includeTree: true` to embed each screen's full tree — one round-trip instead of list_screens + N get_screen calls. Default false to keep responses small.",
      inputSchema: { includeTree: z.boolean().optional() },
    },
    async ({ includeTree }) => {
      const screens = [...ctx.folder.screens.entries()].map(([id, screen]) => {
        if (includeTree) noteScreenRead(ctx.folder, id, screen.tree);
        return { id, name: screen.name, ...(includeTree ? { tree: screen.tree } : {}) };
      });
      return jsonResult({ screens, ...(await sketchbooksUnderWay(ctx.folder.root)) });
    },
  );

  mcp.registerTool(
    "get_screen",
    {
      description:
        'Return one screen. `mode: "jsx"` returns its tree as the JSX `compose` reads — edit it and send it back with `compose { mode: "replace" }`; `path` narrows both to one subtree. `mode: "full"` (default) returns the complete JSON; `"outline"` a stripped tree per node — {ref|snippet, $id?, classSnippet, children} — for an overview of a large screen before drilling in.',
      inputSchema: {
        screenId: z.string(),
        mode: z.enum(["full", "outline", "jsx"]).optional(),
        path: PathSchema.optional().describe(
          "jsx only: the subtree to print; default the whole tree",
        ),
      },
    },
    async ({ screenId, mode, path }) => {
      const screen = ctx.folder.screens.get(screenId);
      if (!screen) return errorResult(screenNotFound(screenId));
      noteScreenRead(ctx.folder, screenId, screen.tree);
      if (mode === "jsx") {
        const at = path === undefined ? [] : resolveLocator(screen.tree, path);
        const node = at === null ? null : pathAt(screen.tree, at);
        if (at === null || node === null) {
          return errorResult(
            invalidPath(`No node at ${JSON.stringify(path)} in screen "${screenId}".`),
          );
        }
        // Folded where that is provably the same tree: a list read back as a
        // list is less to read and one template to edit. The proof is the
        // round trip itself — what doesn't compose back to these nodes is
        // printed sibling by sibling instead.
        const folded = await printJsx(ctx, screen, node, { fold: true });
        const back = await compileRestrictedJsx(ctx, screen, folded.jsx).catch(() => null);
        const printed =
          back?.ok && Bun.deepEquals(back.node, node) ? folded : await printJsx(ctx, screen, node);
        return jsonResult({
          screenId,
          ...(at.length > 0 ? { path: at } : {}),
          jsx: printed.jsx,
          ...(printed.notInJsx.length > 0
            ? {
                notInJsx: printed.notInJsx,
                note: "These have no JSX form: replacing this JSX drops them. Change them with their own operations instead.",
              }
            : {}),
        });
      }
      // Where it came from is read from the sketchbooks, which alone record it.
      const inspiredBy = screenInspirations(await readSketchbooks(ctx.folder.root), ctx.folder).get(
        screenId,
      );
      const from = inspiredBy
        ? {
            inspiredBy: {
              sketchbook: inspiredBy.sketchbook,
              direction: inspiredBy.direction,
              image: inspiredBy.image,
              ...(inspiredBy.stale ? { stale: true, newer: inspiredBy.newer } : {}),
            },
          }
        : {};
      if (mode === "outline") return jsonResult({ ...toOutline(screen), ...from });
      return jsonResult({ ...screen, ...from });
    },
  );

  mcp.registerTool(
    "list_boards",
    {
      description:
        "List the folder's live boards in sidebar order. `group` names the sidebar group a board is filed under (absent ⇒ ungrouped). `includeFrames: true` embeds each board's frame list; `includeArchived: true` also lists archived boards, which carry `archivedAt`.",
      inputSchema: {
        includeFrames: z.boolean().optional(),
        includeArchived: z.boolean().optional(),
      },
    },
    async ({ includeFrames, includeArchived }) =>
      jsonResult({
        boards: listBoardsPayload(ctx.folder, { includeFrames, includeArchived }),
        ...otherLooks(ctx.folder.looks),
        ...(await sketchbooksUnderWay(ctx.folder.root)),
      }),
  );

  mcp.registerTool(
    "get_board",
    {
      description:
        'One board\'s JSON: frames, groups, flow arrows and, when it has arrows, `flow` — its steps and their states, transitions, starts, ends, unconnected frames and gaps (loading with no error state). `mode: "flow"` returns that alone.',
      inputSchema: { boardId: z.string(), mode: z.enum(["full", "flow"]).optional() },
    },
    async ({ boardId, mode }) => {
      const board = ctx.folder.boards.get(boardId);
      if (!board) return errorResult(boardNotFound(boardId));
      if (mode === "flow") return jsonResult(flowSpec(ctx.folder, board));
      // The rules of the Look the board renders with apply to whatever is
      // built on it, so they come with the board rather than waiting on a
      // get_theme the agent has no reason to make.
      const pinned = board.theme ?? "default";
      const look = ctx.folder.looks.get(pinned);
      const withLook =
        look && (look.rules.dos.length > 0 || look.rules.donts.length > 0 || look.imagery)
          ? {
              ...board,
              look: {
                theme: pinned,
                rules: look.rules,
                imagery: look.imagery,
                note: "The rules of this board's Look, over the design's own (a repo DESIGN.md outranks them). Its colours are the theme's token classes (bg-primary, text-foreground), never hex. Its images: get_theme { theme }.",
              },
            }
          : board;
      // Whoever reads a board that has arrows is about to review or build the
      // flow, and no agent asked for the other mode before reading this one.
      if (liveFlowEdges(board).length === 0) return jsonResult(withLook);
      const { boardId: _id, name: _name, ...flow } = flowSpec(ctx.folder, board);
      return jsonResult({ ...withLook, flow });
    },
  );

  mcp.registerTool(
    "list_components",
    {
      description:
        'List the `compose` tag namespace: library components, extensions and snippets. `mode: "index"` (default) groups families onto shelves with their pieces and usage notes — read it first, then `filter` (a tag substring) to the few you will use; `"summary"` adds prop names, `"full"` whole descriptors with examples. A family is composed of its `pieces` (`Field` ⇒ `FieldLabel`/`FieldDescription`/`FieldError`): prefer one over rebuilding it from `Box` and `Text`. A snippet\'s `id` is its PascalCase tag. `installedInApp: false` never blocks design. A snippet no screen reaches is `unused`; `unusedOnly: true` lists those.',
      outputSchema: ListComponentsOutput,
      inputSchema: {
        filter: z.string().optional(),
        mode: z.enum(["index", "summary", "full"]).optional(),
        kind: z.enum(["library", "extension", "snippet", "repo"]).optional(),
        unusedOnly: z
          .boolean()
          .optional()
          .describe("Only snippets nothing reaches — implies kind: \u0022snippet\u0022"),
      },
    },
    async ({ filter, mode, kind, unusedOnly }) => {
      const manifest = await loadManifestForCtx(ctx);
      const provider = ctx.defaultProvider as FrameworkAdapter;
      const catalog = provider.catalog ? await provider.catalog().catch(() => []) : [];
      const catalogById = new Map(catalog.map((entry) => [entry.id, entry]));
      const libraryEntries = manifest.map((c) => {
        const status = catalogById.get(c.id);
        return {
          ...c,
          kind: "library" as const,
          availableInDesign: c.id in provider.registry,
          ...(status
            ? { installedInApp: status.installed, importPath: status.importPath }
            : { installedInApp: true }),
        };
      });
      const extensions = ctx.folder.config.extensions ?? {};
      const extensionEntries = Object.entries(extensions).map(([id, ext]) => ({
        id,
        category: ext.category ?? "ui",
        source: "extension",
        props: ext.props,
        designModeNotes: ext.description,
        kind: "extension" as const,
        importPath: ext.importPath,
        availableInDesign: true,
        installedInApp: true,
      }));
      // Unused rides in `designModeNotes` as well as its own field, so it's
      // visible in index mode too — that's the whole report, and it's the one
      // mode an agent reads first.
      const unused = new Set(unusedSnippetIds(ctx.folder));
      const snippetEntries = [...ctx.folder.snippets.values()].map((snippet) => ({
        id: snippetJsxTags(snippet)[0] ?? snippet.id,
        snippetId: snippet.id,
        category: "composition",
        source: "snippet",
        props: snippet.params.map(withRequiredFlag),
        designModeNotes: unused.has(snippet.id)
          ? `Reusable snippet: ${snippet.name} — unused: no screen reaches it`
          : `Reusable snippet: ${snippet.name}`,
        kind: "snippet" as const,
        availableInDesign: true,
        installedInApp: true,
        ...(unused.has(snippet.id) ? { unused: true as const } : {}),
      }));
      const repoCatalog = ctx.repo ? await ctx.repo.catalog().catch(() => null) : null;
      const repoEntries = (repoCatalog?.entries ?? []).map(repoListEntry);
      const all = unusedOnly
        ? snippetEntries.filter((entry) => unused.has(entry.snippetId))
        : kind === "library"
          ? libraryEntries
          : kind === "extension"
            ? extensionEntries
            : kind === "snippet"
              ? snippetEntries
              : kind === "repo"
                ? repoEntries
                : [...repoEntries, ...libraryEntries, ...extensionEntries, ...snippetEntries];
      const filtered = filter
        ? all.filter((c) => c.id.toLowerCase().includes(filter.toLowerCase()))
        : all;
      if ((mode ?? "index") === "index") {
        // Extensions and snippets get shelves of their own: they are the two
        // layers the agent adds, so burying them among 66 library families
        // would hide exactly the components this folder chose to have.
        // The app's own components come first: prefer them over rebuilding
        // one from primitives. One shelf per source, so provenance is visible.
        const repoShelves = [...new Set(repoEntries.map((entry) => entry.group))].map((id) => ({
          id,
          label: repoShelfLabel(id),
        }));
        const order = [...repoShelves, ...COMPONENT_GROUPS, EXTENSION_SHELF, SNIPPET_SHELF];
        const shelfOf = (group: string | undefined): string =>
          order.find((g) => g.id === group)?.label ?? UNGROUPED_LABEL;
        // Sixty icons listed one by one bury the dozen components beside them;
        // the repo note counts them instead. A filter that names one still finds it.
        const browsable = filter
          ? filtered
          : filtered.filter((c) => !(c.kind === "repo" && c.role === "icon"));
        const index = componentIndex(
          browsable.map((c) => ({
            id: c.id,
            group:
              c.kind === "extension"
                ? EXTENSION_SHELF.id
                : c.kind === "snippet"
                  ? SNIPPET_SHELF.id
                  : "group" in c
                    ? c.group
                    : undefined,
            family: "family" in c ? c.family : undefined,
            designModeNotes: c.designModeNotes,
            availableInDesign: c.availableInDesign,
            installedInApp: c.installedInApp,
          })),
          order,
          shelfOf,
        );
        // The first read of a session: the framework's detail, which the
        // brief leaves to this result, rides on the unfiltered index.
        const framework = filter || kind || unusedOnly ? [] : frameworkNotes(ctx);
        const recipeNotes = (ctx.repo?.recipes(undefined) ?? []).flatMap((recipe) => recipe.notes);
        return structuredResult({
          snapshotVersion: ctx.defaultProvider.version,
          ...(framework.length > 0 ? { framework } : {}),
          ...index,
          ...(repoCatalog && repoEntries.length > 0
            ? { repo: repoIndexNote(repoCatalog, recipeNotes) }
            : {}),
        });
      }
      const out =
        mode === "full"
          ? filtered.map((entry) =>
              entry.kind === "snippet" || entry.kind === "repo" ? entry : trimLargeEnums(entry),
            )
          : filtered.map((c) => {
              if (c.kind === "repo") return repoSummary(c);
              const summary =
                c.kind === "snippet"
                  ? {
                      id: c.id,
                      category: c.category,
                      source: c.source,
                      props: c.props.map((prop) => prop.name),
                      designModeNotes: c.designModeNotes,
                    }
                  : toSummary(c);
              // Carry the kind + importPath through the summary view so the
              // agent can decide between two same-named components without
              // re-fetching the full descriptor.
              return {
                ...summary,
                kind: c.kind,
                availableInDesign: c.availableInDesign,
                installedInApp: c.installedInApp,
                ...(c.kind === "snippet"
                  ? { snippetId: c.snippetId, ...("unused" in c ? { unused: c.unused } : {}) }
                  : {}),
                ...("importPath" in c ? { importPath: c.importPath } : {}),
              };
            });
      return structuredResult({ snapshotVersion: ctx.defaultProvider.version, components: out });
    },
  );

  mcp.registerTool(
    "component_status",
    {
      description:
        "Report how components render: exact host source, canvas-adapted, fallback, unavailable, server-rendered, or unchecked (fidelity not established — never assume it). `screen` checks the components a screen uses and whether it mounts host source; `ids` (from `list_components`) checks those; neither, every app component.",
      inputSchema: {
        ids: z.array(z.string().min(1)).min(1).optional(),
        screen: z
          .string()
          .min(1)
          .optional()
          .describe("Screen id: report the components it uses and whether it mounts"),
        library: z.string().min(1).optional().describe("With `ids`; a screen names its own"),
      },
    },
    async ({ ids: named, screen: screenId, library }) => {
      if (screenId !== undefined) {
        const screen = ctx.folder.screens.get(screenId);
        if (!screen) return errorResult(screenNotFound(screenId));
        if (!ctx.canvasBundler) {
          return errorResult({
            kind: "BadRequest",
            message: "component_status { screen } needs the canvas daemon's bundler.",
          });
        }
        const mount = await screenMount(ctx, ctx.canvasBundler, screen);
        // Velloo's own component under a name the app shares reports exact —
        // Velloo's is exactly Velloo's — so the statuses alone hide it.
        const [shadowed] = shadowedDiagnostics(await shadowedByVelloo(ctx, screen).catch(() => []));
        if (mount.kind === "none") {
          const refs = collectSerializedRefs(
            serializeTree(screen.tree, { snippets: ctx.folder.snippets }),
          );
          const status = await unmountedScreenStatus(
            providerForScreen(ctx, screen) as FrameworkAdapter,
            refs,
          );
          return jsonResult({
            library: libraryIdForScreen(ctx, screen),
            screen: screenId,
            mounted: false,
            renderable: true,
            ...status,
            ...(shadowed ? { shadowed } : {}),
          });
        }
        return jsonResult({
          library: mount.libraryId,
          screen: screenId,
          mounted: mount.kind === "mounted",
          ...(mount.kind === "server"
            ? {
                note: `The canvas and every capture render this screen from Velloo's bundled components, not the app's own, because ${mount.reason}. Statuses below describe each component's source; none of them reaches the screen until the blocking ones are fixed or replaced.`,
              }
            : {}),
          ...(mount.kind === "extensions-only"
            ? {
                note: `The canvas and every capture render this screen on the server because ${mount.reason}. Nothing is lost by that: each extension below is drawn from its server render exactly as it would be inside a mount, and a render:"live" one still mounts the real component from the app.`,
              }
            : {}),
          diagnostics: withRuntime(
            mount.bundle?.diagnostics ?? [],
            mount.kind === "mounted" ? ctx.canvasBundler.runtimeDiagnostics(mount.refs) : undefined,
            proxiedKeys(screen, ctx.folder.snippets),
          ),
          ...(mount.kind === "mounted" && mount.refs.some((ref) => ref.startsWith("repo:"))
            ? {
                runtimeChecked: ctx.canvasBundler.runtimeDiagnostics(mount.refs) !== undefined,
                ...(mount.bundle.metrics ? { build: mount.bundle.metrics } : {}),
              }
            : {}),
          errors: mount.bundle?.errors ?? [],
          ...(mount.bundle?.warnings?.length ? { warnings: mount.bundle.warnings } : {}),
          ...(shadowed ? { shadowed } : {}),
        });
      }
      // `{}` asks how components render here: every one the app gives the
      // design, the set check_components mounts. Sonnet 5.5 and GPT-6 Sol
      // both asked it this way straight after a check.
      const ids = named ?? (library === undefined ? await componentsTheAppGives(ctx) : []);
      if (ids.length === 0) {
        // An invented example id costs a second wrong call; the folder's own don't.
        const screens = [...ctx.folder.screens.keys()].slice(0, 6).map((id) => JSON.stringify(id));
        const example = screens[0] ? `{ screen: ${screens[0]} }` : '{ ids: ["Button"] }';
        return errorResult({
          kind: "BadRequest",
          message: `Pass \`screen\` (a screen id${screens.length > 0 ? ` — this folder has ${screens.join(", ")}` : ""}) for the components that screen uses, or \`ids\` (component ids from list_components), e.g. ${example}.`,
        });
      }
      const libraryId = library ?? ctx.folder.config.defaultLibrary;
      const status = await libraryStatus(ctx, libraryId, ids, ctx.canvasBundler);
      if (!status) {
        return errorResult({
          kind: "BadRequest",
          message: `Unknown library ${JSON.stringify(libraryId)}.`,
        });
      }
      const { outside, diagnostics, unverified, ...answer } = status;
      // Split ids outside the library off FIRST. One that isn't in it at all
      // otherwise reads identically to a real component the canvas can't
      // mount — so a model asking about a component the app calls by its own
      // name (for example Panel / StatusChip) would be told the canvas is
      // broken rather than that the id is wrong. The app's own components
      // answer by catalog id through the same bundler a screen would mount
      // them with.
      const repoCatalog =
        outside.length > 0 && ctx.repo ? await ctx.repo.catalog().catch(() => null) : null;
      const repoKeys = new Map(
        outside.flatMap((id) => {
          const key = repoCatalog?.byId.get(id)?.key;
          return key ? [[key, id] as const] : [];
        }),
      );
      const repoDiagnostics =
        repoKeys.size === 0
          ? []
          : ctx.canvasBundler
            ? withObservation(
                (await ctx.canvasBundler.build(libraryId, [...repoKeys.keys()])).diagnostics,
                ctx.canvasBundler.runtimeForComponents([...repoKeys.keys()]),
              ).map((entry) => ({ ...entry, id: repoKeys.get(entry.id) ?? entry.id }))
            : [...repoKeys.values()].map((id) => ({
                id,
                status: "unchecked" as const,
                observed: false,
                note: "One of the app's own components. No bundler is available here to build it, so how it renders has not been established.",
                remedy:
                  "Ask again through the running canvas daemon (velloo run), or pass `screen`.",
              }));
      const repoIds = new Set(repoKeys.values());
      const unplaced = outside.filter((id) => !repoIds.has(id));
      const unknownDiagnostics = unverified
        ? unplaced.map(uncheckedForManifest)
        : unplaced.map((id) => ({
            id,
            status: "unknown" as const,
            note: "Not a component in this library or the app's repo catalog — call list_components for the ids it accepts.",
          }));
      return jsonResult({
        library: libraryId,
        ...answer,
        diagnostics: [...diagnostics, ...repoDiagnostics, ...unknownDiagnostics],
      });
    },
  );

  mcp.registerTool(
    "get_theme",
    {
      description:
        "Return a theme's (a Look's) token tree, `customCss`, its `look` (imagery, rules) and any design system document it follows. `typography.typesets` holds the rhythm controls; `typeScale` is what they compute to per role. Adjust via `set_theme`, not per-node sizes.",
      inputSchema: {
        theme: z.string().optional().describe('Default "default"'),
      },
    },
    async (args) => {
      const resolved = resolveNamedTheme(ctx.folder, args.theme);
      if (!resolved.ok) {
        return errorResult({ kind: "BadRequest", message: resolved.message });
      }
      const typography = resolved.theme.typography;
      const designSystem = designSystemDoc(ctx.folder);
      return jsonResult({
        ...resolved.theme,
        typeScale: typesetScale(typography.typesets?.[DEFAULT_TYPESET_NAME], {
          ...(typography.fontFamily ? { fontFamily: typography.fontFamily } : {}),
        }),
        customCss: ctx.folder.customCss,
        ...appThemeNote(ctx.folder.config.themeSource),
        // The Look's rules sit over the design's own; a repo DESIGN.md outranks both.
        look: lookWithFiles(ctx.folder.root, ctx.folder.looks.get(args.theme ?? "default") ?? null),
        ...otherLooks(ctx.folder.looks, args.theme ?? "default"),
        // A path, not the prose. The file is the repo's and goes on being
        // edited there; handing back a copy of what it said earlier is how a
        // design system and its stated rules drift apart.
        ...(designSystem
          ? {
              designSystem: {
                path: designSystem.path,
                note: "This folder follows a design system document. Read it before composing or reviewing — its prose carries intent and rules no token can express, and it outranks generic defaults.",
              },
            }
          : {}),
      });
    },
  );

  mcp.registerTool(
    "get_snippet",
    {
      description:
        "Return the full JSON for a single snippet (id, name, params, body tree). Each param reports a derived `required` flag (no default and not optional).",
      inputSchema: { snippetId: z.string() },
    },
    async ({ snippetId }) => {
      const snippet = ctx.folder.snippets.get(snippetId);
      if (!snippet) return errorResult(snippetNotFound(snippetId));
      return jsonResult({ ...snippet, params: snippet.params.map(withRequiredFlag) });
    },
  );

  mcp.registerTool(
    "list_annotations",
    {
      description:
        "List a screen's annotations — designer-authored guidance plus any you pinned. Each is anchored to a node and carries an `author`; `resolved` is the live path, or null when the targeted node has vanished (treat those as low-priority). User-authored ones are read-only to you. Bodies are markdown.",
      inputSchema: { screenId: z.string().optional() },
    },
    async ({ screenId }) => {
      const of = (id: string) => {
        const screen = ctx.folder.screens.get(id);
        return (ctx.folder.annotations.get(id) ?? []).map((a) => ({
          ...a,
          resolved: screen ? resolveLocator(screen.tree, a.target.locator) : null,
        }));
      };
      if (screenId !== undefined) return jsonResult({ annotations: of(screenId) });
      // "Did anyone leave guidance?" is asked before choosing a screen to read.
      const annotations = [...ctx.folder.annotations.keys()].flatMap((id) =>
        of(id).map((annotation) => ({ screenId: id, ...annotation })),
      );
      return jsonResult({ annotations });
    },
  );

  mcp.registerTool(
    "list_notes",
    {
      description:
        "List the markdown notes on a board, or on every board when none is named — commentary beside the frames or attached to a node (tour steps, review remarks, handoff context). An attached note carries `attachment` naming the frame, screen and node it anchors to.",
      inputSchema: { boardId: z.string().optional() },
    },
    async ({ boardId }) => {
      if (boardId !== undefined) return jsonResult({ notes: ctx.folder.notes.get(boardId) ?? [] });
      // "Is there a note already?" is asked before anyone knows which board.
      const notes = [...ctx.folder.boards.keys()].flatMap((id) =>
        (ctx.folder.notes.get(id) ?? []).map((note) => ({ boardId: id, ...note })),
      );
      return jsonResult({
        notes,
        ...(ctx.folder.boards.size === 0
          ? { note: "This design has no board yet, so it has no notes." }
          : {}),
      });
    },
  );
}
