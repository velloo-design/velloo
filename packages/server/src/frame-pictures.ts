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
/** The browser pool takes three captures at once; leave one for everything else. */
const AT_ONCE = 2;

export interface FramePictures {
  picture(
    ctx: MutationContext,
    screen: Screen,
    theme: Theme,
    dark: boolean,
    viewport: Viewport,
  ): Promise<Buffer | null>;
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
      [...f.snippets.values()],
    ]),
  ).toString(36);
}

export function createFramePictures(take: TakePicture, keep = KEEP): FramePictures {
  /** Oldest first: a Map keeps insertion order, and a hit moves to the end. */
  const kept = new Map<string, Buffer | null>();
  const pending = new Map<string, Promise<Buffer | null>>();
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
    picture(ctx, screen, theme, dark, viewport) {
      const key = pictureKey(ctx, screen, theme, dark, viewport);
      if (kept.has(key)) {
        const hit = kept.get(key) ?? null;
        kept.delete(key);
        kept.set(key, hit);
        return Promise.resolve(hit);
      }
      const inFlight = pending.get(key);
      if (inFlight) return inFlight;
      // A screen that can't be pictured is remembered as such until it
      // changes: asking again would only fail again, a few hundred times.
      const taken = run(() => take(screen, theme, dark, viewport)).then((jpeg) => {
        pending.delete(key);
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
