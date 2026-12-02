import { useSyncExternalStore } from "react";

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

async function ask(): Promise<boolean> {
  try {
    const res = await fetch("/api/render-origin");
    if (!res.ok) return false;
    const body = (await res.json()) as { origin?: unknown };
    if (typeof body.origin !== "string" || !/^http:\/\/[^/\s]+$/.test(body.origin)) return false;
    set(body.origin);
    return true;
  } catch {
    return false;
  }
}

/**
 * Ask the daemon for its render origin, and keep asking — backing off — until
 * it answers. Resolves with whether this attempt did.
 */
export function refreshRenderOrigin(): Promise<boolean> {
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  inFlight ??= ask().then((ok) => {
    inFlight = null;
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

/** For tests, which have no daemon to ask. */
export function setRenderOrigin(next: string | null): void {
  set(next);
}

/** The render origin, re-rendering the caller whenever it changes; null while unknown. */
export function useRenderOrigin(): string | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => origin,
  );
}

/**
 * A root-relative render path, on the render origin. While there is none it is
 * `about:blank`: an empty document that runs nothing, never a render on the
 * canvas's own origin. Callers that frame a render also read
 * {@link useRenderOrigin}, so they redraw with the real URL once it is known.
 */
export function onRenderOrigin(path: string): string {
  return origin === null ? "about:blank" : origin + path;
}

/** The origin the canvas may hand a frame's channel to; null while unknown. */
export function renderTargetOrigin(): string | null {
  return origin;
}
