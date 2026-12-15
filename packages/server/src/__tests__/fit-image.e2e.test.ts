import { afterAll, describe, expect, test } from "bun:test";
import { closePooledBrowser } from "@velloo/renderer";
import { PNG } from "pngjs";
import { fitImage } from "../fit-image.ts";
import { jpegSize } from "../fs.ts";

/**
 * A mood board or mock shrunk to fit a tool result. Opt-in (needs
 * `velloo browser install`): `VELLOO_E2E=1 bun test`.
 */
const RUN = process.env.VELLOO_E2E === "1";

/** Noise, which no codec compresses: as heavy as an image of its size gets. */
function noise(width: number, height: number): Buffer {
  const png = new PNG({ width, height });
  let seed = 7;
  for (let i = 0; i < png.data.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    png.data[i] = i % 4 === 3 ? 255 : seed >> 16;
  }
  return PNG.sync.write(png);
}

afterAll(() => closePooledBrowser());

describe.skipIf(!RUN)("fitImage", () => {
  test("an image over the budget comes back a smaller JPEG in its own proportions", async () => {
    const png = noise(1024, 1536);
    expect(png.length).toBeGreaterThan(3 * 1024 * 1024);
    const fitted = await fitImage(png, "image/png", 300_000);
    expect(fitted?.mimeType).toBe("image/jpeg");
    expect(fitted?.data.length).toBeLessThanOrEqual(300_000);
    const size = jpegSize(Buffer.from(fitted?.data ?? "", "base64"));
    expect((size?.height ?? 0) / (size?.width ?? 1)).toBeCloseTo(1.5, 1);
  }, 60_000);

  test("a longest side is held to even when the bytes already fit", async () => {
    const fitted = await fitImage(noise(600, 300), "image/png", 10_000_000, 200);
    expect(jpegSize(Buffer.from(fitted?.data ?? "", "base64"))).toEqual({
      width: 200,
      height: 100,
    });
  }, 60_000);

  /** 40×20 each, as a person's reference may be: these say their size in headers of their own. */
  test.each([
    [
      "GIF",
      "image/gif",
      "R0lGODdhKAAUAIEAAMgoKAAAAAAAAAAAACwAAAAAKAAUAEAIMAABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkxQDAgA7",
    ],
    [
      "lossy WebP",
      "image/webp",
      "UklGRkoAAABXRUJQVlA4ID4AAAAwAwCdASooABQAPtFmrFCoJaQipWgBABoJZwDJEA8Kmm4AAP7oOL6qp6/G7/+Ic/rb/uU1pLQh5HadwwAAAA==",
    ],
    ["lossless WebP", "image/webp", "UklGRh4AAABXRUJQVlA4TBEAAAAvJ8AEAAdQlCIXpf+BiOh/AAA="],
    [
      "WebP with transparency",
      "image/webp",
      "UklGRm4AAABXRUJQVlA4WAoAAAAQAAAAJwAAEwAAQUxQSAoAAAABB1DAiAhERP8DVlA4ID4AAAAwAwCdASooABQAPtFmrFCoJaQipWgBABoJZwDJEA8Kmm4AAP7oOL6qp6/G7/+Ic/rb/uU1pLQh5HadwwAAAA==",
    ],
  ])("a %s reference is shrunk in its own proportions", async (_label, mime, data) => {
    const fitted = await fitImage(Buffer.from(data, "base64"), mime, 10_000, 20);
    expect(jpegSize(Buffer.from(fitted?.data ?? "", "base64"))).toEqual({ width: 20, height: 10 });
  });
});

test("an image that fits is sent as it is, with no browser", async () => {
  const png = noise(8, 8);
  expect(await fitImage(png, "image/png", 10_000)).toEqual({
    data: png.toString("base64"),
    mimeType: "image/png",
  });
});
