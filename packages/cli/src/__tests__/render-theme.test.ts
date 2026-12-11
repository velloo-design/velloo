import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  designBoard,
  designTheme,
  type ScaffoldedFolder,
  type ScaffoldOptions,
  scaffoldDesignFolder,
} from "@velloo/server/testing";

// Each case renders through the CLI. Under `bun test --parallel` on a busy machine those queue behind
// every other worker's, and the 5s default starts tripping.
setDefaultTimeout(30_000);

// `velloo render` drew every screen in the default theme, so a screen on a board
// pinned to a Look rendered in the wrong colours. It now resolves the theme the
// way the canvas and the screenshot tool do.

const cliPath = resolve(import.meta.dir, "../cli.ts");
const LOOK_PRIMARY = "oklch(0.62 0.19 35)";

let folder: ScaffoldedFolder | undefined;
afterEach(async () => {
  await folder?.cleanup();
  folder = undefined;
});

async function scaffold(boards: NonNullable<ScaffoldOptions["boards"]>) {
  folder = await scaffoldDesignFolder({
    label: "render-theme",
    themes: {
      Ember: designTheme({
        name: "Ember",
        colors: { primary: { DEFAULT: LOOK_PRIMARY, foreground: "oklch(0.985 0 0)" } },
      }),
    },
    screens: { home: true },
    boards,
  });
  return folder.root;
}

async function render(design: string, ...extra: string[]) {
  const out = join(design, "home.html");
  const proc = Bun.spawn(
    ["bun", cliPath, "render", "home", "--design", design, "--to", out, ...extra],
    { cwd: resolve(import.meta.dir, "../../../.."), stdout: "pipe", stderr: "pipe" },
  );
  const exitCode = await proc.exited;
  const stderr = await new Response(proc.stderr).text();
  return { exitCode, stderr, html: exitCode === 0 ? await readFile(out, "utf8") : "" };
}

test("a screen renders in the theme its board is pinned to", async () => {
  const design = await scaffold({ main: designBoard("main", ["home"], { theme: "Ember" }) });
  const { exitCode, stderr, html } = await render(design);
  if (exitCode !== 0) throw new Error(`velloo render failed (${exitCode}): ${stderr}`);
  expect(html).toContain(LOOK_PRIMARY);
});

test("--theme picks the theme, and an unknown one is refused by name", async () => {
  const design = await scaffold({ main: designBoard("main", ["home"]) });
  const picked = await render(design, "--theme", "Ember");
  if (picked.exitCode !== 0) throw new Error(`velloo render failed: ${picked.stderr}`);
  expect(picked.html).toContain(LOOK_PRIMARY);

  const unknown = await render(design, "--theme", "Nope");
  expect(unknown.exitCode).not.toBe(0);
  expect(unknown.stderr).toContain('Unknown theme "Nope"');
});

test("boards that disagree are an error that names --theme", async () => {
  const design = await scaffold({
    a: designBoard("a", ["home"], { theme: "Ember" }),
    b: designBoard("b", ["home"]),
  });
  const { exitCode, stderr } = await render(design);
  expect(exitCode).not.toBe(0);
  expect(stderr).toContain("--theme");
});
