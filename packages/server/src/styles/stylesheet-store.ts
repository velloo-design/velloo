import { createHash } from "node:crypto";

/**
 * How many compiled stylesheets stay servable. A frame's document names the
 * one it was rendered with, and keeps asking for it on every reload of the
 * same src, so the recent builds have to outlive a rebuild or two; each is a
 * few hundred kilobytes.
 */
const KEEP = 32;

/** The file name a stylesheet is served under: its content hash. */
const FILE = /^([0-9a-f]{20})\.css$/;

/**
 * The compiled Tailwind stylesheet, served by content address instead of
 * inlined. Every frame on a board rendered with the same build names the same
 * URL, so the browser downloads and parses it once and shares the parsed
 * sheet across documents — inlined, a board of a hundred frames parsed a
 * hundred copies of a quarter of a megabyte.
 */
export class StylesheetStore {
  private readonly sheets = new Map<string, string>();
  private lastCss: string | null = null;
  private lastFile = "";

  /** Keep `css` servable and return the file name it is served under. */
  put(css: string): string {
    // The JIT hands back the same string until something changes, so most
    // renders skip hashing a quarter of a megabyte.
    if (css === this.lastCss) {
      this.touch(this.lastFile, css);
      return this.lastFile;
    }
    const file = `${createHash("sha256").update(css).digest("hex").slice(0, 20)}.css`;
    this.touch(file, css);
    this.lastCss = css;
    this.lastFile = file;
    return file;
  }

  get(file: string): string | undefined {
    if (!FILE.test(file)) return undefined;
    return this.sheets.get(file);
  }

  private touch(file: string, css: string): void {
    this.sheets.delete(file);
    this.sheets.set(file, css);
    while (this.sheets.size > KEEP) {
      const oldest = this.sheets.keys().next().value;
      if (oldest === undefined) break;
      this.sheets.delete(oldest);
    }
  }
}
