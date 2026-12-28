import { useSyncExternalStore } from "react";
import { backend } from "./backend.ts";
import { dismissToast, pushToast } from "./toast.ts";

/**
 * Where frames load their documents from: the daemon's render origin, a
 * loopback port of its own, so design and repository code running in a frame
 * can't reach into the canvas or call its API (server `render-origin.ts`).
 *
 * Fails closed. Until the daemon has said where it is — at boot, or while the
 * daemon that answered is gone — there is no render origin, and nothing is
 * loaded in its place: never a render document on the canvas's own origin. The
 * daemon picks a new port every time it starts, so a reconnect asks again, and
 * every frame and channel follows the answer.
 *
 * A host that names its own frame URLs (`backend.frameUrl`, Velloo cloud) has
 * no such origin to learn: its frames are sandboxed into opaque ones.
 */
let origin: string | null = null;
const listeners = new Set<() => void>();

function set(next: string | null): void {
  if (next === origin) return;
  origin = next;
  for (const listener of listeners) listener();
}

const RETRY_FIRST_MS = 250;
const RETRY_MAX_MS = 8_000;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryDelay = RETRY_FIRST_MS;
let inFlight: Promise<boolean> | null = null;

/**
 * After this many refusals in a row, say so: frames that wait forever look
 * exactly like a canvas that is still loading.
 */
const REFUSALS_BEFORE_TOAST = 3;
const TOAST_ID = "render-origin";
let refusals = 0;

/** Why an ask came back without an origin, if the daemon answered at all. */
type Answer = { origin: string } | { refused: string } | { unreachable: true };

async function ask(): Promise<Answer> {
  try {
    // The header is how the daemon tells this page's request from another
    // site's (server `CANVAS_REQUEST_HEADER`); every browser sends it.
    const res = await fetch("/api/render-origin", { headers: { "x-velloo-canvas": "1" } });
    if (!res.ok) return { refused: `the daemon answered ${res.status}` };
    const body = (await res.json()) as { origin?: unknown };
    if (typeof body.origin !== "string" || !/^http:\/\/[^/\s]+$/.test(body.origin)) {
      return { refused: "the daemon's answer named no render origin" };
    }
    return { origin: body.origin };
  } catch {
    // The daemon is down: the canvas's own disconnected state says so.
    return { unreachable: true };
  }
}

function report(answer: Answer): boolean {
  if ("origin" in answer) {
    if (refusals >= REFUSALS_BEFORE_TOAST) dismissToast(TOAST_ID);
    refusals = 0;
    set(answer.origin);
    return true;
  }
  if ("refused" in answer && ++refusals === REFUSALS_BEFORE_TOAST) {
    pushToast({
      kind: "error",
      id: TOAST_ID,
      title: "Frames can't load",
      message: `The canvas couldn't learn where its frames are served from (${answer.refused}). It keeps trying; restarting velloo usually clears it.`,
      ttl: Number.POSITIVE_INFINITY,
      closeButton: true,
    });
  }
  return false;
}

/**
 * Ask the daemon for its render origin, and keep asking — backing off — until
 * it answers. Resolves with whether this attempt did.
 */
export function refreshRenderOrigin(): Promise<boolean> {
  if (backend.frameUrl) return Promise.resolve(true);
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  inFlight ??= ask().then((answer) => {
    inFlight = null;
    const ok = report(answer);
    if (ok) {
      retryDelay = RETRY_FIRST_MS;
    } else {
      retryTimer = setTimeout(() => void refreshRenderOrigin(), retryDelay);
      retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS);
    }
    return ok;
  });
  return inFlight;
}

/** For tests, which have no daemon to ask: also forgets any retry in progress. */
export function setRenderOrigin(next: string | null): void {
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = null;
  retryDelay = RETRY_FIRST_MS;
  inFlight = null;
  refusals = 0;
  set(next);
}

/** An opaque origin has no name, so a message to one can only be addressed to anyone. */
const OPAQUE = "*";

const current = (): string | null => (backend.frameUrl ? OPAQUE : origin);

/** The render origin, re-rendering the caller whenever it changes; null while unknown. */
export function useRenderOrigin(): string | null {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, current);
}

/**
 * A root-relative render path, on the render origin. While there is none it is
 * `about:blank`: an empty document that runs nothing, never a render on the
 * canvas's own origin. Callers that frame a render also read
 * {@link useRenderOrigin}, so they redraw with the real URL once it is known.
 */
export function onRenderOrigin(path: string): string {
  if (backend.frameUrl) return backend.frameUrl(path);
  return origin === null ? "about:blank" : origin + path;
}

/** The origin the canvas may hand a frame's channel to; null while unknown. */
export function renderTargetOrigin(): string | null {
  return current();
}
