import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { MigrateCommentThreadsResponse, OwnerAuthorKind } from "@velloo/protocol/comments";
import {
  type CommentAnchor,
  CommentAnchorSchema,
  type CommentAuthor,
  CommentAuthorSchema,
  type CommentMessage,
  type CommentThread,
  CommentThreadSchema,
  type CommentThreadView,
  findSketchbookImage,
  isOffBoardAnchor,
  type OffBoardAnchor,
  type SketchbookFile,
} from "@velloo/schema";
import { z } from "zod";
import type { CanvasCloudAccess, CanvasPublishSlot, CloudAuth } from "./cloud.ts";
import {
  type SharedArrival,
  SharedCommentsClient,
  type SharedRefreshResult,
} from "./cloud-comments.ts";
import type { DesignFolder } from "./design-folder.ts";
import { writeJsonAtomic } from "./fs.ts";
import type { MutationContext } from "./mutations/index.ts";
import { resolveLocator } from "./path.ts";
import { readSketchbooks } from "./sketchbook/sketchbook.ts";

const LocalCommentsFileSchema = z.object({
  version: z.literal(1),
  folderId: z.string().min(1),
  threads: z.array(CommentThreadSchema),
});

interface LocalCommentsFile extends z.infer<typeof LocalCommentsFileSchema> {}

export class CommentStoreError extends Error {
  constructor(
    readonly code: "invalid" | "not-found",
    message: string,
  ) {
    super(message);
  }
}

export interface CreateLocalCommentInput {
  /** Absent exactly when the anchor is a Look or a sketchbook. */
  boardId?: string | undefined;
  body: string;
  anchor?: CommentAnchor | undefined;
  author?: CommentAuthor | undefined;
  /** `shared` authors the thread on the board's published link instead of on disk. */
  scope?: CommentScope | undefined;
}

export interface ReplyToCommentInput {
  body: string;
  author?: CommentAuthor | undefined;
}

type CommentScope = "local" | "shared";
export type CommentScopeFilter = CommentScope | "all";

/** Open threads on one board, split by where they live. */
export interface BoardCommentCounts {
  local: number;
  shared: number;
}

/**
 * Open threads per board. A board with nothing open is absent rather than
 * zeroed, so the canvas can treat a missing key as "no badge".
 */
export function countOpenByBoard(threads: CommentThread[]): Record<string, BoardCommentCounts> {
  const boards: Record<string, BoardCommentCounts> = {};
  for (const thread of threads) {
    if (thread.status !== "open" || thread.boardId === undefined) continue;
    const counts = boards[thread.boardId] ?? { local: 0, shared: 0 };
    counts[thread.scope] += 1;
    boards[thread.boardId] = counts;
  }
  return boards;
}

/**
 * Just enough of the publish runner to find the share link a cloud comment
 * belongs to. Kept structural so the comment store stays testable without a
 * publisher, and so it never learns how publishing actually works.
 */
export interface CloudCommentTargets {
  access(): Promise<CanvasCloudAccess>;
  destinations(): Promise<{ slots: CanvasPublishSlot[] }>;
}

export type CloudCommentAvailability =
  | { available: true; slug: string; url: string }
  /**
   * `expired` is separate from `signed-out` because the way out differs in
   * one word — sign in *again* — and because conflating them is what let a
   * rejected credential look like a working one until the write failed.
   */
  | { available: false; reason: "signed-out" | "expired" | "unpublished" | "unsupported" };

/**
 * The newest published link carrying this board. A board can sit in several
 * links; the most recent publish is the one a reviewer is looking at.
 */
function newestPublishedSlot(
  slots: CanvasPublishSlot[],
  boardId: string,
): CanvasPublishSlot | undefined {
  return slots
    .filter((slot) => slot.latestVersionId !== null && slot.context.boardIds.includes(boardId))
    .sort((left, right) => {
      const leftAt = left.lastPublishedAt ? Date.parse(left.lastPublishedAt) : 0;
      const rightAt = right.lastPublishedAt ? Date.parse(right.lastPublishedAt) : 0;
      return rightAt - leftAt || left.slug.localeCompare(right.slug);
    })[0];
}

const defaultAuthor = (): CommentAuthor => ({ kind: "user" });

/**
 * How a folder-side author presents on a published thread. Only the agent and
 * the person at the canvas can write from here — a `reviewer` reaches a thread
 * through the share link, never through this service.
 */
function ownerAuthorKind(author: CommentAuthor | undefined): OwnerAuthorKind {
  return author?.kind === "agent" ? "agent" : "user";
}

/** A folder's machine-local identity: its cloud id, else a hash of where it is. */
export function folderIdentity(folder: DesignFolder): string {
  return folder.config.folderId ?? Bun.CryptoHasher.hash("sha256", folder.root, "hex");
}

/** Machine-local persistence; never returns a path inside the design folder. */
export function localCommentsPath(folderId: string): string {
  const override = process.env.VELLOO_COMMENTS_PATH;
  if (override) return override;
  const safe = folderId.replace(/[^A-Za-z0-9_-]/g, "_");
  return join(
    process.env.VELLOO_COMMENTS_DIR ?? join(homedir(), ".velloo", "comments"),
    `${safe}.json`,
  );
}

function message(body: string, author: CommentAuthor, now: string): CommentMessage {
  return {
    id: crypto.randomUUID(),
    author: CommentAuthorSchema.parse(author),
    body: body.trim(),
    createdAt: now,
  };
}

/** The event that tells the canvas a thread changed, wherever it is. */
function changed(thread: Pick<CommentThread, "boardId">, scope: CommentScope) {
  return {
    type: "comments-changed" as const,
    ...(thread.boardId !== undefined && { boardId: thread.boardId }),
    scope,
  };
}

/** The sketchbooks the threads point at, read once for a batch of views. */
type SketchbookPlaces = Map<string, SketchbookFile>;

/** Whether the Look, sketchbook, direction and image an off-board anchor names are all still there. */
function offBoardAttached(
  folder: DesignFolder,
  anchor: OffBoardAnchor,
  sketchbooks: SketchbookPlaces,
): boolean {
  if (anchor.kind === "look") {
    if (!folder.themes.has(anchor.look)) return false;
    if (anchor.image === undefined) return true;
    const look = folder.looks.get(anchor.look);
    return (
      look?.images.some((image) => image.path === anchor.image) === true ||
      look?.references.some((ref) => ref.path === anchor.image) === true
    );
  }
  const sketchbook = sketchbooks.get(anchor.sketchbook);
  if (!sketchbook) return false;
  if (
    anchor.direction !== undefined &&
    !sketchbook.directions.some((direction) => direction.id === anchor.direction)
  ) {
    return false;
  }
  if (anchor.image === undefined) return true;
  const found = findSketchbookImage(sketchbook, anchor.image);
  if (found) return anchor.direction === undefined || found.direction.id === anchor.direction;
  return sketchbook.references.some((ref) => ref.path === anchor.image);
}

/** New reviewer comments on one board, as the canvas announces them. */
export interface CommentArrival {
  boardId: string;
  threadIds: string[];
  messageIds: string[];
}

const MAX_PENDING_ARRIVALS = 200;

export class LocalCommentsService {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly pendingArrivals = new Map<string, SharedArrival>();
  private readonly shared?: SharedCommentsClient;

  constructor(
    private readonly ctxFor: () => MutationContext,
    private readonly storePath?: string,
    cloud?: CloudAuth,
    private readonly publish?: CloudCommentTargets,
  ) {
    if (cloud) {
      this.shared = new SharedCommentsClient(
        () => this.ctxFor().folder.config.folderId,
        cloud,
        () => `${this.path()}.shared`,
      );
    }
  }

  /**
   * Whether this board can take a cloud thread right now, and why not when it
   * can't — the canvas turns each refusal into the matching disabled hint.
   */
  async cloudAvailability(boardId: string): Promise<CloudCommentAvailability> {
    if (!this.shared || !this.publish) return { available: false, reason: "unsupported" };
    const access = await this.publish
      .access()
      .catch(() => ({ state: "signed-out" }) as CanvasCloudAccess);
    if (access.state !== "ready") return { available: false, reason: access.state };
    const slots = await this.publish
      .destinations()
      .then((value) => value.slots)
      .catch(() => []);
    const slot = newestPublishedSlot(slots, boardId);
    if (!slot) return { available: false, reason: "unpublished" };
    return { available: true, slug: slot.slug, url: slot.url };
  }

  private async cloudTarget(boardId: string): Promise<{ slug: string; versionId: string }> {
    if (!this.shared || !this.publish) {
      throw new CommentStoreError("invalid", "This canvas cannot write cloud comments.");
    }
    const access = await this.publish
      .access()
      .catch(() => ({ state: "signed-out" }) as CanvasCloudAccess);
    if (access.state !== "ready") {
      throw new CommentStoreError(
        "invalid",
        access.state === "expired"
          ? "Your velloo-cloud session ended — sign in again to write cloud comments."
          : "Sign in to velloo cloud to write cloud comments.",
      );
    }
    const slots = await this.publish
      .destinations()
      .then((value) => value.slots)
      .catch(() => []);
    const slot = newestPublishedSlot(slots, boardId);
    if (!slot?.latestVersionId) {
      throw new CommentStoreError("invalid", "Publish this board before commenting on the cloud.");
    }
    return { slug: slot.slug, versionId: slot.latestVersionId };
  }

  private path(): string {
    return this.storePath ?? localCommentsPath(folderIdentity(this.ctxFor().folder));
  }

  private async read(): Promise<LocalCommentsFile> {
    const folderId = folderIdentity(this.ctxFor().folder);
    try {
      const parsed = LocalCommentsFileSchema.parse(JSON.parse(await readFile(this.path(), "utf8")));
      if (parsed.folderId === folderId) return parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) {
        throw error;
      }
    }
    return { version: 1, folderId, threads: [] };
  }

  private async write(file: LocalCommentsFile): Promise<void> {
    await writeJsonAtomic(this.path(), LocalCommentsFileSchema.parse(file));
  }

  private serialized<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async validatePlace(boardId: string | undefined, anchor?: CommentAnchor): Promise<void> {
    if (!isOffBoardAnchor(anchor)) {
      if (boardId === undefined) throw new CommentStoreError("invalid", "Say which board.");
      this.validateBoardAndAnchor(boardId, anchor);
      return;
    }
    const parsed = CommentAnchorSchema.parse(anchor) as OffBoardAnchor;
    if (boardId !== undefined) {
      throw new CommentStoreError("invalid", `A ${parsed.kind} comment is on no board.`);
    }
    const folder = this.ctxFor().folder;
    if (parsed.kind === "look" && !folder.themes.has(parsed.look)) {
      throw new CommentStoreError("invalid", `No Look named ${parsed.look}.`);
    }
    const sketchbooks = await this.sketchbooksFor([parsed]);
    if (parsed.kind === "sketchbook" && !sketchbooks.has(parsed.sketchbook)) {
      throw new CommentStoreError("invalid", `No sketchbook ${parsed.sketchbook}.`);
    }
    if (!offBoardAttached(folder, parsed, sketchbooks)) {
      const missing =
        parsed.image !== undefined
          ? `image ${parsed.image}`
          : `direction ${parsed.kind === "sketchbook" ? parsed.direction : ""}`;
      throw new CommentStoreError("invalid", `The ${parsed.kind} has no ${missing}.`);
    }
  }

  private async sketchbooksFor(anchors: (CommentAnchor | undefined)[]): Promise<SketchbookPlaces> {
    if (!anchors.some((anchor) => anchor?.kind === "sketchbook")) return new Map();
    const read = await readSketchbooks(this.ctxFor().folder.root);
    return new Map(read.map(({ id, sketchbook }) => [id, sketchbook]));
  }

  private validateBoardAndAnchor(boardId: string, anchor?: CommentAnchor): void {
    const folder = this.ctxFor().folder;
    const board = folder.boards.get(boardId);
    if (!board) throw new CommentStoreError("invalid", `No board named ${boardId}.`);
    if (!anchor) return;
    const parsed = CommentAnchorSchema.parse(anchor);
    if (isOffBoardAnchor(parsed)) return;
    if (parsed.boardId !== boardId) {
      throw new CommentStoreError("invalid", "The anchor belongs to a different board.");
    }
    if (parsed.kind === "board") return;
    const frame = board.frames.find((candidate) => candidate.id === parsed.frameId);
    if (!frame || frame.screen !== parsed.screenId) {
      throw new CommentStoreError("invalid", "The anchor frame is not on this board or screen.");
    }
    if (!folder.screens.has(parsed.screenId)) {
      throw new CommentStoreError("invalid", `No screen named ${parsed.screenId}.`);
    }
  }

  private async view(thread: CommentThread): Promise<CommentThreadView> {
    const [viewed] = await this.views([thread]);
    return viewed as CommentThreadView;
  }

  private async views(threads: CommentThread[]): Promise<CommentThreadView[]> {
    const sketchbooks = await this.sketchbooksFor(threads.map((thread) => thread.anchor));
    return threads.map((thread) => this.viewWith(thread, sketchbooks));
  }

  private viewWith(thread: CommentThread, sketchbooks: SketchbookPlaces): CommentThreadView {
    const viewed = this.anchoredView(thread, sketchbooks);
    if (thread.scope !== "shared" || !this.shared) return viewed;
    const branch = this.shared.branchOf(thread);
    return {
      ...viewed,
      ...(branch && { branch }),
      ...(!this.shared.canManage(thread) && { manage: false as const }),
    };
  }

  /** Move open cloud threads onto another of this folder's links. */
  async migrate(threadIds: string[], toSlug: string): Promise<MigrateCommentThreadsResponse> {
    if (!this.shared) throw new CommentStoreError("invalid", "Cloud comments aren't available.");
    const result = await this.shared.migrate(threadIds, toSlug);
    await this.refreshShared();
    return result;
  }

  private anchoredView(thread: CommentThread, sketchbooks: SketchbookPlaces): CommentThreadView {
    const anchor = thread.anchor;
    if (!anchor || anchor.kind === "board") return { ...thread, anchorState: { status: "board" } };
    const folder = this.ctxFor().folder;
    if (isOffBoardAnchor(anchor)) {
      return {
        ...thread,
        anchorState: {
          status: offBoardAttached(folder, anchor, sketchbooks) ? "off-board" : "stale",
        },
      };
    }
    const board = thread.boardId !== undefined ? folder.boards.get(thread.boardId) : undefined;
    const frame = board?.frames.find((candidate) => candidate.id === anchor.frameId);
    const screen = folder.screens.get(anchor.screenId);
    if (!board || !frame || frame.screen !== anchor.screenId || !screen) {
      return { ...thread, anchorState: { status: "stale" } };
    }
    const resolvedPath = resolveLocator(screen.tree, anchor.locator);
    return resolvedPath
      ? { ...thread, anchorState: { status: "attached", resolvedPath } }
      : { ...thread, anchorState: { status: "stale" } };
  }

  /**
   * Every read pulls the feed, and a pull that finds something new says so
   * like the sync loop does — otherwise the cache would move under the
   * canvas's board badges without anything telling them to recount.
   */
  private async sharedThreads(): Promise<CommentThread[]> {
    return (await this.refreshShared())?.threads ?? [];
  }

  async refreshShared(): Promise<SharedRefreshResult | undefined> {
    const result = await this.shared?.refresh();
    if (result?.changed) {
      for (const boardId of result.boardIds) {
        this.ctxFor().broadcast({ type: "comments-changed", boardId, scope: "shared" });
      }
      if (result.offBoard) this.ctxFor().broadcast({ type: "comments-changed", scope: "shared" });
    }
    if (result?.arrivals.length) this.announce(result.arrivals);
    return result;
  }

  /**
   * Reviewer comments the canvas hasn't acknowledged, by board. They outlive a
   * closed tab — the sync keeps pulling every few minutes with no canvas open —
   * so a tab that opens later still hears about them, once.
   */
  arrivals(): CommentArrival[] {
    const byBoard = new Map<string, CommentArrival>();
    for (const arrival of this.pendingArrivals.values()) {
      const entry = byBoard.get(arrival.boardId) ?? {
        boardId: arrival.boardId,
        threadIds: [],
        messageIds: [],
      };
      if (!entry.threadIds.includes(arrival.threadId)) entry.threadIds.push(arrival.threadId);
      entry.messageIds.push(arrival.messageId);
      byBoard.set(arrival.boardId, entry);
    }
    return [...byBoard.values()];
  }

  /** The canvas showed these (added them to the agent, or dismissed them): never again. */
  acknowledgeArrivals(messageIds: string[]): void {
    for (const id of messageIds) this.pendingArrivals.delete(id);
  }

  private announce(arrivals: SharedArrival[]): void {
    for (const arrival of arrivals) this.pendingArrivals.set(arrival.messageId, arrival);
    while (this.pendingArrivals.size > MAX_PENDING_ARRIVALS) {
      const oldest = this.pendingArrivals.keys().next().value;
      if (oldest === undefined) break;
      this.pendingArrivals.delete(oldest);
    }
    const fresh = new Set(arrivals.map((a) => a.messageId));
    for (const entry of this.arrivals()) {
      const messageIds = entry.messageIds.filter((id) => fresh.has(id));
      if (messageIds.length === 0) continue;
      this.ctxFor().broadcast({
        type: "comments-arrived",
        boardId: entry.boardId,
        threadIds: entry.threadIds,
        messageIds,
      });
    }
  }

  async list(
    boardId: string,
    status: "open" | "resolved" | "all" = "open",
    scope: CommentScopeFilter = "all",
  ): Promise<CommentThreadView[]> {
    if (!this.ctxFor().folder.boards.has(boardId)) {
      throw new CommentStoreError("invalid", `No board named ${boardId}.`);
    }
    const [file, shared] = await Promise.all([this.read(), this.sharedThreads()]);
    return this.views(
      [...file.threads, ...shared]
        .filter(
          (thread) =>
            thread.boardId === boardId &&
            (status === "all" || thread.status === status) &&
            (scope === "all" || thread.scope === scope),
        )
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    );
  }

  /** The threads on Looks and sketchbooks, which are on no board. */
  async listOffBoard(
    status: "open" | "resolved" | "all" = "open",
    scope: CommentScopeFilter = "all",
  ): Promise<CommentThreadView[]> {
    return (await this.listAll(status, scope)).filter((thread) => isOffBoardAnchor(thread.anchor));
  }

  async listAll(
    status: "open" | "resolved" | "all" = "open",
    scope: CommentScopeFilter = "all",
  ): Promise<CommentThreadView[]> {
    const [file, shared] = await Promise.all([this.read(), this.sharedThreads()]);
    return this.views(
      [...file.threads, ...shared]
        .filter(
          (thread) =>
            (status === "all" || thread.status === status) &&
            (scope === "all" || thread.scope === scope),
        )
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    );
  }

  /**
   * Threads as this machine last saw them, without pulling the shared feed:
   * for a reader that asks every few seconds, where `listAll`'s pull would
   * be a cloud request per poll. The sync loop keeps the cache current.
   */
  async listCached(status: "open" | "resolved" | "all" = "open"): Promise<CommentThreadView[]> {
    const [file, shared] = await Promise.all([this.read(), this.shared?.cached() ?? []]);
    return this.views(
      [...file.threads, ...shared].filter((thread) => status === "all" || thread.status === status),
    );
  }

  /**
   * Open-thread counts for every board. Cloud threads come from the cached
   * feed, not a fresh pull: the badges must work offline, and the sync loop
   * already announces a change to that cache with `comments-changed`.
   */
  async summary(): Promise<Record<string, BoardCommentCounts>> {
    const [file, shared] = await Promise.all([this.read(), this.shared?.cached() ?? []]);
    return countOpenByBoard([...file.threads, ...shared]);
  }

  countOpenSync(): number {
    const shared =
      this.shared?.cachedSync().filter((thread) => thread.status === "open").length ?? 0;
    try {
      const parsed = LocalCommentsFileSchema.parse(JSON.parse(readFileSync(this.path(), "utf8")));
      const local =
        parsed.folderId === folderIdentity(this.ctxFor().folder)
          ? parsed.threads.filter((thread) => thread.status === "open").length
          : 0;
      return local + shared;
    } catch {
      return shared;
    }
  }

  async get(id: string): Promise<CommentThreadView> {
    const thread = (await this.read()).threads.find((candidate) => candidate.id === id);
    if (thread) return this.view(thread);
    const shared = await this.shared?.get(id);
    if (shared) return this.view(shared);
    throw new CommentStoreError("not-found", "No such comment thread.");
  }

  create(input: CreateLocalCommentInput): Promise<CommentThreadView> {
    return this.serialized(async () => {
      await this.validatePlace(input.boardId, input.anchor);
      const body = input.body.trim();
      if (!body) throw new CommentStoreError("invalid", "Comment body is required.");
      const author = CommentAuthorSchema.parse(input.author ?? defaultAuthor());
      if (input.scope === "shared") {
        return this.view(
          await this.createShared(input.boardId, body, input.anchor, ownerAuthorKind(author)),
        );
      }
      const now = new Date().toISOString();
      const file = await this.read();
      const thread = CommentThreadSchema.parse({
        id: crypto.randomUUID(),
        scope: "local",
        folderId: file.folderId,
        ...(input.boardId !== undefined && { boardId: input.boardId }),
        ...(input.anchor ? { anchor: input.anchor } : {}),
        origin: { kind: "local" },
        status: "open",
        messages: [message(body, author, now)],
        createdAt: now,
        updatedAt: now,
      });
      file.threads.push(thread);
      await this.write(file);
      this.ctxFor().broadcast(changed(thread, "local"));
      return this.view(thread);
    });
  }

  reply(id: string, input: ReplyToCommentInput): Promise<CommentThreadView> {
    return this.serialized(async () => {
      const body = input.body.trim();
      if (!body) throw new CommentStoreError("invalid", "Reply body is required.");
      const file = await this.read();
      const index = file.threads.findIndex((candidate) => candidate.id === id);
      if (index < 0) {
        if (!this.shared) throw new CommentStoreError("not-found", "No such comment thread.");
        try {
          const next = await this.shared.reply(id, body, ownerAuthorKind(input.author));
          this.ctxFor().broadcast(changed(next, "shared"));
          return this.view(next);
        } catch (error) {
          throw new CommentStoreError(
            "invalid",
            error instanceof Error ? error.message : String(error),
          );
        }
      }
      const current = file.threads[index] as CommentThread;
      const now = new Date().toISOString();
      const next = CommentThreadSchema.parse({
        ...current,
        messages: [...current.messages, message(body, input.author ?? defaultAuthor(), now)],
        updatedAt: now,
      });
      file.threads[index] = next;
      await this.write(file);
      this.ctxFor().broadcast(changed(next, "local"));
      return this.view(next);
    });
  }

  setResolved(id: string, resolved: boolean): Promise<CommentThreadView> {
    return this.serialized(async () => {
      const file = await this.read();
      const index = file.threads.findIndex((candidate) => candidate.id === id);
      if (index < 0) {
        if (!this.shared) throw new CommentStoreError("not-found", "No such comment thread.");
        try {
          const next = await this.shared.setResolved(id, resolved);
          this.ctxFor().broadcast(changed(next, "shared"));
          return this.view(next);
        } catch (error) {
          throw new CommentStoreError(
            "invalid",
            error instanceof Error ? error.message : String(error),
          );
        }
      }
      const current = file.threads[index] as CommentThread;
      const now = new Date().toISOString();
      const next = CommentThreadSchema.parse({
        ...current,
        status: resolved ? "resolved" : "open",
        updatedAt: now,
        ...(resolved ? { resolvedAt: now } : { resolvedAt: undefined }),
      });
      file.threads[index] = next;
      await this.write(file);
      this.ctxFor().broadcast(changed(next, "local"));
      return this.view(next);
    });
  }

  private async createShared(
    boardId: string | undefined,
    body: string,
    anchor: CommentAnchor | undefined,
    authorKind: OwnerAuthorKind,
  ): Promise<CommentThread> {
    const shared = this.shared;
    if (!shared) throw new CommentStoreError("invalid", "This canvas cannot write cloud comments.");
    // A share link knows which boards it carries, not which Looks or
    // sketchbooks, so there is no link to put one of these on from here; a
    // reviewer starts them from the share.
    if (boardId === undefined) {
      throw new CommentStoreError(
        "invalid",
        "A comment on a Look or a sketchbook stays local; reviewers comment on them in the share.",
      );
    }
    const target = await this.cloudTarget(boardId);
    const thread = await shared
      .create(target.slug, {
        versionId: target.versionId,
        boardId,
        ...(anchor ? { anchor } : {}),
        body,
        authorKind,
      })
      .catch((error: unknown) => {
        throw new CommentStoreError(
          "invalid",
          error instanceof Error ? error.message : String(error),
        );
      });
    this.ctxFor().broadcast({ type: "comments-changed", boardId, scope: "shared" });
    return thread;
  }

  /**
   * Move a local thread onto the board's published link. The conversation is
   * replayed message by message so nothing is lost, then the local copy goes:
   * a thread lives in exactly one place. Each replayed message keeps its own
   * voice, so an exchange between the designer and their agent still reads as
   * one on the other side. What it cannot keep is when each was written —
   * replay stamps the cloud's clock.
   */
  promoteToShared(id: string): Promise<CommentThreadView> {
    return this.serialized(async () => {
      const shared = this.shared;
      if (!shared) {
        throw new CommentStoreError("invalid", "This canvas cannot write cloud comments.");
      }
      const file = await this.read();
      const index = file.threads.findIndex((candidate) => candidate.id === id);
      if (index < 0) {
        if (await this.shared?.get(id)) {
          throw new CommentStoreError("invalid", "This thread is already a cloud thread.");
        }
        throw new CommentStoreError("not-found", "No such comment thread.");
      }
      const local = file.threads[index] as CommentThread;
      if (local.boardId === undefined) {
        throw new CommentStoreError(
          "invalid",
          "A comment on a Look or a sketchbook stays local; reviewers comment on them in the share.",
        );
      }
      const [first, ...rest] = local.messages;
      if (!first) throw new CommentStoreError("invalid", "That thread has no messages to move.");
      let promoted = await this.createShared(
        local.boardId,
        first.body,
        local.anchor,
        ownerAuthorKind(first.author),
      );
      try {
        for (const message of rest) {
          promoted = await shared.reply(promoted.id, message.body, ownerAuthorKind(message.author));
        }
        if (local.status === "resolved") {
          promoted = await shared.setResolved(promoted.id, true);
        }
      } catch (error) {
        throw new CommentStoreError(
          "invalid",
          `The thread moved to the cloud but its replies did not: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      // Re-read: the cloud round-trips above ran outside this file's snapshot.
      const latest = await this.read();
      latest.threads = latest.threads.filter((candidate) => candidate.id !== id);
      await this.write(latest);
      this.ctxFor().broadcast(changed(local, "local"));
      return this.view(promoted);
    });
  }

  /**
   * Take one message back.
   *
   * A folder-local thread is a file on this machine that only the person here
   * and their agent ever read, so a retraction there is just editing your own
   * notes: the message goes, and nothing marks the gap. A cloud thread has
   * been read by other people who may have answered it, and erasing a turn
   * from under them would rewrite a conversation they took part in — so the
   * cloud keeps the row as a tombstone and drops only the words. It also
   * holds the identity the owner check needs, which the local file doesn't.
   */
  deleteMessage(id: string, messageId: string): Promise<CommentThreadView> {
    return this.serialized(async () => {
      const file = await this.read();
      const index = file.threads.findIndex((candidate) => candidate.id === id);
      if (index < 0) {
        if (!this.shared) throw new CommentStoreError("not-found", "No such comment thread.");
        try {
          const next = await this.shared.deleteMessage(id, messageId);
          this.ctxFor().broadcast(changed(next, "shared"));
          return this.view(next);
        } catch (error) {
          throw new CommentStoreError(
            "invalid",
            error instanceof Error ? error.message : String(error),
          );
        }
      }
      const current = file.threads[index] as CommentThread;
      const remaining = current.messages.filter((candidate) => candidate.id !== messageId);
      if (remaining.length === current.messages.length) {
        throw new CommentStoreError("not-found", "No such comment.");
      }
      if (remaining.length === 0) {
        throw new CommentStoreError(
          "invalid",
          "That is the thread's only comment — delete the thread instead.",
        );
      }
      const next = CommentThreadSchema.parse({
        ...current,
        messages: remaining,
        updatedAt: new Date().toISOString(),
      });
      file.threads[index] = next;
      await this.write(file);
      this.ctxFor().broadcast(changed(next, "local"));
      return this.view(next);
    });
  }

  delete(id: string): Promise<{ removedId: string; boardId?: string }> {
    return this.serialized(async () => {
      const file = await this.read();
      const index = file.threads.findIndex((candidate) => candidate.id === id);
      if (index < 0) {
        if (!this.shared || !(await this.shared.get(id))) {
          throw new CommentStoreError("not-found", "No such comment thread.");
        }
        try {
          const removed = await this.shared.delete(id);
          this.ctxFor().broadcast(changed(removed, "shared"));
          return removed;
        } catch (error) {
          throw new CommentStoreError(
            "invalid",
            error instanceof Error ? error.message : String(error),
          );
        }
      }
      const [removed] = file.threads.splice(index, 1);
      if (!removed) throw new CommentStoreError("not-found", "No such comment thread.");
      await this.write(file);
      this.ctxFor().broadcast(changed(removed, "local"));
      return {
        removedId: id,
        ...(removed.boardId !== undefined && { boardId: removed.boardId }),
      };
    });
  }

  /**
   * A Look is named by its theme, so renaming the theme moves its threads
   * with it. Only the local ones: a cloud thread names the Look as the
   * published version it was written on knows it.
   */
  renameLook(from: string, to: string): Promise<void> {
    return this.serialized(async () => {
      const file = await this.read();
      let moved = false;
      file.threads = file.threads.map((thread) => {
        if (thread.anchor?.kind !== "look" || thread.anchor.look !== from) return thread;
        moved = true;
        return { ...thread, anchor: { ...thread.anchor, look: to } };
      });
      if (!moved) return;
      await this.write(file);
      this.ctxFor().broadcast({ type: "comments-changed", scope: "local" });
    });
  }
}
