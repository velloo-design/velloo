import { afterEach, beforeEach, expect, test } from "bun:test";

/**
 * Where site data is blocked, merely naming `localStorage` throws — the
 * getter raises a SecurityError, `typeof` included. Every preference the
 * canvas keeps is a convenience, so none of them may take it down.
 */

const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new DOMException("The operation is insecure.", "SecurityError");
    },
  });
});

afterEach(() => {
  if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
});

test("the helper reads blocked storage as empty and drops writes", async () => {
  const s = await import("../safe-storage.ts");
  expect(s.storageGet("k")).toBeNull();
  expect(s.storageGetJson("k")).toBeNull();
  expect(s.storageKeys("velloo:")).toEqual([]);
  expect(() => {
    s.storageSet("k", "v");
    s.storageRemove("k");
  }).not.toThrow();
});

test("the store's boot read, board memory and the per-browser flags all survive it", async () => {
  const { readCanvasPrefs } = await import("../store/modes.ts");
  const memory = await import("../board-memory.ts");
  const language = await import("../components/DesignLanguage/language-set.ts");
  expect(readCanvasPrefs().appTheme).toBe("system");
  expect(memory.readLastBoard()).toBeNull();
  expect(memory.readBoardView("b")).toBeNull();
  expect(language.readLanguageSet("design-id")).toBe(false);
  expect(() => {
    memory.writeLastBoard("b");
    memory.writeBoardView("b", { pan: { x: 0, y: 0 }, zoom: 1 });
    memory.clearBoardMemory();
    language.markLanguageSet("design-id");
  }).not.toThrow();
});

test("a stored value still round-trips where storage works", async () => {
  if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
  const values = new Map<string, string>();
  if (!descriptor) {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => values.get(k) ?? null,
        setItem: (k: string, v: string) => values.set(k, v),
        removeItem: (k: string) => values.delete(k),
        key: (i: number) => [...values.keys()][i] ?? null,
        get length() {
          return values.size;
        },
      },
    });
  }
  const memory = await import("../board-memory.ts");
  memory.writeBoardView("b", { pan: { x: 3, y: 4 }, zoom: 2 });
  expect(memory.readBoardView("b")).toEqual({ pan: { x: 3, y: 4 }, zoom: 2 });
  memory.clearBoardMemory();
  expect(memory.readBoardView("b")).toBeNull();
});
