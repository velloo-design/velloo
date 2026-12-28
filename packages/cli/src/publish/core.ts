import { type ExecFileSyncOptionsWithStringEncoding, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type CloudError,
  type CloudTeam,
  cloudFetch,
  type LinkAudienceEntry,
  type PublishLimits,
  TeamsResponseSchema,
  unreachable,
} from "@velloo/protocol";
import {
  DESIGN_BUNDLE_FORMAT,
  type DesignBundle,
  DesignBundleSchema,
  type FrozenBody,
  type FrozenScreen,
  type FrozenShell,
  type FrozenVariant as FrozenVariantFiles,
  frozenVariantKey,
} from "@velloo/protocol/publish";
import { shownVariants, uncoveredComponents } from "@velloo/protocol/publish-coverage";
import type { ComponentProvider, FrameworkAdapter } from "@velloo/provider";
import {
  captureMountedDocument,
  captureScreenshotJpeg,
  chromiumInstallCmd,
  type FrozenDocument,
  type FrozenStyle,
  renderScreen,
} from "@velloo/renderer";
import { err, ok, type Result } from "@velloo/result";
import {
  type Board,
  type Config,
  type Screen,
  sanitizeSvgMarkup,
  type Theme,
  type Viewport,
} from "@velloo/schema";
import {
  activeBoards,
  createCaptureMount,
  type DesignFolder,
  hostFilesFetch,
  hostStylesheetsForScreen,
  type LiveBundler,
  orderedBoards,
  readSketchbooks,
  recordedDesignName,
  registryForScreen,
  renderPassForScreen,
  shipHostFiles,
  storedHostSource,
  writeJsonAtomic,
} from "@velloo/server";
import { z } from "zod";
import { LIVE_BUNDLE_PATH, withAssetServer } from "../asset-server.ts";
import { checkCloudHealth, fetchPublishLimits } from "../cloud.ts";
import { type CloudPublishSlot, type UploadProgress, uploadLinkBundle } from "../cloud-upload.ts";
import { designGitEnv } from "../design-git.ts";
import { type BundleScreenshots, captureBundleScreenshots } from "../publish-screenshots.ts";
import { buildLiveModule, createOneShotLiveBundler } from "../render-pipeline.ts";
import {
  bundleInvalid,
  cloudUnhealthy,
  componentsNotRendered,
  noBoardScreens,
  noPublishableTeam,
  noScreens,
  overLimit,
  type PublishError,
  teamAmbiguous,
  teamNotFound,
  teamNotPublishable,
} from "./errors.ts";
import { looksAndSketchbooks } from "./looks.ts";

/**
 * The publish core: design folder → multipart bundle → velloo-cloud share
 * link. Both callers build a {@link PublishPipeline} and run this, so
 * `velloo publish` and the canvas's Publish action cannot drift.
 *
 * The split of responsibilities matters. This module owns everything about
 * *what* gets published (board/screen selection, design.json, screenshots,
 * assets, git provenance) and the two-call upload. It owns no output and no
 * process control: progress arrives through {@link PublishEvent}s, failures are
 * thrown, and the shared Chromium is left open — the one-shot CLI closes it,
 * the daemon keeps it warm.
 */

type PublishStep = "check" | "select" | "styles" | "bundle" | "capture" | "host" | "upload";

export type PublishEvent =
  | { kind: "step"; step: PublishStep; message: string }
  /** Screenshot progress, so a long capture pass isn't silent. */
  | { kind: "capture"; done: number; total: number }
  /** The version upload: bytes sent, then the cloud's own processing and storing. */
  | ({ kind: "upload" } & UploadProgress)
  /** Advisory: something the user should know but that didn't stop the publish. */
  | { kind: "note"; message: string }
  /**
   * What this publish carries, for the record — not a problem and not
   * actionable. Separate from `note` because the canvas surfaces notes as
   * notices, and it already shows provenance in its publish dialog.
   */
  | { kind: "info"; message: string }
  | { kind: "warn"; message: string };

export type PublishReporter = (event: PublishEvent) => void;

/**
 * What the caller supplies: the loaded folder, its resolved providers, and the
 * folder-wide Tailwind CSS. The daemon passes its warm JIT's output; the CLI
 * builds one for the run.
 */
export interface PublishPipeline {
  folder: DesignFolder;
  providers: Record<string, ComponentProvider>;
  defaultProvider: ComponentProvider;
  /** Compiled Tailwind for the whole folder — the cloud serves it as-is. */
  snapshotCss(): Promise<string>;
  /**
   * Live-island bundler for the published `bundle.js`. Publish needs the
   * single-file flavor (apps inlined as data-URL imports), which is not how the
   * daemon configures its own — omit it and one gets built for this run.
   */
  liveBundler?: LiveBundler | null | undefined;
}

export interface PublishRequest {
  /** Board ids to publish; empty/absent = every board in the folder. */
  boardIds?: string[] | undefined;
  /** Link title (default: "<folder name> designs"). */
  title?: string | undefined;
  visibility: "public" | "private";
  /**
   * A password anyone can use to view, whatever the visibility. Sent once at
   * publish and never written anywhere local.
   */
  password?: string | undefined;
  passwordExpiresAt?: string | undefined;
  /** The link slot the user deliberately selected before rendering begins. */
  destination:
    | { mode: "new"; slug?: string | undefined }
    | { mode: "update"; slug: string; expectedVersionId: string | null };
  /** The organization team the board belongs to; absent for a personal account. */
  teamId?: string | undefined;
  /**
   * Who a private link is for. Absent means the default — everyone in the
   * organization; a team entry makes the link team-only.
   */
  audience?: { type: "organization" | "team"; id: string }[] | undefined;
  /** Whether people outside the organization may comment (public or password links). */
  publicComments?: boolean | undefined;
  /** Captured before destination selection so matching and upload agree. */
  provenance?: PublishProvenance | undefined;
  viewport: Viewport;
  /** Optional git-diff slice: the full design still publishes, only previews are skipped. */
  screenshotSelection?:
    | {
        screenIds: ReadonlySet<string>;
        boardIds: ReadonlySet<string>;
      }
    | undefined;
}

export interface PublishOutcome {
  shareUrl: string;
  /** The link's cloud id — what its guests and access are addressed by. */
  slug: string;
  /** What the link now asks of a visitor — for the summary the CLI prints. */
  visibility: "public" | "private";
  passwordProtected: boolean;
  /** Who a private link is for, when the cloud says. */
  audience?: LinkAudienceEntry[] | undefined;
  /** Whether outsiders may comment, when the cloud says. */
  publicComments?: boolean | undefined;
  files: number;
  bytes: number;
  screenshots: number;
  boards: number;
  screens: number;
  commitSha: string | null;
  /** True when this created the link rather than updating the folder's. */
  created: boolean;
  tier?: string | undefined;
  history?: { retained: boolean; versions: number; pruned: number } | undefined;
}

export interface CloudTarget {
  baseUrl: string;
  token: string;
}

export interface PublishProvenance {
  repo: string | null;
  branch: string | null;
}

export interface PublishSourceContext extends PublishProvenance {
  boardIds: string[];
  teamId: string | null;
  /**
   * Set while the team is still undecided (more than one to publish into):
   * a slot in any of these teams can match, and updating it keeps its team.
   */
  candidateTeamIds?: readonly string[] | undefined;
}

const normalizedBoardIds = (boardIds: string[]): string[] => [...new Set(boardIds)].sort();

/** Why updating a slot may be surprising. Empty means a safe exact match. */
export function publishSlotMismatches(
  slot: CloudPublishSlot,
  current: PublishSourceContext,
): string[] {
  const mismatches: string[] = [];
  if (!slot.context.contextKnown) mismatches.push("older publish has no board-selection context");
  const teamMatches = current.candidateTeamIds
    ? slot.teamId !== null && current.candidateTeamIds.includes(slot.teamId)
    : slot.teamId === current.teamId;
  if (!teamMatches) mismatches.push("team differs");
  if (
    JSON.stringify(normalizedBoardIds(slot.context.boardIds)) !==
    JSON.stringify(normalizedBoardIds(current.boardIds))
  ) {
    mismatches.push("board selection differs");
  }
  if (slot.context.repo !== current.repo) {
    mismatches.push("repository differs");
  } else if (current.repo !== null) {
    // A detached HEAD or otherwise unavailable branch is valid, but not enough
    // evidence to recommend replacing a branch-specific live link.
    if (!slot.context.branch || !current.branch) mismatches.push("branch is unavailable");
    else if (slot.context.branch !== current.branch) mismatches.push("branch differs");
  }
  return mismatches;
}

export function recommendedPublishSlot(
  slots: CloudPublishSlot[],
  current: PublishSourceContext,
): CloudPublishSlot | null {
  return exactPublishSlots(slots, current)[0] ?? null;
}

/** Slots safe enough to present as update destinations. */
export function exactPublishSlots(
  slots: CloudPublishSlot[],
  current: PublishSourceContext,
): CloudPublishSlot[] {
  return slots
    .filter((slot) => publishSlotMismatches(slot, current).length === 0)
    .sort((left, right) => publishedAt(right.lastPublishedAt) - publishedAt(left.lastPublishedAt));
}

const publishedAt = (value: string | null): number => {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
};

/** The size screens render at for the published bundle, unless a caller says otherwise. */
export const PUBLISH_VIEWPORT: Viewport = { w: 1440, h: 900 };

/** The default link title for a design — its name. */
function defaultPublishTitle(folderRoot: string): string {
  return `${recordedDesignName(folderRoot) ?? folderRoot.split("/").filter(Boolean).pop()} designs`;
}

/**
 * The folder's stable cloud identity (config.json `folderId`). Pre-folderId
 * folders get one on their first publish — written back through the raw file
 * (not the parsed Config) so unknown fields survive the round-trip.
 */
export async function ensureFolderId(
  folder: string,
  existing: string | undefined,
  report: PublishReporter,
): Promise<string> {
  if (existing) return existing;
  const path = join(folder, ".design", "config.json");
  const raw = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  // Written since the caller read it, by an earlier try or another process.
  if (typeof raw.folderId === "string" && raw.folderId) return raw.folderId;
  const folderId = crypto.randomUUID();
  await writeJsonAtomic(path, { ...raw, folderId });
  report({
    kind: "note",
    message:
      "assigned this folder a cloud id (.design/config.json folderId) — commit it so every clone finds the folder's share links.",
  });
  return folderId;
}

/**
 * Say what source the publish records. Provenance is best-effort and used to be
 * silent, so a folder with no remote — or no repository at all — published with
 * an empty Source on the share card and no way to tell why.
 */
export function reportProvenance(git: PublishProvenance, report: PublishReporter): void {
  if (git.repo) {
    report({
      kind: "info",
      message: git.branch
        ? `source: ${git.repo} on ${git.branch}`
        : `source: ${git.repo} (detached HEAD — no branch recorded)`,
    });
    return;
  }
  report({
    kind: "info",
    message: git.branch
      ? `source: branch ${git.branch} — no git remote, publishing without a repository`
      : "source: not a git repository — publishing without repository or branch",
  });
}

/**
 * Probing git must stay silent: `execFileSync` forwards the child's stderr to
 * ours by default, so a non-git folder would spray `fatal: not a git
 * repository` through the publish output instead of the note we report.
 */
function gitProbe(folder: string): ExecFileSyncOptionsWithStringEncoding {
  return { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: designGitEnv(folder) };
}

export function gitCommitSha(folder: string): string | null {
  try {
    const probe = gitProbe(folder);
    const dirty = execFileSync("git", ["-C", folder, "status", "--porcelain"], probe);
    if (dirty.trim().length > 0) return null;
    return execFileSync("git", ["-C", folder, "rev-parse", "HEAD"], probe).trim();
  } catch {
    return null;
  }
}

/**
 * Where `folder` sits inside its git repository, as `git rev-parse
 * --show-prefix` says it ("velloo/", "" at the root). Null outside a repository.
 */
export function gitFolderPath(folder: string): string | null {
  try {
    return execFileSync(
      "git",
      ["-C", folder, "rev-parse", "--show-prefix"],
      gitProbe(folder),
    ).trim();
  } catch {
    return null;
  }
}

/**
 * Normalize a git remote URL to `host/owner/repo` for display on the share
 * card: `git@github.com:owner/repo.git`, `ssh://git@host/owner/repo`, and
 * `https://host/owner/repo.git` all collapse to the same form. Null when the
 * URL doesn't look like a hosted remote (e.g. a local path).
 */
export function normalizeRemote(url: string): string | null {
  const rest = url.trim().replace(/\.git\/?$/, "");
  // A filesystem path is a legal remote but names no host. Reject it up front:
  // `new URL("https:///Users/me/repo")` drops the extra slash for special
  // schemes and reads "Users" as the hostname, inventing `users/me/repo`.
  if (/^[./~]/.test(rest) || /^[a-z]:[\\/]/i.test(rest) || rest.startsWith("file://")) return null;
  // scp-like syntax: [user@]host:path (no scheme).
  const scp = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)(.+)$/.exec(rest);
  if (scp?.[1] && scp[2]) return `${scp[1]}/${scp[2].replace(/^\/+/, "")}`;
  try {
    const parsed = new URL(rest.includes("://") ? rest : `https://${rest}`);
    if (!parsed.hostname || !parsed.pathname || parsed.pathname === "/") return null;
    return `${parsed.hostname}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

/**
 * Where this publish came from, for the share card: the origin remote
 * (normalized to host/owner/repo) and the current branch. Best-effort — a
 * non-git folder, detached HEAD, or missing remote publishes without them.
 */
export function gitContext(folder: string): PublishProvenance {
  const probe = gitProbe(folder);
  const run = (args: string[]): string | null => {
    try {
      return execFileSync("git", ["-C", folder, ...args], probe).trim() || null;
    } catch {
      return null;
    }
  };
  const branchRaw = run(["rev-parse", "--abbrev-ref", "HEAD"]);
  const remote = run(["remote", "get-url", "origin"]);
  return {
    repo: remote ? normalizeRemote(remote) : null,
    branch: branchRaw === "HEAD" ? null : branchRaw, // "HEAD" = detached
  };
}

/** Teams the caller may publish into. An older cloud says nothing, which means yes. */
export function publishableTeams(teams: readonly CloudTeam[]): CloudTeam[] {
  return teams.filter((team) => team.canPublish !== false);
}

/**
 * Where a publish lands, as far as the caller's teams can say before any
 * destination is chosen:
 * - `personal` — no organization, so no team;
 * - `team` — named with `--team`, or the only one this account can publish to;
 * - `choose` — more than one; an existing slot answers it by keeping its own
 *   team, otherwise the user has to pick (the cloud refuses to guess).
 */
export type PublishTeamResolution =
  { kind: "personal" } | { kind: "team"; team: CloudTeam } | { kind: "choose"; teams: CloudTeam[] };

export function resolvePublishTeam(
  teams: readonly CloudTeam[],
  requested?: string,
): Result<PublishTeamResolution, PublishError> {
  if (teams.length === 0) {
    return requested ? err(teamNotFound(requested)) : ok({ kind: "personal" });
  }
  const reviewer = teams.some((team) => team.role === "reviewer");
  const publishable = publishableTeams(teams);
  if (requested) {
    const named = (candidates: readonly CloudTeam[]) =>
      candidates.filter(
        (team) => team.id === requested || team.name.toLowerCase() === requested.toLowerCase(),
      );
    const exact = named(publishable);
    if (exact.length > 1) return err(teamAmbiguous(requested));
    const [team] = exact;
    if (team) return ok({ kind: "team", team });
    return err(
      named(teams).length > 0
        ? teamNotPublishable(requested, reviewer)
        : publishable.length === 0
          ? noPublishableTeam(reviewer)
          : teamNotFound(requested),
    );
  }
  const [only, ...rest] = publishable;
  if (!only) return err(noPublishableTeam(reviewer));
  return rest.length === 0
    ? ok({ kind: "team", team: only })
    : ok({ kind: "choose", teams: publishable });
}

export type { CloudTeam } from "@velloo/protocol";

/** The caller's teams, for a publish-target picker. */
export async function listTeams(
  baseUrl: string,
  token: string,
): Promise<Result<CloudTeam[], CloudError>> {
  const body = await cloudFetch(`${baseUrl}/v1/teams/mine`, TeamsResponseSchema, {
    operation: "listing teams",
    token,
  });
  return body.ok ? ok(body.value.teams) : body;
}

/**
 * The boards a publish would ship, in the canvas sidebar's display order.
 *
 * A default publish ships the live boards only. Named ids win over that —
 * asking for an archived board by id is an explicit request, not an oversight.
 */
export function selectBoards(design: DesignFolder, boardIds?: string[]): Board[] {
  if (!boardIds || boardIds.length === 0) {
    return activeBoards(design).map(([, board]) => board);
  }
  const wanted = new Set(boardIds);
  return orderedBoards(design)
    .map(([, board]) => board)
    .filter((board) => wanted.has(board.id));
}

/**
 * Publish `pipeline.folder` to velloo-cloud and return the share link.
 *
 * Every way this can fail is in `PublishError` — the cloud's own refusals plus
 * publishing's (an unwell cloud, a folder with nothing in it, an unresolvable
 * team). Callers render them through `describePublishError`.
 */
const SNAPSHOT_CSS_PATH = "snapshot.css";
/** Below this a stylesheet travels inside its frozen screen: a file of its own costs a request. */
const SHARED_CSS_MIN_LENGTH = 2048;

/** One way a viewer can be shown a screen the canvas mounts. */
interface FrozenVariant {
  key: string;
  screen: Screen;
  /** As a board names it; undefined is the design's own theme. */
  themeName: string | undefined;
  theme: Theme;
  scheme: "light" | "dark";
}

/**
 * `shownVariants` over a loaded design: every theme and scheme a share can show
 * `screen` in, so a copy nobody can be shown is not mounted, shipped or stored.
 */
export function frozenVariantsOf(
  screen: Screen,
  design: Pick<DesignFolder, "theme" | "themes">,
  boards: readonly Board[],
): FrozenVariant[] {
  return shownVariants(screen.id, {
    theme: design.theme,
    themes: Object.fromEntries(design.themes),
    boards,
  }).map(({ themeName, scheme }) => {
    const theme = (themeName ? design.themes.get(themeName) : undefined) ?? design.theme;
    return {
      key: `${screen.id}\u0000${theme.name}\u0000${scheme}`,
      screen,
      themeName,
      theme,
      scheme,
    };
  });
}

export async function publishDesign(
  cloud: CloudTarget,
  pipeline: PublishPipeline,
  request: PublishRequest,
  report: PublishReporter = () => {},
): Promise<Result<PublishOutcome, PublishError>> {
  const { folder: design } = pipeline;
  const root = design.root;
  const config: Config = design.config;

  // Gate on cloud health before any expensive screenshot or bundle work
  // a dead cloud must not cost a full capture pass first.
  report({ kind: "step", step: "check", message: "checking the cloud" });
  const health = await checkCloudHealth(cloud.baseUrl);
  if (health.status === "unreachable")
    return err(unreachable(health.reason, { url: cloud.baseUrl }));
  if (health.status === "unhealthy") return err(cloudUnhealthy(health.detail));
  // What this account's plan lets one publish hold, so a bundle that won't fit
  // says so before a minute of captures rather than after.
  const limits = await fetchPublishLimits(cloud.baseUrl, cloud.token, request.teamId);

  if (design.screens.size === 0) return err(noScreens(root));

  // Publish whole boards: the selected ones plus every screen they place. A
  // board-less folder publishes all its screens.
  report({ kind: "step", step: "select", message: "collecting boards" });
  const boards = selectBoards(design, request.boardIds);
  const explicit = Boolean(request.boardIds && request.boardIds.length > 0);
  const screenIds = explicit ? new Set(boards.flatMap((b) => b.frames.map((f) => f.screen))) : null; // null ⇒ all screens
  const screens = screenIds
    ? [...design.screens.values()].filter((s) => screenIds.has(s.id))
    : [...design.screens.values()];
  if (screens.length === 0) {
    const placed = new Set(
      [...design.boards.values()].flatMap((board) => board.frames.map((frame) => frame.screen)),
    );
    return err(noBoardScreens([...design.screens.keys()].filter((id) => !placed.has(id))));
  }

  const viewport = request.viewport ?? PUBLISH_VIEWPORT;
  const title = request.title?.trim() || defaultPublishTitle(root);
  const form = new FormData();
  let bundleFiles = 0;
  let bundleBytes = 0;
  /** Raster images, which the cloud may recompress: its byte limit counts what it stores. */
  let rasterBytes = 0;

  /**
   * Every bundle file goes through here because a **zero-byte part loses its
   * filename in transit**: the multipart body is well formed, but the receiving
   * parser reports `File.name` as undefined, so the cloud can't tell what the
   * file was. Callers make sure nothing empty gets this far (see snapshot.css
   * below); an empty asset on disk is dropped with a warning, since a zero-byte
   * image can't render anyway.
   */
  const addFile = (path: string, data: string | Uint8Array, type?: string): boolean => {
    const empty = typeof data === "string" ? data.length === 0 : data.byteLength === 0;
    if (empty) {
      report({ kind: "warn", message: `skipped empty file: ${path}` });
      return false;
    }
    form.append("file", new File([data], path, type ? { type } : undefined));
    bundleFiles += 1;
    const size =
      typeof data === "string" ? new TextEncoder().encode(data).byteLength : data.byteLength;
    bundleBytes += size;
    if (RASTER.test(path)) rasterBytes += size;
    return true;
  };

  // Live-island bundle: when the folder declares render:"live" extensions
  // (charts &c.), compile the host app's real components into one ESM module.
  // The cloud's screen viewer imports it and client-mounts the real component
  // into its marker. No live extensions ⇒ no bundler, no bundle.js.
  const bundler = pipeline.liveBundler ?? createOneShotLiveBundler(root, config);

  report({ kind: "step", step: "styles", message: "compiling styles" });
  const snapshotCss = await pipeline.snapshotCss();

  let live = false;
  let liveCode: string | null = null;
  if (bundler) {
    report({ kind: "step", step: "bundle", message: "bundling live components" });
    const bundle = await buildLiveModule(bundler);
    for (const message of bundle.warnings) report({ kind: "warn", message });
    // A bundle that came back empty (every live extension failed to compile) is
    // not a live design — say so in the doc rather than pointing at a file the
    // upload doesn't carry.
    if (bundle.code !== null && addFile("bundle.js", bundle.code, "text/javascript")) {
      liveCode = bundle.code;
      live = true;
    }
  }

  // PNG previews (one per screen, one composite per board, plus a cover) —
  // captured through the same renderScreen → captureScreenshot pipeline the
  // MCP `screenshot` tool uses. Always captured — they front the link's
  // unfurl card and emails — but never fatal: with no browser the publish
  // goes out without them.
  report({ kind: "step", step: "capture", message: "capturing previews" });
  // The mount the canvas itself makes, for every screen it makes one: the
  // previews and the frozen screens below are only the canvas's picture if
  // they are taken the way the canvas draws.
  const mount = createCaptureMount(pipeline.folder, pipeline.providers, pipeline.defaultProvider);
  // The app's own global CSS, as text. On the canvas it arrives inside the
  // client bundle; a share has no bundle, so without this a screen written
  // against the app's classes is unstyled for everyone but its author.
  const appCss = new Map<string, string>();
  const appStylesheets: Record<string, string> = {};
  /** Text that may name `/assets/…` files beyond the trees: stylesheets, frozen markup. */
  const assetBearing: string[] = [];
  const shipped = new Set<string>();
  /** Stylesheet text already in the bundle, and the file it is in. */
  const sharedCss = new Map<string, string>();
  if (snapshotCss) sharedCss.set(snapshotCss, SNAPSHOT_CSS_PATH);
  const addOnce = (path: string, data: string, type: string): void => {
    if (shipped.has(path)) return;
    shipped.add(path);
    addFile(path, data, type);
  };
  for (const screen of screens) {
    const css = await mount.appCss(screen).catch(() => "");
    if (css.trim() === "") continue;
    appCss.set(screen.id, css);
    const path = `app-${Bun.hash(css).toString(36)}.css`;
    addOnce(path, css, "text/css");
    appStylesheets[screen.id] = path;
    sharedCss.set(css, path);
    assetBearing.push(css);
  }

  // Screens as the canvas draws them (see `frozenScreens` in the bundle).
  // Captures finish in whatever order the browser gets to them, so what they
  // produce is gathered here and added to the bundle in a fixed order below:
  // the same design has to publish the same bytes twice running.
  const frozenFiles = new Map<string, string>();
  const frozenAt = new Map<string, Map<string, FrozenVariantFiles>>();
  const freezeAttempted = new Set<string>();
  const notFrozen = new Set<string>();
  let browserMissing = false;
  const nameOf = (screen: Screen): string => screen.name || screen.id;

  /**
   * A frozen screen's stylesheets are mostly the design's own — the compiled
   * utilities, the app's CSS, a component library's — and the same text on
   * every screen and scheme. Each is shipped once and named from the screens
   * that use it; carried inside every frozen screen they were nine tenths of
   * the upload, sent again for each one.
   */
  const shareStyle = (style: FrozenStyle): FrozenScreen["head"][number] => {
    const { tag, attributes, css } = style;
    if (css === undefined) return { tag, attributes };
    if (css.length < SHARED_CSS_MIN_LENGTH) return { tag, attributes, css };
    let file = sharedCss.get(css);
    if (!file) {
      file = `frozen/${Bun.hash(css).toString(36)}.css`;
      frozenFiles.set(file, css);
      sharedCss.set(css, file);
    }
    return { tag, attributes, file };
  };

  const shipFrozen = (part: FrozenShell | FrozenBody): string => {
    const json = JSON.stringify(part);
    const path = `frozen/${Bun.hash(json).toString(36)}.json`;
    frozenFiles.set(path, json);
    return path;
  };

  const keepFrozen = (variant: FrozenVariant, page: FrozenDocument | undefined): void => {
    freezeAttempted.add(variant.key);
    if (!page?.mounted) {
      notFrozen.add(nameOf(variant.screen));
      return;
    }
    // A screen's markup is nearly always the same in every theme and scheme,
    // and a theme's stylesheets the same on every screen: each is shipped once,
    // named by its content, and a variant names the pair it is made of.
    const shell: FrozenShell = {
      head: page.head.map(shareStyle),
      htmlAttributes: page.htmlAttributes,
      bodyAttributes: page.bodyAttributes,
    };
    const body: FrozenBody = { body: page.body };
    const files: FrozenVariantFiles = { shell: shipFrozen(shell), body: shipFrozen(body) };
    const variants = frozenAt.get(variant.screen.id) ?? new Map<string, FrozenVariantFiles>();
    variants.set(frozenVariantKey(variant.theme.name, variant.scheme), files);
    frozenAt.set(variant.screen.id, variants);
  };

  /** The design's own images and fonts the trees and custom CSS name, before any capture. */
  const treeAssetCount = (): number => {
    const refs = new Set<string>();
    const texts = [...screens, ...design.snippets.values()].map((source) => JSON.stringify(source));
    for (const text of [...texts, design.customCss]) {
      for (const m of text.matchAll(ASSET_RE)) {
        if (!m[0].startsWith("/assets/host/") && existsSync(join(root, m[0]))) refs.add(m[0]);
      }
    }
    return refs.size;
  };

  // What the canvas mounts — the app's own components, and the app's own
  // copies of a library's — exists only where the app's code runs, and the
  // cloud never runs it. So each screen the canvas mounts is mounted here
  // and its DOM shipped, in every theme and scheme a viewer can be shown.
  const variants: FrozenVariant[] = [];
  for (const screen of screens) {
    if ((await mount.forScreen(screen, design.theme, false)) === undefined) continue;
    variants.push(...frozenVariantsOf(screen, design, boards));
  }

  // The fewest files this publish can be, before a capture is taken: each
  // frozen screen is at least one page and the theme it is dressed in, and
  // the design and its stylesheet always travel. Previews give way to fit;
  // the pages can't.
  const frozenScreenCount = new Set(variants.map((variant) => variant.screen.id)).size;
  // Every theme and scheme a frozen screen is shown in is dressed in a shell of its own.
  const shellCount = new Set(variants.map((variant) => `${variant.theme.name}/${variant.scheme}`))
    .size;
  const fixedFiles = bundleFiles + 2 + frozenScreenCount + shellCount + treeAssetCount();
  let maxScreenshots = limits.maxScreenshots;
  if (limits.maxFiles !== undefined) {
    if (fixedFiles > limits.maxFiles) {
      return err(
        overLimit(
          `this publish needs at least ${fixedFiles} files — ${frozenScreenCount} screens drawn with the app's own components, each shipped as its page, and ${fixedFiles - frozenScreenCount} more — and the cloud takes at most ${limits.maxFiles}. Publish fewer boards at once.`,
        ),
      );
    }
    const room = limits.maxFiles - fixedFiles;
    const previewed = request.screenshotSelection
      ? {
          screens: request.screenshotSelection.screenIds.size,
          boards: boards.filter((b) => request.screenshotSelection?.boardIds.has(b.id)),
        }
      : { screens: screens.length, boards };
    // A shot per screen and per board with frames, and the cover.
    const planned =
      previewed.screens + previewed.boards.filter((board) => board.frames.length > 0).length + 1;
    if (room < Math.min(planned, maxScreenshots ?? Number.POSITIVE_INFINITY)) {
      maxScreenshots = room;
      report({
        kind: "warn",
        message: `previews held to ${room} so the publish fits the cloud's ${limits.maxFiles} files`,
      });
    }
  }

  const shots: BundleScreenshots | null = await withAssetServer(
    root,
    liveCode,
    async (baseHref) => {
      const htmlCache = new Map<string, Promise<string>>();
      const renderHtml = async (
        screen: Screen,
        themeName?: string,
        scheme: "light" | "dark" = "light",
      ): Promise<string> => {
        const theme: Theme = (themeName ? design.themes.get(themeName) : undefined) ?? design.theme;
        // NUL separates the two halves: no id or theme name can contain it, so
        // the composite key can't collide the way a printable separator can.
        const key = `${screen.id}\u0000${theme.name}\u0000${scheme}`;
        const cached = htmlCache.get(key);
        if (cached) return cached;
        const canvasBundle = await mount.forScreen(screen, theme, scheme === "dark");
        const rendering = renderScreen(screen, theme, {
          viewport,
          snapshotCss,
          registry: registryForScreen(
            screen,
            pipeline.providers,
            pipeline.defaultProvider,
            config.extensions ?? {},
            config.styling?.framework,
          ),
          renderPass: renderPassForScreen(
            screen,
            pipeline.providers,
            pipeline.defaultProvider,
            theme,
          ),
          snippets: design.snippets,
          customCss: design.customCss,
          appCss: appCss.get(screen.id),
          dark: scheme === "dark",
          baseHref,
          // Nothing edits a page that is only photographed and frozen, and a
          // frozen screen must carry nothing that runs: the viewer brings its
          // own runtime. One document then serves both captures.
          includeRuntime: false,
          ...(live ? { liveBundleUrl: LIVE_BUNDLE_PATH } : {}),
          ...(canvasBundle ? { canvasBundle } : {}),
          hostStylesheets: hostStylesheetsForScreen(
            screen,
            pipeline.providers,
            pipeline.defaultProvider,
            config.hostApp,
          ),
        }).then(({ html }) => html);
        htmlCache.set(key, rendering);
        return rendering;
      };

      // A screen's own preview is the default theme in light: the page that is
      // photographed for it is the page to freeze, so the app's components
      // mount once for both. Everything else is a load of its own, and shares
      // the browser with the previews rather than waiting behind them.
      const previewed = (screen: Screen): boolean =>
        request.screenshotSelection?.screenIds.has(screen.id) ?? true;
      const withPreview = new Map<string, FrozenVariant>();
      for (const variant of variants) {
        if (
          variant.themeName === undefined &&
          variant.scheme === "light" &&
          previewed(variant.screen)
        ) {
          withPreview.set(variant.screen.id, variant);
        }
      }
      const freeze = async (variant: FrozenVariant): Promise<void> => {
        try {
          keepFrozen(
            variant,
            await captureMountedDocument({
              html: await renderHtml(variant.screen, variant.themeName, variant.scheme),
              viewport,
            }),
          );
        } catch (error) {
          if (error instanceof Error && error.name === "BrowserMissingError") browserMissing = true;
          freezeAttempted.add(variant.key);
          notFrozen.add(nameOf(variant.screen));
        }
      };
      const ownLoads = Promise.all(
        variants.filter((variant) => withPreview.get(variant.screen.id) !== variant).map(freeze),
      );

      const shots = await captureBundleScreenshots({
        screens,
        boards,
        ...(request.screenshotSelection
          ? {
              screenIds: request.screenshotSelection.screenIds,
              boardIds: request.screenshotSelection.boardIds,
            }
          : {}),
        viewport,
        renderHtml,
        maxCount: maxScreenshots,
        maxBytes: limits.maxScreenshotBytes,
        capture: async (req) => {
          const variant = req.screen ? withPreview.get(req.screen.id) : undefined;
          // Once: an over-limit preview is taken again smaller, the DOM is not.
          const toFreeze = variant !== undefined && !freezeAttempted.has(variant.key);
          const shot = await captureScreenshotJpeg({
            quality: PREVIEW_QUALITY,
            html: req.html,
            viewport: req.viewport,
            fullPage: req.fullPage,
            deviceScaleFactor: req.deviceScaleFactor,
            ...(toFreeze ? { freeze: true } : {}),
          });
          if (toFreeze) keepFrozen(variant, shot.frozen);
          return shot.jpeg;
        },
        warn: (message) => report({ kind: "warn", message }),
        progress: (done, total) => report({ kind: "capture", done, total }),
      });
      await ownLoads;
      // A preview that failed, or was never taken, froze nothing.
      await Promise.all(
        variants.filter((variant) => !freezeAttempted.has(variant.key)).map(freeze),
      );
      return shots;
    },
    {
      bundle: mount.serve,
      host: hostFilesFetch(() => root),
    },
  );
  for (const path of [...frozenFiles.keys()].sort()) {
    const text = frozenFiles.get(path) ?? "";
    addFile(path, text, path.endsWith(".css") ? "text/css" : "application/json");
    assetBearing.push(text);
  }
  const frozenScreens: Record<string, Record<string, FrozenVariantFiles>> = {};
  for (const screen of screens) {
    const at = frozenAt.get(screen.id);
    if (at) {
      frozenScreens[screen.id] = Object.fromEntries([...at].sort(([a], [b]) => (a < b ? -1 : 1)));
    }
  }
  for (const f of shots?.files ?? []) addFile(f.path, f.bytes, "image/jpeg");

  // An HTML design's copies of the app's files, shipped with it and every
  // reference re-pointed at the shipped copy.
  const styledByHost = Object.values(pipeline.providers).some(
    (provider) => (provider as FrameworkAdapter).hostStylesheets,
  );
  const host = styledByHost
    ? await shipHostFiles({
        source: storedHostSource(root),
        stylesheets: config.hostApp?.stylesheets ?? [],
        screens,
        snippets: [...design.snippets.values()],
        warn: (message) => report({ kind: "warn", message }),
        designAsset: (path) => existsSync(join(root, path)),
      })
    : { screens, snippets: [...design.snippets.values()], files: [], stylesheets: [] };
  for (const f of host.files) addFile(f.path, f.bytes, f.type);

  // Designer markup travels with the design so the cloud's board canvas can
  // draw it: node-anchored annotations for the published screens, free
  // notes for the published boards. Only non-empty sidecars ship.
  const annotations = Object.fromEntries(
    [...design.annotations].filter(
      ([screenId, list]) => list.length > 0 && screens.some((s) => s.id === screenId),
    ),
  );
  const notes = Object.fromEntries(
    [...design.notes].filter(
      ([boardId, list]) => list.length > 0 && boards.some((b) => b.id === boardId),
    ),
  );

  // A sketchbook is what is shown to a cofounder or a client, and a Look is
  // what a board is dressed in: both travel whole, with the images they name.
  const extras = looksAndSketchbooks(design.looks, await readSketchbooks(root));

  // The design model the cloud renders from: raw screen trees + boards + theme
  // + snippets + annotations/notes + the slice of config needed to rebuild the
  // component registry. No HTML and no gallery — the cloud owns the frame.
  const designDoc: DesignBundle = {
    formatVersion: DESIGN_BUNDLE_FORMAT,
    title,
    viewport,
    defaultLibrary: config.defaultLibrary,
    libraries: config.libraries,
    extensions: config.extensions ?? {},
    ...(config.styling ? { styling: config.styling } : {}),
    viewportPresets: config.viewportPresets ?? [],
    theme: design.theme,
    themes: Object.fromEntries(design.themes),
    customCss: design.customCss,
    snippets: host.snippets,
    screens: host.screens,
    boards,
    annotations,
    notes,
    live,
    snapshotCssPath: SNAPSHOT_CSS_PATH,
    ...(live ? { bundlePath: "bundle.js" } : {}),
    ...(host.stylesheets.length > 0 ? { hostStylesheets: host.stylesheets } : {}),
    ...(Object.keys(appStylesheets).length > 0 ? { appStylesheets } : {}),
    ...(Object.keys(frozenScreens).length > 0 ? { frozenScreens } : {}),
    ...(extras.looks ? { looks: extras.looks } : {}),
    ...(extras.sketchbooks ? { sketchbooks: extras.sketchbooks } : {}),
    ...(shots ? { screenshots: shots.manifest } : {}),
  };
  // Validated, not normalized: the parse would strip any key the schema does
  // not know, and silently shipping a lesser bundle is the failure mode this
  // check exists to prevent. So the literal is what travels.
  const validated = DesignBundleSchema.safeParse(designDoc);
  if (!validated.success) return err(bundleInvalid(z.prettifyError(validated.error)));
  // A share that names a component instead of showing it is worth nothing to
  // whoever opens it, so nothing is uploaded.
  const uncovered = uncoveredComponents(designDoc, (path) => frozenFiles.get(path));
  if (uncovered.length > 0) return err(componentsNotRendered(uncovered, browserMissing));
  // What is left are the app's copies of a library's components and proxied
  // ones: the viewer has something to draw for each, only not the app's own.
  if (notFrozen.size > 0) {
    report({
      kind: "warn",
      message: `the share will not match the canvas for ${[...notFrozen].sort().join(", ")}: the canvas draws ${notFrozen.size === 1 ? "it" : "them"} with the app's own code, which could not be mounted here, so a viewer sees velloo's version of its components instead. ${browserMissing ? `Run \`${chromiumInstallCmd()}\` and publish again.` : "component_status says what stopped them mounting."}`,
    });
  }
  addFile("design.json", JSON.stringify(designDoc), "application/json");
  // A folder with no CSS framework (styling.framework "none") compiles to no
  // stylesheet at all. The doc still names snapshot.css, so send a real —
  // non-empty — file rather than dropping the part the viewer will ask for.
  addFile(
    SNAPSHOT_CSS_PATH,
    snapshotCss || "/* this folder uses no CSS framework */\n",
    "text/css",
  );

  // Upload the image assets the bundle actually references (absolute
  // `/assets/…` paths). Only referenced files travel — keeps the publish lean
  // and within the size limit; the cloud serves them under /s/<slug>/assets/.
  // That also means a superseded generation, which no node points at any more,
  // simply doesn't travel.
  //
  // Snippets are scanned alongside screens because they ship in the bundle and
  // render into every screen that instantiates them: an image used only inside
  // a snippet body would otherwise be a broken image on the published page,
  // and silently so — the reference never reaches the "asset not found" warning.
  //
  // The folder's custom CSS for the same reason, and it is the only place a
  // self-hosted font or a mask image is ever named: no node points at them.
  const assetRefs = new Set<string>();
  for (const source of [...host.screens, ...host.snippets]) {
    for (const m of JSON.stringify(source).matchAll(ASSET_RE)) assetRefs.add(m[0]);
  }
  for (const text of [design.customCss, ...assetBearing]) {
    for (const m of text.matchAll(ASSET_RE)) assetRefs.add(m[0]);
  }
  const assetsShipped = new Set<string>();
  for (const ref of assetRefs) {
    // Host files already travel, fetched from the app rather than read from disk.
    if (ref.startsWith("/assets/host/")) continue;
    const rel = ref.replace(/^\//, ""); // assets/foo.png
    assetsShipped.add(rel);
    try {
      const bytes = await readFile(join(root, rel));
      // The asset store sanitizes what it writes, but a file dropped into
      // assets/ by hand never went through it, and the share page inlines SVG.
      addFile(
        rel,
        /\.svg$/i.test(rel)
          ? Buffer.from(sanitizeSvgMarkup(bytes.toString("utf8")), "utf8")
          : bytes,
      );
    } catch {
      report({ kind: "warn", message: `asset not found: ${rel}` });
    }
  }

  // The Looks' and sketchbooks' images, after everything the boards need: a
  // sketchbook with hundreds of drawings must not cost a board its pictures.
  // What the cloud would refuse stays behind, and the publish says which.
  const leftOut: string[] = [];
  for (const rel of extras.images) {
    if (assetsShipped.has(rel)) continue;
    if (limits.maxFiles !== undefined && bundleFiles >= limits.maxFiles) {
      leftOut.push(rel);
      continue;
    }
    try {
      const bytes = await readFile(join(root, rel));
      if (limits.maxFileBytes !== undefined && bytes.byteLength > limits.maxFileBytes) {
        leftOut.push(rel);
      } else
        addFile(
          rel,
          /\.svg$/i.test(rel)
            ? Buffer.from(sanitizeSvgMarkup(bytes.toString("utf8")), "utf8")
            : bytes,
        );
    } catch {
      report({ kind: "warn", message: `asset not found: ${rel}` });
    }
  }
  if (leftOut.length > 0) {
    const named = leftOut.slice(0, 5).join(", ");
    report({
      kind: "warn",
      message: `${leftOut.length} Look and sketchbook image${leftOut.length === 1 ? " was" : "s were"} left out of the share — the cloud takes ${describeFileLimits(limits)}: ${named}${leftOut.length > 5 ? ", …" : ""}`,
    });
  }

  // Exactly what the cloud will count, before anything is sent.
  const over = overLimits(limits, {
    files: bundleFiles,
    storedAsIsBytes: bundleBytes - rasterBytes,
    designNodes: jsonNodeCount(designDoc),
    frozenFiles: frozenFiles.size,
    previews: shots?.files.length ?? 0,
  });
  if (over) return err(overLimit(over));

  const commitSha = gitCommitSha(root);
  if (commitSha) form.append("commitSha", commitSha);
  // Repo + branch provenance for the share card. Unlike commitSha these
  // travel even from a dirty tree — they name where the design lives, not
  // an exact state.
  const git = request.provenance ?? gitContext(root);
  reportProvenance(git, report);
  if (git.repo) form.append("gitRepo", git.repo);
  if (git.branch) form.append("gitBranch", git.branch);

  // The folder's cloud identity — the cloud reuses the folder's existing
  // link (200) or creates one carrying it (201).
  const folderId = await ensureFolderId(root, config.folderId, report);

  report({
    kind: "step",
    step: "upload",
    message: `uploading ${bundleFiles} file${bundleFiles === 1 ? "" : "s"} (${formatBytes(bundleBytes)})`,
  });
  const uploaded = await uploadLinkBundle({
    baseUrl: cloud.baseUrl,
    token: cloud.token,
    link: {
      ...(request.destination.slug ? { slug: request.destination.slug } : {}),
      folderId,
      publishMode: request.destination.mode,
      ...(request.destination.mode === "update"
        ? { expectedVersionId: request.destination.expectedVersionId }
        : {}),
      title,
      visibility: request.visibility,
      ...(request.teamId ? { teamId: request.teamId } : {}),
      ...(request.audience?.length ? { audience: request.audience } : {}),
      ...(request.publicComments !== undefined ? { publicComments: request.publicComments } : {}),
      ...(request.password ? { password: request.password } : {}),
      ...(request.passwordExpiresAt ? { passwordExpiresAt: request.passwordExpiresAt } : {}),
    },
    form,
    onProgress: (progress) => report({ kind: "upload", ...progress }),
  });
  if (!uploaded.ok) return uploaded;
  const upload = uploaded.value;

  return ok({
    shareUrl: upload.shareUrl,
    slug: upload.link.slug,
    visibility: upload.link.visibility,
    passwordProtected: upload.link.passwordProtected,
    ...(upload.link.audience !== undefined ? { audience: upload.link.audience } : {}),
    ...(upload.link.publicComments !== undefined
      ? { publicComments: upload.link.publicComments }
      : {}),
    files: upload.files,
    bytes: upload.bytes,
    screenshots: shots?.files.length ?? 0,
    boards: boards.length,
    screens: screens.length,
    commitSha,
    created: upload.created,
    ...(upload.tier !== undefined ? { tier: upload.tier } : {}),
    ...(upload.history !== undefined ? { history: upload.history } : {}),
  });
}

/** One line for where a version upload has got to. */
export function describeUploadProgress(progress: UploadProgress): string {
  switch (progress.stage) {
    case "sending":
      return `uploading ${formatBytes(progress.done)} of ${formatBytes(progress.total)}`;
    case "processing":
      return `checking files on the cloud ${progress.done}/${progress.total}`;
    case "storing":
      return `storing files on the cloud ${progress.done}/${progress.total}`;
  }
}

const RASTER = /\.(?:png|jpe?g|webp)$/i;

/** The design's own files a bundle names: images, fonts, anything under `/assets/`. */
const ASSET_RE = /\/assets\/[A-Za-z0-9._@\-/]+/g;

/** Previews are only linked to (the share card, emails, the board list), so a JPEG does. */
const PREVIEW_QUALITY = 82;

/** Values in a JSON document, counted as the cloud counts them against `maxJsonNodes`. */
export function jsonNodeCount(value: unknown): number {
  let nodes = 1;
  if (Array.isArray(value)) for (const child of value) nodes += jsonNodeCount(child);
  else if (value && typeof value === "object") {
    // An undefined field never reaches the JSON the cloud reads.
    for (const child of Object.values(value))
      if (child !== undefined) nodes += jsonNodeCount(child);
  }
  return nodes;
}

function describeFileLimits(limits: PublishLimits): string {
  const count = limits.maxFiles !== undefined ? `at most ${limits.maxFiles} files` : "";
  const size =
    limits.maxFileBytes !== undefined ? `of at most ${formatBytes(limits.maxFileBytes)} each` : "";
  return [count, size].filter(Boolean).join(" ") || "no more";
}

/** Why a built bundle won't fit what the cloud stated, or null when it will. */
export function overLimits(
  limits: PublishLimits,
  bundle: {
    files: number;
    /** Bytes of every file the cloud stores as it is sent: all but raster images, which it may recompress. */
    storedAsIsBytes: number;
    designNodes: number;
    frozenFiles: number;
    previews: number;
  },
): string | null {
  if (limits.maxFiles !== undefined && bundle.files > limits.maxFiles) {
    return `this publish is ${bundle.files} files — ${bundle.frozenFiles} pages and stylesheets of screens drawn with the app's own components, ${bundle.previews} previews and ${bundle.files - bundle.frozenFiles - bundle.previews} more — and the cloud takes at most ${limits.maxFiles}. Publish fewer boards at once.`;
  }
  if (limits.maxPublishBytes !== undefined && bundle.storedAsIsBytes > limits.maxPublishBytes) {
    return `this publish is ${formatBytes(bundle.storedAsIsBytes)} before its images, over your plan's ${formatBytes(limits.maxPublishBytes)} — publish fewer boards at once, trim assets, or upgrade.`;
  }
  if (limits.maxJsonNodes !== undefined && bundle.designNodes > limits.maxJsonNodes) {
    return `this publish's design.json holds ${bundle.designNodes} values and the cloud reads at most ${limits.maxJsonNodes} — publish fewer boards at once.`;
  }
  return null;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}
