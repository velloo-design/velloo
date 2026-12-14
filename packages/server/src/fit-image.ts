import { captureScreenshotJpeg } from "@velloo/renderer";
import { jpegSize, pngSize } from "./fs.ts";

/**
 * An image made small enough to send inside a tool result. A mood board or a
 * mock runs to several megabytes, and a client with no file system to open it
 * from (Claude Desktop's chat) can only ever see what the result carries.
 */

/** Past this on its longest side a vision model scales an image down itself. */
const MAX_SIDE = 1568;
const MIN_SIDE = 240;
const QUALITY = 82;

export interface FittedImage {
  data: string;
  mimeType: string;
}

/** The size of `bytes` once base64-encoded. */
export const base64Length = (bytes: number): number => Math.ceil(bytes / 3) * 4;

const MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};
export const imageMime = (path: string): string =>
  MIME[path.split(".").pop()?.toLowerCase() ?? ""] ?? "image/png";

/** WebP and GIF references say their size in their own headers; PNG and JPEG in theirs. */
function sizeOf(bytes: Buffer): { width: number; height: number } | null {
  const known = pngSize(bytes) ?? jpegSize(bytes);
  if (known) return known;
  if (bytes.length < 30) return null;
  if (bytes.toString("latin1", 0, 4) === "GIF8") {
    return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  }
  if (bytes.toString("latin1", 8, 12) !== "WEBP") return null;
  const chunk = bytes.toString("latin1", 12, 16);
  if (chunk === "VP8X") {
    return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
  }
  if (chunk === "VP8L") {
    const bits = bytes.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
}

/**
 * `bytes` as they are when they fit `budget` base64 characters and `maxSide`,
 * else a smaller JPEG drawn by the headless browser. Null when no size it can
 * still be read at fits. Throws as a capture does when there is no browser.
 */
export async function fitImage(
  bytes: Buffer,
  mimeType: string,
  budget: number,
  maxSide = Number.POSITIVE_INFINITY,
): Promise<FittedImage | null> {
  const size = sizeOf(bytes);
  const longest = size ? Math.max(size.width, size.height) : 0;
  if (base64Length(bytes.length) <= budget && longest <= maxSide) {
    return { data: bytes.toString("base64"), mimeType };
  }
  if (!size || longest === 0) return null;
  const html = `<!doctype html><style>html,body{margin:0;background:#fff}img{display:block;width:100vw;height:100vh}</style><img src="data:${mimeType};base64,${bytes.toString("base64")}">`;
  let side = Math.min(longest, maxSide, MAX_SIDE);
  for (let tries = 0; tries < 5; tries++) {
    const scale = side / longest;
    const { jpeg } = await captureScreenshotJpeg({
      html,
      viewport: {
        w: Math.max(1, Math.round(size.width * scale)),
        h: Math.max(1, Math.round(size.height * scale)),
      },
      fullPage: false,
      quality: QUALITY,
    });
    const length = base64Length(jpeg.byteLength);
    if (length <= budget) return { data: jpeg.toString("base64"), mimeType: "image/jpeg" };
    if (side <= MIN_SIDE) return null;
    // JPEG bytes grow roughly with pixel area.
    side = Math.max(MIN_SIDE, Math.floor(side * Math.sqrt(budget / length) * 0.95));
  }
  return null;
}
