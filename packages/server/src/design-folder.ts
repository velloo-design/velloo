import { basename, extname, join, resolve } from "node:path";
import { shellArg, vellooCommand } from "@velloo/renderer/velloo-command";
import {
  type Annotation,
  AnnotationSchema,
  type Board,
  BoardSchema,
  type CanvasNote,
  CanvasNoteSchema,
  type Config,
  ConfigSchema,
  CURRENT_SCHEMA_VERSION,
  type FrameScheme,
  isArchived,
  type Look,
  LookSchema,
  type Screen,
  ScreenSchema,
  type Snippet,
  SnippetSchema,
  schemaVersionOf,
  type Theme,
  ThemeSchema,
} from "@velloo/schema";
import {
  type FolderReader,
  type FolderStore,
  fsFolderReader,
  memoryFolderReader,
} from "./folder-store.ts";
import { HistoryManager } from "./history.ts";
import { readRepoFeedback } from "./repo-config.ts";
import { readFeedbackContactOk } from "./user-prefs.ts";

export interface DesignFolder {
  root: string;
  /** Where writes land; files under `root` when absent (see folder-store.ts). */
  store?: FolderStore;
  /** Where reads after loading come from; files under `root` when absent. */
  reader?: FolderReader;
  config: Config;
  theme: Theme;
  /** Per-folder undo/redo stacks — see history.ts. */
  history: HistoryManager;
  /**
   * Contents of `theme/custom.css` — the folder's escape-hatch CSS for
   * keyframes, textures, clip-paths. Empty string when the file is
   * absent. Injected into every rendered document after the theme vars.
   */
  customCss: string;
  /**
   * Every named theme in `theme/*.json`, keyed by filename stem.
   * Always contains "default" (=== `theme`). Boards pick one via
   * `board.theme`; renders fall back to the default.
   */
  themes: Map<string, Theme>;
  /**
   * The Looks: `looks/<name>.json`, each the sidecar of the theme with the same
   * stem (imagery, rules, origin). A theme with none is a plain Look. A sidecar
   * that doesn't parse is left out rather than failing the folder: it costs
   * that Look's imagery, not the canvas.
   */
  looks: Map<string, Look>;
  screens: Map<string, Screen>;
  /**
   * Boards keyed by id. A folder has many boards — one per flow ("welcome",
   * "components", "settings", etc.). Each board has its own frames + groups.
   */
  boards: Map<string, Board>;
  snippets: Map<string, Snippet>;
  /** Per-screen annotation arrays. Empty array for screens with no sidecar. */
  annotations: Map<string, Annotation[]>;
  /** Per-board free notes. Notes live in board coords, so they're scoped per board. */
  notes: Map<string, CanvasNote[]>;
  /**
   * `.design/config.json` as last read from disk, while a hand edit to a
   * boot-bound field (libraries, styling, `hostApp.root`) waits for a restart.
   * `config` keeps the running values; config writes keep these on disk.
   */
  pendingRestart?: Config;
}

/** Screen id is the filename stem (e.g. "landing" for screens/landing.json). */
function screenIdFromFilename(filename: string): string {
  return basename(filename, extname(filename));
}

function boardIdFromFilename(filename: string): string {
  return basename(filename, extname(filename));
}

/** Snippet id is the filename stem (same convention). */
function snippetIdFromFilename(filename: string): string {
  return basename(filename, extname(filename));
}

async function readJson<T>(path: string, reader: FolderReader = fsFolderReader): Promise<T> {
  const raw = await reader.read(path);
  if (raw === null) {
    throw Object.assign(new Error(`ENOENT: no such file, open '${path}'`), { code: "ENOENT" });
  }
  return JSON.parse(raw) as T;
}

async function readJsonOrNull<T>(
  path: string,
  reader: FolderReader = fsFolderReader,
): Promise<T | null> {
  const raw = await reader.read(path);
  return raw === null ? null : (JSON.parse(raw) as T);
}

async function loadDir<T>(
  dir: string,
  parse: (raw: unknown) => T,
  idFromFile: (file: string) => string,
  predicate?: (file: string) => boolean,
  reader: FolderReader = fsFolderReader,
): Promise<Map<string, T>> {
  const out = new Map<string, T>();
  const entries = await reader.list(dir);
  if (entries === null) return out;
  // Sort so the canvas sidebar displays boards/screens/snippets in a
  // deterministic order across machines and `readdir` implementations.
  // Alphabetical by filename matches what users see in the filesystem.
  entries.sort((a, b) => a.localeCompare(b));
  for (const file of entries) {
    if (extname(file) !== ".json") continue;
    if (predicate && !predicate(file)) continue;
    const raw = await readJson(join(dir, file), reader);
    out.set(idFromFile(file), parse(raw));
  }
  return out;
}

/**
 * Every Look sidecar in `looks/`, keyed by stem, and the files that didn't
 * parse. Exported for the sketchbook sweep, which must not delete what a
 * Look shows and so has to know when it can't tell.
 */
export async function readLooks(
  root: string,
  reader: FolderReader = fsFolderReader,
): Promise<{ looks: Map<string, Look>; problems: string[] }> {
  const looks = new Map<string, Look>();
  const problems: string[] = [];
  const entries = await reader.list(join(root, "looks"));
  if (entries === null) return { looks, problems };
  for (const file of entries.sort((a, b) => a.localeCompare(b))) {
    if (extname(file) !== ".json") continue;
    try {
      const parsed = LookSchema.safeParse(await readJson(join(root, "looks", file), reader));
      if (parsed.success) looks.set(basename(file, ".json"), parsed.data);
      else problems.push(`looks/${file}`);
    } catch {
      problems.push(`looks/${file}`);
    }
  }
  return { looks, problems };
}

async function loadAnnotations(
  root: string,
  screenIds: Iterable<string>,
  reader: FolderReader = fsFolderReader,
): Promise<Map<string, Annotation[]>> {
  const annotations = new Map<string, Annotation[]>();
  for (const screenId of screenIds) {
    const raw = await readJsonOrNull<unknown>(
      join(root, "screens", `${screenId}.annotations.json`),
      reader,
    );
    annotations.set(
      screenId,
      raw === null ? [] : (raw as unknown[]).map((r) => AnnotationSchema.parse(r)),
    );
  }
  return annotations;
}

/**
 * Load board-level notes. Each board can have its own free notes file at
 * `boards/<id>.notes.json`. Returns a map keyed by boardId.
 */
async function loadBoardNotes(
  root: string,
  boardIds: Iterable<string>,
  reader: FolderReader = fsFolderReader,
): Promise<Map<string, CanvasNote[]>> {
  const notes = new Map<string, CanvasNote[]>();
  for (const boardId of boardIds) {
    const raw = await readJsonOrNull<unknown>(
      join(root, "boards", `${boardId}.notes.json`),
      reader,
    );
    notes.set(
      boardId,
      raw === null ? [] : (raw as unknown[]).map((r) => CanvasNoteSchema.parse(r)),
    );
  }
  return notes;
}

/** Predicate: accepts `<id>.json` but rejects `<id>.annotations.json` etc. */
function isPlainJson(file: string): boolean {
  const stem = basename(file, ".json");
  return !stem.includes(".");
}

/** Read, version-gate and validate `.design/config.json`, overlaying the machine's preferences. */
async function readConfig(
  root: string,
  options: { preferences?: boolean } = {},
  reader: FolderReader = fsFolderReader,
): Promise<Config> {
  const configRaw = await readJson(join(root, ".design", "config.json"), reader);
  // Format-version gate, BEFORE schema validation so the user gets a
  // versioning message rather than a wall of zod issues.
  const version = schemaVersionOf(configRaw);
  if (version > CURRENT_SCHEMA_VERSION) {
    throw new Error(
      `velloo: ${root} uses design-folder schema version ${version}, but this velloo ` +
        `only knows version ${CURRENT_SCHEMA_VERSION}. Upgrade velloo to open it.`,
    );
  }
  if (version < CURRENT_SCHEMA_VERSION) {
    throw new Error(
      `velloo: ${root} uses design-folder schema version ${version} ` +
        `(current: ${CURRENT_SCHEMA_VERSION}). Run \`${vellooCommand(`upgrade ${shellArg(root)}`)}\` to migrate it.`,
    );
  }
  const parsedConfig = ConfigSchema.parse(configRaw);
  // Feedback consent lives at the repo root; overlaying it here means every
  // reader keeps asking `config.feedback` and none of them cares where it was
  // stored. A folder outside a registered repo (or written before the move)
  // falls back to its own recorded answer.
  const repoFeedback = options.preferences === false ? null : await readRepoFeedback(root);
  const feedback = repoFeedback ?? parsedConfig.feedback;
  // `contactOk` is the person's, not the repo's: it comes from this machine
  // regardless of what any committed file says.
  return feedback
    ? { ...parsedConfig, feedback: { ...feedback, contactOk: await readFeedbackContactOk() } }
    : parsedConfig;
}

export async function loadDesignFolder(
  folder: string,
  options: {
    preferences?: boolean;
    /** Where the folder's files are read from: the filesystem unless a host says otherwise. */
    reader?: FolderReader;
  } = {},
): Promise<DesignFolder> {
  const root = resolve(folder);
  const reader = options.reader ?? fsFolderReader;
  const config = await readConfig(root, options, reader);
  const themeRaw = await readJson(join(root, "theme", "default.json"), reader);
  const theme = ThemeSchema.parse(themeRaw);

  const screens = await loadDir(
    join(root, "screens"),
    (raw) => ScreenSchema.parse(raw),
    screenIdFromFilename,
    isPlainJson,
    reader,
  );
  const snippets = await loadDir(
    join(root, "snippets"),
    (raw) => SnippetSchema.parse(raw),
    snippetIdFromFilename,
    undefined,
    reader,
  );
  const boards = await loadDir(
    join(root, "boards"),
    (raw) => BoardSchema.parse(raw),
    boardIdFromFilename,
    isPlainJson,
    reader,
  );
  const annotations = await loadAnnotations(root, screens.keys(), reader);
  const notes = await loadBoardNotes(root, boards.keys(), reader);
  const customCss = await readCustomCss(root, reader);
  const themes = await loadDir(
    join(root, "theme"),
    (raw) => ThemeSchema.parse(raw),
    snippetIdFromFilename,
    undefined,
    reader,
  );
  themes.set("default", theme);
  const { looks } = await readLooks(root, reader);

  return {
    root,
    ...(options.reader ? { reader: options.reader } : {}),
    config,
    theme,
    history: new HistoryManager(),
    customCss,
    themes,
    looks,
    screens,
    boards,
    snippets,
    annotations,
    notes,
  };
}

/**
 * Board `[id, board]` entries in display order: ids listed in
 * `config.boardOrder` first (in that sequence), then any remaining boards
 * in their loaded (filename) order. Stale ids in `boardOrder` — boards
 * that have since been deleted — are skipped. Absent/empty `boardOrder`
 * ⇒ the plain filename order.
 */
export function orderedBoards(folder: DesignFolder): [string, Board][] {
  const order = folder.config.boardOrder;
  if (!order || order.length === 0) return [...folder.boards.entries()];
  const seen = new Set<string>();
  const out: [string, Board][] = [];
  for (const id of order) {
    const board = folder.boards.get(id);
    if (board && !seen.has(id)) {
      out.push([id, board]);
      seen.add(id);
    }
  }
  for (const [id, board] of folder.boards) {
    if (!seen.has(id)) out.push([id, board]);
  }
  return out;
}

/**
 * The boards a user should *see*: {@link orderedBoards} minus archived ones.
 *
 * Deliberately a separate function rather than a filtering default inside
 * `orderedBoards` — presentation call sites opt in by name, so a future scan
 * that must see every board (frame pruning, theme usage) can't inherit the
 * filter by accident and silently skip one.
 */
export function activeBoards(folder: DesignFolder): [string, Board][] {
  return orderedBoards(folder).filter(([, board]) => !isArchived(board));
}

/** Reload one screen from disk and update the cache in place. */
export async function reloadScreen(folder: DesignFolder, screenId: string): Promise<Screen | null> {
  const path = join(folder.root, "screens", `${screenId}.json`);
  try {
    const raw = await readJson(path);
    const screen = ScreenSchema.parse(raw);
    folder.screens.set(screenId, screen);
    return screen;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      folder.screens.delete(screenId);
      folder.annotations.delete(screenId);
      return null;
    }
    throw err;
  }
}

/** Reload one board from disk and update the cache in place. */
export async function reloadBoard(folder: DesignFolder, boardId: string): Promise<Board | null> {
  const path = join(folder.root, "boards", `${boardId}.json`);
  try {
    const raw = await readJson(path);
    const board = BoardSchema.parse(raw);
    folder.boards.set(boardId, board);
    return board;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      folder.boards.delete(boardId);
      folder.notes.delete(boardId);
      return null;
    }
    throw err;
  }
}

export async function reloadTheme(folder: DesignFolder): Promise<Theme> {
  const raw = await readJson(join(folder.root, "theme", "default.json"));
  const theme = ThemeSchema.parse(raw);
  folder.theme = theme;
  folder.customCss = await readCustomCss(folder.root);
  folder.themes = await loadDir(
    join(folder.root, "theme"),
    (r) => ThemeSchema.parse(r),
    snippetIdFromFilename,
  );
  folder.themes.set("default", theme);
  folder.looks = (await readLooks(folder.root)).looks;
  return theme;
}

/**
 * Config fields the daemon resolved at boot — the providers (and the loader's
 * host app root they install into and read from) and the Tailwind JIT's CSS
 * framework. Hot-applying one would leave the running pipeline disagreeing
 * with `folder.config`.
 */
const BOOT_BOUND: Record<string, (config: Config) => unknown> = {
  libraries: (c) => c.libraries,
  defaultLibrary: (c) => c.defaultLibrary,
  styling: (c) => c.styling,
  "hostApp.root": (c) => c.hostApp?.root,
};

const bootBoundChanges = (a: Config, b: Config): string[] =>
  Object.entries(BOOT_BOUND)
    .filter(([, field]) => !Bun.deepEquals(field(a), field(b)))
    .map(([name]) => name);

/**
 * `config` with its boot-bound fields taken from `from`. A `hostApp` only one
 * side has comes over whole: the schema has no `hostApp` without a root.
 */
export function withBootBound(config: Config, from: Config): Config {
  const { styling: _styling, hostApp: _hostApp, ...rest } = config;
  const hostApp =
    config.hostApp && from.hostApp ? { ...config.hostApp, root: from.hostApp.root } : from.hostApp;
  return {
    ...rest,
    libraries: from.libraries,
    defaultLibrary: from.defaultLibrary,
    ...(from.styling ? { styling: from.styling } : {}),
    ...(hostApp ? { hostApp } : {}),
  };
}

export interface ConfigReload {
  /** Whether `folder.config` changed — false for the daemon's own write coming back. */
  changed: boolean;
  /**
   * Boot-bound fields this read newly found edited, which wait for a restart.
   * Empty when they were already pending, so the notice is given once per edit.
   */
  needsRestart: string[];
}

/**
 * Re-read `.design/config.json` after a hand edit. Everything is applied except
 * the boot-bound fields, which keep their running values — the rest of the edit
 * (`hostApp.stylesheets`, board order, presets, extensions) goes live. The edited
 * values are held in `folder.pendingRestart` so the daemon's own config writes
 * keep them on disk for the restart to pick up. Throws when the file no longer
 * parses, leaving `folder.config` as it was.
 */
export async function reloadConfig(folder: DesignFolder): Promise<ConfigReload> {
  const current = folder.config;
  const read = await readConfig(folder.root);
  const pending = bootBoundChanges(read, current);
  const previous = folder.pendingRestart ?? current;
  const needsRestart = pending.length > 0 ? bootBoundChanges(read, previous) : [];
  if (pending.length > 0) folder.pendingRestart = read;
  else delete folder.pendingRestart;
  const next = pending.length > 0 ? withBootBound(read, current) : read;
  if (Bun.deepEquals(next, current)) return { changed: false, needsRestart };
  folder.config = next;
  return { changed: true, needsRestart };
}

/** Resolve a named theme; absent/unknown names fall back to the default. */
export function themeByName(folder: DesignFolder, name?: string | null): Theme {
  if (!name) return folder.theme;
  return folder.themes.get(name) ?? folder.theme;
}

/**
 * Strict theme resolution for the MCP boundary: an unknown *named* theme is an
 * error (listing the known names) rather than a silent fall-back to the default
 * — a typo'd `theme:"brnad"` otherwise yields a default-theme capture the agent
 * trusts as the named one. An omitted name still resolves to the default.
 */
export function resolveNamedTheme(
  folder: DesignFolder,
  name: string | undefined,
): { ok: true; theme: Theme } | { ok: false; message: string } {
  if (!name) return { ok: true, theme: folder.theme };
  const theme = folder.themes.get(name);
  if (theme) return { ok: true, theme };
  const known = [...folder.themes.keys()].join(", ") || "(none)";
  return { ok: false, message: `Unknown theme "${name}". Known themes: ${known}.` };
}

/**
 * Effective theme name for a screen when the caller passes none: what the
 * canvas itself renders — the hosting board's pin, unpinned boards counting
 * as "default". Themes attach to boards (the viewing context), never to
 * screens or frames, so this is the only screen→theme inference there is.
 * Boards disagreeing is an error rather than a guess: a capture silently
 * mistinted relative to the canvas is exactly what this resolution prevents.
 */
export function pinnedThemeForScreen(
  folder: DesignFolder,
  screenId: string,
): { ok: true; name: string | undefined } | { ok: false; message: string } {
  const boardsByTheme = new Map<string, string[]>();
  for (const board of folder.boards.values()) {
    // An archived board's theme pin must not enter the disagreement check —
    // a parked candidate board would otherwise wedge every screenshot of a
    // screen it happens to share with a live board.
    if (isArchived(board)) continue;
    if (!board.frames.some((f) => f.screen === screenId)) continue;
    const name = board.theme ?? "default";
    const hosts = boardsByTheme.get(name) ?? [];
    hosts.push(board.id);
    boardsByTheme.set(name, hosts);
  }
  if (boardsByTheme.size === 0) return { ok: true, name: undefined };
  if (boardsByTheme.size === 1) {
    const [only] = boardsByTheme.keys();
    return { ok: true, name: only === "default" ? undefined : only };
  }
  const list = [...boardsByTheme.entries()]
    .map(([name, hosts]) => `"${name}" (${hosts.join(", ")})`)
    .join(", ");
  return {
    ok: false,
    message: `Screen "${screenId}" is hosted by boards with different themes: ${list}. Pass theme: to pick the one to render.`,
  };
}

/**
 * Effective screenshot scheme inferred from a screen's live frame placements.
 * An unpinned frame is a distinct "canvas default" host: mixing it with a pin
 * is ambiguous because the server cannot see the browser's local default.
 */
export function pinnedSchemeForScreen(
  folder: Pick<DesignFolder, "boards">,
  screenId: string,
): { ok: true; scheme: FrameScheme | undefined } | { ok: false; message: string } {
  const hostsByScheme = new Map<FrameScheme | "canvas default", string[]>();
  for (const board of folder.boards.values()) {
    if (isArchived(board)) continue;
    for (const frame of board.frames) {
      if (frame.screen !== screenId) continue;
      const scheme = frame.scheme ?? "canvas default";
      const hosts = hostsByScheme.get(scheme) ?? [];
      hosts.push(`${board.id}/${frame.id}`);
      hostsByScheme.set(scheme, hosts);
    }
  }
  if (hostsByScheme.size === 0) return { ok: true, scheme: undefined };
  if (hostsByScheme.size === 1) {
    const [only] = hostsByScheme.keys();
    return { ok: true, scheme: only === "canvas default" ? undefined : only };
  }
  const list = [...hostsByScheme.entries()]
    .map(([scheme, hosts]) => `"${scheme}" (${hosts.join(", ")})`)
    .join(", ");
  return {
    ok: false,
    message: `Screen "${screenId}" is hosted by frames with different color schemes: ${list}. Pass mode: "light" or "dark" to pick the one to render.`,
  };
}

async function readCustomCss(root: string, reader: FolderReader = fsFolderReader): Promise<string> {
  return (await reader.read(join(root, "theme", "custom.css"))) ?? "";
}

/** Reload one snippet from disk and update the cache in place. */
export async function reloadSnippet(
  folder: DesignFolder,
  snippetId: string,
): Promise<Snippet | null> {
  const path = join(folder.root, "snippets", `${snippetId}.json`);
  try {
    const raw = await readJson(path);
    const snippet = SnippetSchema.parse(raw);
    folder.snippets.set(snippetId, snippet);
    return snippet;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      folder.snippets.delete(snippetId);
      return null;
    }
    throw err;
  }
}

/** Reload a screen's annotations sidecar. */
export async function reloadAnnotations(
  folder: DesignFolder,
  screenId: string,
): Promise<Annotation[]> {
  const raw = await readJsonOrNull<unknown>(
    join(folder.root, "screens", `${screenId}.annotations.json`),
  );
  const parsed = raw === null ? [] : (raw as unknown[]).map((r) => AnnotationSchema.parse(r));
  folder.annotations.set(screenId, parsed);
  return parsed;
}

/** Reload notes for one board. */
export async function reloadNotes(folder: DesignFolder, boardId: string): Promise<CanvasNote[]> {
  const raw = await readJsonOrNull<unknown>(join(folder.root, "boards", `${boardId}.notes.json`));
  const parsed = raw === null ? [] : (raw as unknown[]).map((r) => CanvasNoteSchema.parse(r));
  folder.notes.set(boardId, parsed);
  return parsed;
}

/**
 * Load a design folder held in memory — a host without a working tree, such as
 * Velloo cloud. `files` maps folder-relative paths to file text; `root` is a
 * name for the folder (nothing is read from or written to it). Machine
 * preferences don't apply: there is no machine.
 */
export function loadDesignFolderFromFiles(
  root: string,
  files: ReadonlyMap<string, string>,
): Promise<DesignFolder> {
  return loadDesignFolder(root, { preferences: false, reader: memoryFolderReader(root, files) });
}
