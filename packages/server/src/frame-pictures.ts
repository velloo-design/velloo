/**
 * Small pictures of screens, for frames on a board zoomed out too far for a
 * live page each. Taken with the headless browser the screenshot tool uses, so
 * a daemon without one has none and the canvas shows its plain stand-in.
 */
import type { Screen, Theme, Viewport } from "@velloo/schema";
import type { MutationContext } from "./mutations/context.ts";

/** A JPEG of `screen` as a frame shows it, or null where none can be taken. */
export type TakePicture = (
  screen: Screen,
  theme: Theme,
  dark: boolean,
  viewport: Viewport,
) => Promise<Buffer | null>;

/** A few hundred frames' worth at tens of kilobytes each. */
const KEEP = 600;
/**
 * Pictures are background work: however many captures the browser pool runs,
 * the agent's screenshots and the frame fitter must not queue behind a
 * zoomed-out board filling in.
 */
const AT_ONCE = 2;
/**
 * How long a screen that couldn't be pictured goes unasked. Long enough that a
 * board of frames doesn't retry it in a burst; short enough that a capture that
 * timed out under load, or a browser installed since, gets another go.
 */
const RETRY_MS = 60_000;

export interface FramePictures {
  picture(
    ctx: MutationContext,
    screen: Screen,
    theme: Theme,
    dark: boolean,
    viewport: Viewport,
  ): Promise<Buffer | null>;
  /**
   * The app's own source, a live extension or the config changed. None of that
   * is in the design folder, so a picture's key can't tell: every screen is
   * pictured again.
   */
  invalidate(): void;
}

/**
 * What a picture shows, as a key: everything a render reads from the folder.
 * Content rather than the canvas's revision counters, which start over with
 * every canvas session.
 */
function pictureKey(
  ctx: MutationContext,
  screen: Screen,
  theme: Theme,
  dark: boolean,
  viewport: Viewport,
): string {
  const f = ctx.folder;
  return Bun.hash(
    JSON.stringify([
      screen,
      theme,
      dark,
      viewport.w,
      viewport.h,
      f.customCss,
      f.config,
      [...f.snippets.values()],
    ]),
  ).toString(36);
}

export function createFramePictures(
  take: TakePicture,
  keep = KEEP,
  retryMs = RETRY_MS,
  now: () => number = Date.now,
): FramePictures {
  /** Oldest first: a Map keeps insertion order, and a hit moves to the end. */
  const kept = new Map<string, Buffer>();
  /** When each screen that couldn't be pictured may be asked about again. */
  const failed = new Map<string, number>();
  const pending = new Map<string, Promise<Buffer | null>>();
  /** In every key, so a picture still being taken when the source changes is never served after. */
  let source = 0;
  let running = 0;
  const queue: (() => void)[] = [];

  const run = async (job: () => Promise<Buffer | null>): Promise<Buffer | null> => {
    if (running >= AT_ONCE) await new Promise<void>((resolve) => queue.push(resolve));
    running++;
    try {
      return await job();
    } finally {
      running--;
      queue.shift()?.();
    }
  };

  return {
    invalidate() {
      source++;
      kept.clear();
      failed.clear();
    },
    picture(ctx, screen, theme, dark, viewport) {
      const key = `${source}:${pictureKey(ctx, screen, theme, dark, viewport)}`;
      const hit = kept.get(key);
      if (hit) {
        kept.delete(key);
        kept.set(key, hit);
        return Promise.resolve(hit);
      }
      // A screen that can't be pictured is left alone for a while: asking
      // again at once would only fail again, a few hundred times.
      const retryAt = failed.get(key);
      if (retryAt !== undefined && now() < retryAt) return Promise.resolve(null);
      const inFlight = pending.get(key);
      if (inFlight) return inFlight;
      const taken = run(() => take(screen, theme, dark, viewport)).then((jpeg) => {
        pending.delete(key);
        if (jpeg === null) {
          failed.set(key, now() + retryMs);
          return null;
        }
        failed.delete(key);
        kept.set(key, jpeg);
        while (kept.size > keep) {
          const oldest = kept.keys().next().value;
          if (oldest === undefined) break;
          kept.delete(oldest);
        }
        return jpeg;
      });
      pending.set(key, taken);
      return taken;
    },
  };
}
