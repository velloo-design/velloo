import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
import { createServer, type ServerHandle } from "../index.ts";
import { designBoard, scaffoldDesignFolder } from "../testing/design-folder.ts";

/**
 * Comment pins hit-test in a real browser: with a pin's preview card open,
 * clicks anywhere on the pin — centre and lower-right quarter included —
 * toggle the card, a wide two-digit pin stays clickable under the card's
 * corner, moving pin → card keeps the preview, and pressing the card never
 * pans the board. The canvas unit tests dispatch synthetic events into a
 * layout-free DOM, so they cannot see which element a pointer at given
 * coordinates actually lands on; that is what this suite is for.
 * `VELLOO_E2E=1 bun test`.
 */
const RUN = process.env.VELLOO_E2E === "1";
// By path: the server sits below the canvas package, so it can't import it.
const CANVAS = resolve(import.meta.dir, "../../../canvas");

const FOLDER_ID = "comment-pin-e2e";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// Thread 1 is the pin under test; thread 10 (latest `createdAt`, hence the
// two-digit number and the wide pin) is its edge-case twin. The rest only
// exist to make #10 two digits. Anchors are board-wide, so no frame node
// rects are involved.
const threadAt = (n: number, x: number, y: number) => ({
  id: uuid(n),
  scope: "local",
  folderId: FOLDER_ID,
  boardId: "main",
  anchor: { kind: "board", boardId: "main", x, y },
  origin: { kind: "local" },
  status: "open",
  messages: [
    {
      id: uuid(10_000 + n),
      author: { kind: "user" },
      body: `Comment ${n} for the pin hit-test.`,
      createdAt: `2026-01-01T00:${String(n).padStart(2, "0")}:00.000Z`,
    },
  ],
  createdAt: `2026-01-01T00:${String(n).padStart(2, "0")}:00.000Z`,
  updatedAt: `2026-01-01T00:${String(n).padStart(2, "0")}:00.000Z`,
});
const PIN = threadAt(1, 220, 220);
const WIDE_PIN = threadAt(10, 760, 220);

/** Milliseconds the hover card waits after the pointer leaves before closing. */
const CLOSE_DELAY_MS = 160;

describe.skipIf(!RUN)("comment pin hit-testing (Playwright)", () => {
  let folder: Awaited<ReturnType<typeof scaffoldDesignFolder>>;
  let server: ServerHandle;
  let browser: Browser;
  let commentsHome: string;
  let previousCommentsDir: string | undefined;

  beforeAll(async () => {
    const build = Bun.spawn(["bun", "run", "build"], {
      cwd: CANVAS,
      // Else it inherits `test`, and leaves a development React in the shared dist.
      env: { ...process.env, NODE_ENV: "production" },
      stdout: "ignore",
      stderr: "pipe",
    });
    if ((await build.exited) !== 0) {
      throw new Error(`canvas build failed: ${await new Response(build.stderr).text()}`);
    }
    // Local threads live outside the design folder, keyed by folder id
    // (`localCommentsPath`): point the daemon at a temp comments dir and
    // seed the schema-valid file a real session would have written. The
    // env is read per call, and restored in afterAll.
    previousCommentsDir = process.env.VELLOO_COMMENTS_DIR;
    commentsHome = await mkdtemp(join(tmpdir(), "velloo-comment-pin-"));
    process.env.VELLOO_COMMENTS_DIR = join(commentsHome, "comments");
    await mkdir(process.env.VELLOO_COMMENTS_DIR, { recursive: true });
    const fillers = Array.from({ length: 8 }, (_, i) => threadAt(i + 2, 140 + i * 160, 720));
    await writeFile(
      join(process.env.VELLOO_COMMENTS_DIR, `${FOLDER_ID}.json`),
      `${JSON.stringify({ version: 1, folderId: FOLDER_ID, threads: [PIN, ...fillers, WIDE_PIN] })}\n`,
    );
    folder = await scaffoldDesignFolder({
      label: "comment-pin",
      config: {
        folderId: FOLDER_ID,
        library: { id: "html" },
        styling: { framework: "none" },
        hostApp: { root: "." },
      },
      screens: {
        home: {
          id: "home",
          name: "home",
          tree: {
            $ref: "Html",
            props: { as: "main", style: { height: 900 }, children: "Page" },
          },
        },
      },
      boards: { main: designBoard("main", ["home"]) },
    });
    server = await createServer({ folder: folder.root, port: 0, canvasDist: join(CANVAS, "dist") });
    browser = await chromium.launch();
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    await server?.close();
    await folder?.cleanup();
    if (previousCommentsDir === undefined) delete process.env.VELLOO_COMMENTS_DIR;
    else process.env.VELLOO_COMMENTS_DIR = previousCommentsDir;
    await rm(commentsHome, { recursive: true, force: true });
  });

  const openBoard = async (page: Page) => {
    await page.goto(`${server.url}/?board=main&hints=0`);
  };

  const pinBox = async (page: Page, id: string) => {
    const box = await page.locator(`[data-comment-thread="${id}"]`).boundingBox();
    if (!box) throw new Error(`pin ${id} has no box`);
    return box;
  };

  /** Which pin (if any) a real pointer at (x, y) lands on, card or no card. */
  const pinAt = (page: Page, x: number, y: number) =>
    page.evaluate(
      ([px, py]) =>
        document
          .elementFromPoint(px, py)
          ?.closest("[data-comment-thread]")
          ?.getAttribute("data-comment-thread") ?? null,
      [x, y] as const,
    );

  const preview = (page: Page, id: string) => page.locator(`[data-comment-preview="${id}"]`);

  const awayAndGone = async (page: Page, id: string, box: { x: number; y: number }) => {
    await page.mouse.move(Math.max(20, box.x - 180), Math.max(20, box.y - 140));
    await page.waitForTimeout(CLOSE_DELAY_MS + 250);
    expect(await preview(page, id).count()).toBe(0);
  };

  test("centre and lower-right clicks toggle the card; pin→card hover and card presses behave", async () => {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    try {
      await openBoard(page);
      const pin = page.locator(`[data-comment-thread="${PIN.id}"]`);
      await pin.waitFor();

      // Run the whole sequence in Pan mode: it is the only cursor mode that
      // pans the board, so a pin or card pointerdown that leaked to the
      // board would start a pan (and steal the click) — the assertions
      // below then fail instead of passing vacuously in Select mode.
      // The toolbar item is a Radix ToggleGroupItem: a <button> with the
      // radio role, so query it by its label rather than by role.
      const pan = page.locator('button[aria-label="Pan canvas"]');
      await pan.click();
      expect(await pan.getAttribute("aria-pressed")).toBe("true");

      const box = await pinBox(page, PIN.id);
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;

      // Hover the north-west quarter: the card appears.
      await page.mouse.move(cx - 7, cy - 7);
      await preview(page, PIN.id).waitFor();
      expect(await pin.getAttribute("aria-expanded")).toBe("true");

      // With the card open, the centre (the card wrapper's old top-left
      // corner) hit-tests to the pin, not the card.
      expect(await pinAt(page, cx, cy)).toBe(PIN.id);
      expect(await pinAt(page, cx + 7, cy + 7)).toBe(PIN.id);

      // Clicking the centre pins the card: it survives the pointer leaving.
      await page.mouse.click(cx, cy);
      await page.mouse.move(Math.max(20, box.x - 180), Math.max(20, box.y - 140));
      await page.waitForTimeout(CLOSE_DELAY_MS + 250);
      expect(await preview(page, PIN.id).isVisible()).toBe(true);

      // Clicking the lower-right quarter while pinned lets it go again.
      await page.mouse.click(cx + 7, cy + 7);
      await awayAndGone(page, PIN.id, box);

      // Hover again, then ride the pointer onto the card: still open well
      // past the close delay, because the card itself is hovered.
      await page.mouse.move(cx, cy);
      await preview(page, PIN.id).waitFor();
      const card = await preview(page, PIN.id).boundingBox();
      if (!card) throw new Error("preview card has no box");
      await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2, { steps: 20 });
      await page.waitForTimeout(CLOSE_DELAY_MS + 250);
      expect(await preview(page, PIN.id).isVisible()).toBe(true);

      // Pressing and dragging on the card does not pan the board, even in
      // Pan mode, where a leaked pointerdown would.
      const before = await pinBox(page, PIN.id);
      await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
      await page.mouse.down();
      await page.mouse.move(card.x + card.width / 2 + 90, card.y + card.height / 2 + 40, {
        steps: 10,
      });
      await page.mouse.up();
      const after = await pinBox(page, PIN.id);
      expect(Math.abs(after.x - before.x)).toBeLessThan(2);
      expect(Math.abs(after.y - before.y)).toBeLessThan(2);
      expect(await preview(page, PIN.id).isVisible()).toBe(true);

      // The pin's own clicks also work in Pan mode, which proves its
      // pointerdown is stopped too: were it not, the board would capture
      // the pointer and these clicks would never pin/unpin the card.
      const afterDrag = await pinBox(page, PIN.id);
      const acx = afterDrag.x + afterDrag.width / 2;
      const acy = afterDrag.y + afterDrag.height / 2;
      await page.mouse.click(acx, acy);
      await page.mouse.move(Math.max(20, afterDrag.x - 180), Math.max(20, afterDrag.y - 140));
      await page.waitForTimeout(CLOSE_DELAY_MS + 250);
      expect(await preview(page, PIN.id).isVisible()).toBe(true);
      await page.mouse.click(acx + 7, acy + 7);
      await awayAndGone(page, PIN.id, afterDrag);

      // Hover once more so the card is showing for its controls.
      await page.mouse.move(acx, acy);
      await preview(page, PIN.id).waitFor();

      // The card's own controls still work: Open thread reaches the panel.
      const openThread = preview(page, PIN.id).getByRole("button", { name: "Open thread" });
      const openBox = await openThread.boundingBox();
      if (!openBox) throw new Error("Open thread button has no box");
      await page.mouse.click(openBox.x + openBox.width / 2, openBox.y + openBox.height / 2);
      await page.locator(`[data-active-comment="${PIN.id}"]`).waitFor();
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a wide two-digit pin stays fully clickable beside its open card", async () => {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    try {
      await openBoard(page);
      const pin = page.locator(`[data-comment-thread="${WIDE_PIN.id}"]`);
      await pin.waitFor();
      expect(await pin.textContent()).toContain("10");
      const box = await pinBox(page, WIDE_PIN.id);
      // Two digits plus icon make the pin wider than a one-digit pin's 28px.
      expect(box.width).toBeGreaterThan(32);
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      // The east edge, past the card's left edge (centre + 16px).
      const east = { x: box.x + box.width - 4, y: cy + 4 };

      await page.mouse.move(cx - 7, cy - 7);
      await preview(page, WIDE_PIN.id).waitFor();

      // Card open: the east edge and lower-right quarter are the pin's.
      expect(await pinAt(page, east.x, east.y)).toBe(WIDE_PIN.id);
      expect(await pinAt(page, cx + 7, cy + 7)).toBe(WIDE_PIN.id);

      // Clicking the east edge pins it; clicking there again releases it.
      await page.mouse.click(east.x, east.y);
      await page.mouse.move(Math.max(20, box.x - 180), Math.max(20, box.y - 140));
      await page.waitForTimeout(CLOSE_DELAY_MS + 250);
      expect(await preview(page, WIDE_PIN.id).isVisible()).toBe(true);
      await page.mouse.click(east.x, east.y);
      await awayAndGone(page, WIDE_PIN.id, box);

      // The pin riding over the card's corner does not block its controls:
      // Open thread (far end of the card) still opens the thread.
      await page.mouse.move(cx, cy);
      await preview(page, WIDE_PIN.id).waitFor();
      const openThread = preview(page, WIDE_PIN.id).getByRole("button", { name: "Open thread" });
      const openBox = await openThread.boundingBox();
      if (!openBox) throw new Error("Open thread button has no box");
      await page.mouse.click(openBox.x + openBox.width / 2, openBox.y + openBox.height / 2);
      await page.locator(`[data-active-comment="${WIDE_PIN.id}"]`).waitFor();
    } finally {
      await page.close();
    }
  }, 60_000);
});
