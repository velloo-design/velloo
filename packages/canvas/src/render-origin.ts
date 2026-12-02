/**
 * Where frames load their documents from: the daemon's render origin, a
 * loopback port of its own, so design and repository code running in a frame
 * can't reach into the canvas or call its API (server `render-origin.ts`).
 *
 * Learned once at boot. Until then — and from a server that has no render
 * origin, such as `velloo init`'s, which draws no frames — render URLs stay
 * relative to the canvas.
 */
let origin = "";

/** Ask the daemon for its render origin; resolves either way. */
export async function loadRenderOrigin(): Promise<void> {
  try {
    const res = await fetch("/api/render-origin");
    if (!res.ok) return;
    const body = (await res.json()) as { origin?: unknown };
    if (typeof body.origin === "string" && /^https?:\/\/[^/]+$/.test(body.origin)) {
      origin = body.origin;
    }
  } catch {
    // No render origin: frames load from the canvas's own.
  }
}

/** A root-relative render path, on the render origin. */
export function onRenderOrigin(path: string): string {
  return origin + path;
}

/** The origin the canvas may hand a frame's channel to; "/" is its own. */
export function renderTargetOrigin(): string {
  return origin || "/";
}
