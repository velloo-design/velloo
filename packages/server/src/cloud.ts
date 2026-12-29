import type { BoardLimit, CloudAccount, CloudTeam, FreePlan, InitOffer } from "@velloo/protocol";
import type { ComponentProvider } from "@velloo/provider";
import type { DesignFolder } from "./design-folder.ts";

/**
 * Credentials for the optional, opt-in calls velloo makes to velloo-cloud.
 *
 * The server package reads no credentials itself — the CLI (`velloo run`)
 * resolves them from `~/.velloo/credentials.json` and threads them in. Generic
 * on purpose: `send_feedback` uses it today, and `pull_comments` (cloud.md §2)
 * will reuse the same shape — so do NOT name it after feedback.
 */
export interface CloudAuth {
  /** velloo-cloud base URL, already normalized (no trailing slash). */
  url: string;
  /** `vlk_` CLI token, absent when the user is logged out. */
  token?: string | undefined;
  /**
   * Re-read the token from wherever the embedder keeps it. The CLI resolves
   * credentials once at daemon boot, so without this a user who signs in
   * mid-session stays logged out to every cloud call until they restart the
   * server — which is exactly the flow a metered feature provokes (hit the
   * paywall, sign in, retry). `CanvasAuth` already re-reads live; this closes
   * the same gap for the MCP-side callers. Absent ⇒ fall back to `token`.
   */
  resolveToken?: () => Promise<string | undefined>;
}

/**
 * The token to send right now: live when the embedder can re-read it, else the
 * one captured at boot. Every cloud call goes through this rather than reading
 * `cloud.token` directly.
 */
export async function currentToken(cloud: CloudAuth): Promise<string | undefined> {
  if (cloud.resolveToken) {
    try {
      return (await cloud.resolveToken()) ?? cloud.token;
    } catch {
      // A credentials file that's mid-write or unreadable must not break a call
      // that the boot-time token could still serve.
      return cloud.token;
    }
  }
  return cloud.token;
}

/**
 * Who the canvas is signed in as. Exactly what `GET /v1/me` answers, so it is
 * that response's schema rather than a third hand-copy of the same fields.
 */
export type CanvasAccount = CloudAccount;

/**
 * A sign-in the canvas started. The OAuth device flow needs the user to type a
 * code in a browser, so it can't complete inside one request: `pending` carries
 * what to show them, and `error` holds why the last attempt ended (expired
 * code, cloud unreachable) until the next one starts.
 */
export type CanvasLogin =
  | { state: "idle" }
  | { state: "pending"; userCode: string; verificationUrl: string; expiresAt: string }
  | { state: "error"; message: string };

export interface CanvasAuthStatus {
  loggedIn: boolean;
  /** The velloo-cloud this daemon signs into — an account is scoped to one. */
  cloudUrl?: string;
  /**
   * User-facing home advertised by that cloud (`GET /v1/auth/config`), falling
   * back to the API origin when the cloud doesn't name one.
   */
  appUrl?: string;
  /** What a free account includes, from the same config; absent from an older cloud. */
  freePlan?: FreePlan;
  /** What the cloud is promoting to people without an account, when it is. */
  initOffer?: InitOffer;
  account?: CanvasAccount;
  /**
   * The cloud's verdict on the stored token: true = accepted, false = rejected
   * (revoked or expired, so the canvas offers a fresh sign-in), null = not
   * asked yet or the cloud is unreachable, where the local credential stands.
   */
  verified: boolean | null;
  login: CanvasLogin;
}

/**
 * Live login state, sign-in, and sign-out for the canvas's account menu. The
 * server reads no credentials itself — the CLI (which owns `~/.velloo`)
 * implements this and the `/api/auth` routes call it, so the menu reflects
 * signing in or out without a restart. Omitted ⇒ the canvas reports "logged
 * out" and offers no sign-in.
 */
export interface CanvasAuth {
  /** Current login state, read live (e.g. from `~/.velloo`). */
  status(): Promise<CanvasAuthStatus>;
  /**
   * Start the device flow, resolving once there's a code to show — the flow
   * itself continues in the background, so the canvas polls `status()` for the
   * outcome. Calling it while one is pending returns that pending sign-in.
   */
  beginLogin(): Promise<CanvasAuthStatus>;
  /** Abandon a pending sign-in. */
  cancelLogin(): Promise<void>;
  /** Log out — remove the saved credential for this cloud. */
  logout(): Promise<void>;
}

/** What `/api/auth/status` reports with no CLI controller behind it. */
export const LOGGED_OUT: CanvasAuthStatus = {
  loggedIn: false,
  verified: null,
  login: { state: "idle" },
};

/**
 * The render inputs a publish needs. The daemon already holds all of them —
 * the loaded folder, its resolved providers, and a warm Tailwind JIT — so it
 * lends them to the publisher rather than making it reload the folder and
 * recompile styles from scratch.
 */
export interface PublishHost {
  folder: DesignFolder;
  providers: Record<string, ComponentProvider>;
  defaultProvider: ComponentProvider;
  /** Compiled Tailwind for the whole folder — the cloud serves it as-is. */
  snapshotCss(): Promise<string>;
}

export interface CanvasPublishSlot {
  slug: string;
  url: string;
  title: string;
  teamId: string | null;
  /** What the link asks of a visitor now, which an update starts from. */
  visibility?: "public" | "private";
  passwordProtected?: boolean;
  latestVersionId: string | null;
  lastPublishedAt: string | null;
  context: {
    boardIds: string[];
    contextKnown: boolean;
    repo: string | null;
    branch: string | null;
  };
}

/**
 * Whether the daemon can act as an account right now.
 *
 * Not a boolean, because "no credential" and "a credential the cloud rejected"
 * need different words in front of the user — and because the difference used
 * to be invisible: `ready()` answered "a credential exists", so a revoked token
 * passed every gate and failed later as a raw 401 from whatever call happened
 * to go first. The verdict comes from the same `GET /v1/me` the account menu
 * reads, so the two can never disagree.
 */
export type CanvasCloudAccess =
  | { state: "ready" }
  /** Nothing stored for this cloud. */
  | { state: "signed-out" }
  /** A credential exists, but the cloud rejected it — revoked or expired. */
  | { state: "expired" };

/**
 * A cloud call that failed because the account is unusable, thrown across an
 * RPC surface whose contract is a rejected promise ({@link CanvasPublish}).
 *
 * A marker field rather than an `Error` subclass: the thrower is the CLI and
 * the catcher is the server, so an `instanceof` would depend on both resolving
 * the same module instance. The routes turn this back into structured JSON,
 * which is what lets the canvas offer a sign-in instead of printing a status.
 */
export interface SignInRequired {
  readonly signInRequired: "signed-out" | "expired";
}

export function signInRequired(
  access: "signed-out" | "expired",
  message: string,
): Error & SignInRequired {
  return Object.assign(new Error(message), { signInRequired: access } as const);
}

/** The access state behind a rejection, or null when it was something else. */
export function asSignInRequired(error: unknown): "signed-out" | "expired" | null {
  if (!error || typeof error !== "object") return null;
  const marker = (error as Partial<SignInRequired>).signInRequired;
  return marker === "signed-out" || marker === "expired" ? marker : null;
}

/**
 * A publish the cloud refused because the plan already has as many boards
 * published as it allows.
 *
 * Marked the same way {@link SignInRequired} is, and for the same reason: it
 * is the other failure the user can clear on their own, so the canvas needs to
 * recognize it rather than print it. Carrying the numbers lets it offer the
 * published-board list instead of a "Back" button.
 */
export interface BoardLimitReached {
  readonly boardLimit: BoardLimit;
}

export function boardLimitReached(limit: BoardLimit, message: string): Error & BoardLimitReached {
  return Object.assign(new Error(message), { boardLimit: limit } as const);
}

/** The plan cap behind a rejection, or null when it was something else. */
export function asBoardLimit(error: unknown): BoardLimit | null {
  if (!error || typeof error !== "object") return null;
  const marker = (error as Partial<BoardLimitReached>).boardLimit;
  if (!marker || typeof marker.tier !== "string" || typeof marker.limit !== "number") return null;
  return { tier: marker.tier, limit: marker.limit };
}

/**
 * A publish refused because a share would show an empty frame for one of the
 * app's components. Marked like the two above: the design's agent can clear it.
 */
export function componentsNotRendered(message: string): Error {
  return Object.assign(new Error(message), { componentsNotRendered: true } as const);
}

export function isComponentsNotRendered(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as { componentsNotRendered?: unknown }).componentsNotRendered === true
  );
}

export interface CanvasPublishDestinations {
  effectiveTeamId: string | null;
  provenance: { repo: string | null; branch: string | null };
  slots: CanvasPublishSlot[];
}

export interface CanvasPublishRequest {
  /** Board ids to publish; empty = every board in the folder. */
  boardIds: string[];
  title?: string | undefined;
  visibility: "public" | "private";
  /**
   * Password-protect the link. Independent of visibility — anyone who has the
   * password can view. Sent straight through to the cloud, never persisted.
   */
  password?: string | undefined;
  destination: { mode: "new" } | { mode: "update"; slug: string; expectedVersionId: string | null };
  /**
   * Open cloud threads on the boards' other links to move onto this one once
   * it is published. Handled by the daemon after the publish, never sent with it.
   */
  migrateThreadIds?: string[] | undefined;
  /**
   * The organization team to publish into. Needed when the account can
   * publish to more than one — the cloud refuses to pick for it.
   */
  teamId?: string | undefined;
  /**
   * Private to the publish's team rather than the whole organization — the
   * link is created private with that team as its audience, as `velloo
   * publish --team-only` does.
   */
  teamOnly?: boolean | undefined;
  /**
   * Let people outside the organization comment (public or password links).
   * Absent: off for a new link, unchanged for an existing one.
   */
  publicComments?: boolean | undefined;
}

/** A step the publish reached, for the canvas's progress line. */
export interface CanvasPublishProgress {
  step: string;
  message: string;
  /** Screenshot progress, when the capture pass is what's running. */
  capture?: { done: number; total: number };
}

export interface CanvasPublishResult {
  /** The share URL — the same one every time, and never carrying a secret. */
  shareUrl: string;
  /** The link's cloud id, which its guests are managed by. */
  slug: string;
  /** What the link asks of a visitor, so the dialog can say it back. */
  visibility: "public" | "private";
  passwordProtected: boolean;
  /** Whether people outside the account's organization may comment; absent when the cloud didn't say. */
  publicComments?: boolean | undefined;
  /** Set for a team-only link: the team it is private to. */
  onlyTeam?: string | undefined;
  files: number;
  bytes: number;
  screenshots: number;
  /** Threads moved onto this link from the boards' other links. */
  migratedComments?: number | undefined;
  boards: number;
  screens: number;
  /** True when this created the link rather than updating the folder's. */
  created: boolean;
  tier?: string | undefined;
  history?: { retained: boolean; versions: number; pruned: number };
}

/**
 * A link this account has already published. The projection of `GET /v1/links`
 * the canvas shows: enough to recognize a board and reach it, plus whether
 * this account may take it down (a teammate's link is visible but not
 * manageable).
 */
export interface CanvasPublishedBoard {
  slug: string;
  title: string;
  url: string;
  visibility: "public" | "private";
  passwordProtected: boolean;
  canManage: boolean;
  lastPublishedAt: string | null;
  /** How many guests it is shared with, when the cloud says. */
  guestCount?: number | undefined;
  /** For a team-only link, the team it is limited to. */
  onlyTeam?: string | undefined;
}

/** Someone outside the organization a board is shared with by email. */
export interface CanvasGuest {
  id: string;
  name: string | null;
  email?: string | undefined;
  createdAt: string;
  lastSeenAt: string | null;
  linkExpiresAt: string | null;
}

/**
 * What inviting (or re-inviting) a guest did. `guestUrl` is there only when
 * the cloud couldn't email it, so the canvas can offer it to copy instead.
 */
export interface CanvasGuestInvite {
  guest: CanvasGuest;
  emailed: boolean;
  /** Why it wasn't emailed, in the cloud's words. */
  reason?: string | undefined;
  guestUrl?: string | undefined;
}

/**
 * A published board's guests, for the board's managers. Each call names the
 * link by slug; the cloud refuses anyone who doesn't manage it, and plans
 * without guests.
 */
export interface CanvasGuests {
  list(slug: string): Promise<CanvasGuest[]>;
  invite(
    slug: string,
    guest: { email: string; name?: string | undefined },
  ): Promise<CanvasGuestInvite>;
  /** Email a fresh personal link; the previous one stops working. */
  resend(slug: string, guestId: string): Promise<CanvasGuestInvite>;
  /** A fresh personal link to copy, not emailed; the previous one stops working. */
  link(slug: string, guestId: string): Promise<string>;
  remove(slug: string, guestId: string): Promise<void>;
}

/**
 * Publishing to velloo-cloud on the canvas's behalf. Like {@link CanvasAuth}
 * this is implemented by the CLI, which owns both the credential store and the
 * cloud transport — the server contributes the render pipeline and the
 * one-at-a-time run state, and never learns a token.
 */
export interface CanvasPublish {
  /**
   * The teams of the account's one organization it may publish into, so a
   * picker can offer them. Empty for an account with no organization (that
   * publish is personal) and for one that can't publish (a reviewer). With
   * more than one, a publish must name its team.
   */
  teams(): Promise<CloudTeam[]>;
  /**
   * Why this account can't publish at all — a reviewer, or a non-owner on a
   * lapsed plan — in words the dialog can show before anyone fills in a form
   * and waits through a capture only to be refused. Null when it can publish,
   * or when that can't be told up front (the cloud still has the last word).
   */
  blocked?(): Promise<string | null>;
  /** Existing link slots plus this folder's best-effort Git provenance. */
  destinations(host: PublishHost): Promise<CanvasPublishDestinations>;
  /**
   * Whether the account is usable — the canvas offers a sign-in when it isn't,
   * rather than letting the first cloud call fail with a status code.
   */
  access(): Promise<CanvasCloudAccess>;
  /**
   * Every link this account has published, newest first — not just this
   * folder's. What the plan's board cap counts is the account's links, so the
   * list that explains the cap has to be the same one.
   */
  published(): Promise<CanvasPublishedBoard[]>;
  /** Take a published link down, freeing the slot it holds. */
  unpublish(slug: string): Promise<void>;
  guests: CanvasGuests;
  run(
    host: PublishHost,
    request: CanvasPublishRequest,
    onProgress: (progress: CanvasPublishProgress) => void,
    onWarning: (message: string) => void,
  ): Promise<CanvasPublishResult>;
}

const LOOPBACK_CLOUD_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** A cloud on this machine (local development), where generations run longer. */
export function isLoopbackCloudUrl(cloudUrl: string): boolean {
  try {
    return LOOPBACK_CLOUD_HOSTS.has(new URL(cloudUrl).hostname);
  } catch {
    return false;
  }
}

/**
 * A cloud URL is safe to send the `vlk_` bearer to only over HTTPS, or over
 * plain HTTP to a loopback host (local dev). Mirrors the CLI's guard.
 */
export function isSecureCloudUrl(cloudUrl: string): boolean {
  try {
    const u = new URL(cloudUrl);
    if (u.protocol === "https:") return true;
    return u.protocol === "http:" && LOOPBACK_CLOUD_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}
