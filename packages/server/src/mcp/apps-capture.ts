import { type CaptureNodeRect, captureScreenshotJpeg } from "@velloo/renderer";
import type { Viewport } from "@velloo/schema";
import { base64Length } from "../fit-image.ts";

/**
 * Claude drops a tool result over ~150k characters and the view never
 * hydrates. The budget leaves room for what travels beside the image.
 * The capture is a JPEG: a screen with photographs measured 2.3M base64
 * characters as a full-size PNG and still 177k at quarter scale, against 370k
 * and 35k as a JPEG at this quality.
 */
export const IMAGE_BASE64_BUDGET = 110_000;
const JPEG_QUALITY = 80;
export const MIN_SCALE = 0.25;

/**
 * A rendered document as a JPEG within `budget` base64 characters, at the
 * largest scale that fits it, or null when it doesn't fit even at
 * {@link MIN_SCALE}: a host drops an oversize result without telling the view,
 * so the caller has to say so instead.
 */
export async function captureWithin(opts: {
  html: string;
  viewport: Viewport;
  fullPage: boolean;
  budget?: number;
  /** Where to start: a thumbnail needs no more than its own size. */
  scale?: number;
}): Promise<{ jpeg: Buffer; scale: number; nodeRects: CaptureNodeRect[] } | null> {
  const { html, viewport, fullPage, budget = IMAGE_BASE64_BUDGET } = opts;
  let scale = opts.scale ?? 1;
  const take = () =>
    captureScreenshotJpeg({
      html,
      viewport,
      fullPage,
      deviceScaleFactor: scale,
      quality: JPEG_QUALITY,
    });
  let capture = await take();
  let size = base64Length(capture.jpeg.byteLength);
  // Image bytes grow roughly with pixel area, so each try scales by the
  // square root of the overshoot; a guess that still lands over gets one
  // more go before the floor.
  for (let tries = 0; size > budget && scale > MIN_SCALE && tries < 3; tries++) {
    scale = Math.max(MIN_SCALE, scale * Math.sqrt(budget / size) * 0.95);
    capture = await take();
    size = base64Length(capture.jpeg.byteLength);
  }
  return size > budget ? null : { jpeg: capture.jpeg, scale, nodeRects: capture.nodeRects };
}
