import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverScanRoots } from "../discover.ts";

let root: string;

async function writePkg(rel: string, deps: Record<string, string>): Promise<void> {
  const dir = join(root, rel);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify({ dependencies: deps }), "utf8");
}

beforeEach(async () => {
  // Outside any git work tree, so discovery exercises the readdir-walk fallback.
  root = join(tmpdir(), `velloo-discover-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(root, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** The app a single-app scan reads: the best-ranked root. */
const bestRoot = async (dir: string) => (await discoverScanRoots(dir))[0]?.dir;

describe("the best-ranked root", () => {
  test("returns the app root itself when it holds a React app", async () => {
    await writePkg(".", { react: "19.0.0" });
    expect(await bestRoot(root)).toBe(root);
  });

  test("finds a nested UI folder when the root has no package.json", async () => {
    // A Python repo: backend at the root (no package.json), UI in web/frontend.
    await writeFile(join(root, "requirements.txt"), "fastapi\n", "utf8");
    await writePkg("web/frontend", { next: "15.0.0", react: "19.0.0" });
    expect(await bestRoot(root)).toBe(join(root, "web", "frontend"));
  });

  test("ignores non-React JS packages", async () => {
    await writePkg("api", { express: "4.0.0" });
    expect(await bestRoot(root)).toBeUndefined();
  });

  test("prefers the shallowest React app, then a conventional UI dir name", async () => {
    await writePkg("packages/admin", { react: "19.0.0" }); // depth 2
    await writePkg("frontend", { react: "19.0.0" }); // depth 1, preferred name
    expect(await bestRoot(root)).toBe(join(root, "frontend"));
  });
});

describe("discoverScanRoots", () => {
  test("returns every React app in a monorepo, best-ranked first", async () => {
    await writePkg("apps/web", { next: "15.0.0", react: "19.0.0" });
    await writePkg("apps/admin", { react: "19.0.0" });
    await writePkg("packages/eslint-config", {}); // not React — ignored
    const found = await discoverScanRoots(root);
    expect(found.map((a) => a.rel).sort()).toEqual(["apps/admin", "apps/web"]);
  });

  test("a React app root comes first, ahead of nested apps", async () => {
    await writePkg(".", { react: "19.0.0" });
    await writePkg("examples/demo", { react: "19.0.0" });
    const found = await discoverScanRoots(root);
    expect(found[0]?.rel).toBe("");
    expect(found[0]?.dir).toBe(root);
  });

  test("empty when nothing React-shaped exists", async () => {
    await writeFile(join(root, "requirements.txt"), "fastapi\n", "utf8");
    expect(await discoverScanRoots(root)).toEqual([]);
  });
});

describe("discovery inside a dotfiles repository", () => {
  const git = (cwd: string, ...args: string[]) =>
    Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "ignore", stderr: "ignore" });

  test("git-listed packages under test and fixture directories are not apps", async () => {
    git(root, "init", "-q");
    await writePkg("web", { react: "19.0.0" });
    await writePkg("packages/ui/__tests__/demo", { react: "19.0.0" });
    await writePkg("fixtures/demo", { react: "19.0.0" });
    expect((await discoverScanRoots(root)).map((app) => app.rel)).toEqual(["web"]);
  });

  test("fixture-only git listing does not fall back to walking ignored apps", async () => {
    git(root, "init", "-q");
    await writeFile(join(root, ".gitignore"), "ignored/\n", "utf8");
    await writePkg("fixtures/demo", { react: "19.0.0" });
    await writePkg("ignored/app", { react: "19.0.0" });
    expect(await discoverScanRoots(root)).toEqual([]);
  });

  test("a repository that ignores everything still finds the nested app", async () => {
    git(root, "init", "-q");
    await writeFile(join(root, ".gitignore"), "*\n", "utf8");
    await writePkg("web", { react: "19.0.0" });
    expect(await bestRoot(root)).toBe(join(root, "web"));
  });

  test("git never borrows the home directory's repository for a project inside it", async () => {
    // Home is a dotfiles repo ignoring `*` but tracking one unrelated
    // package.json, so its listing is wrong rather than empty. The project
    // under it is not a repository and must be walked instead.
    const home = root;
    git(home, "init", "-q");
    await writeFile(join(home, ".gitignore"), "*\n", "utf8");
    await writePkg("tools/cli", { commander: "12.0.0" });
    git(home, "add", "-f", "tools/cli/package.json");
    await writePkg("code/proj/web", { react: "19.0.0" });
    const project = join(home, "code", "proj");

    const child = Bun.spawnSync(
      [
        process.execPath,
        "-e",
        `const { discoverScanRoots } = await import(${JSON.stringify(join(import.meta.dir, "../discover.ts"))});
         console.log((await discoverScanRoots(${JSON.stringify(project)}))[0]?.dir);`,
      ],
      { env: { ...process.env, HOME: home }, stdout: "pipe", stderr: "pipe" },
    );
    expect(child.stdout.toString().trim()).toBe(join(project, "web"));
  });
});
