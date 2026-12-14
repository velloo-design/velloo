import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { DaemonRecord } from "../daemon/runtime.ts";

const cli = resolve(import.meta.dir, "../cli.ts");

// Every case spawns the real CLI; under `--parallel` those queue behind other workers'.
setDefaultTimeout(30_000);

// A stand-in for a canvas daemon: all `stop` needs is the health answer and a pid to signal.
const FAKE_DAEMON = `
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: () => Response.json({ app: "velloo", root: process.env.FAKE_ROOT }),
});
console.log(server.port);
`;

let root: string;
let app: string;
let env: Record<string, string | undefined>;
let records: DaemonRecord[];
let children: Bun.Subprocess[];

beforeEach(async () => {
  root = realpathSync(await mkdtemp(join(tmpdir(), "velloo-stop-")));
  app = join(root, "app");
  await mkdir(app);
  records = [];
  children = [];
  env = {
    ...process.env,
    NO_COLOR: "1",
    VELLOO_DAEMONS_PATH: join(root, "daemons.json"),
    VELLOO_DESIGNS_HOME: join(root, "designs-home"),
    VELLOO_PREFS_PATH: join(root, "prefs.json"),
  };
});

afterEach(async () => {
  for (const child of children) child.kill();
  await Promise.all(children.map((child) => child.exited));
  await rm(root, { recursive: true, force: true });
});

/** A design folder named `name` with a live canvas. */
async function running(dir: string, name: string): Promise<DaemonRecord> {
  const folder = join(dir, name);
  await mkdir(join(folder, ".design", "cache"), { recursive: true });
  await writeFile(join(folder, ".design", "config.json"), JSON.stringify({ name }));
  const child = Bun.spawn([process.execPath, "-e", FAKE_DAEMON], {
    env: { ...process.env, FAKE_ROOT: folder },
    stdout: "pipe",
  });
  children.push(child);
  const { value } = await child.stdout.getReader().read();
  const port = Number(new TextDecoder().decode(value).trim());
  const record: DaemonRecord = {
    root: folder,
    pid: child.pid,
    canvasUrl: `http://127.0.0.1:${port}`,
    canvasPort: port,
    mcpUrl: `http://127.0.0.1:${port}/mcp`,
    mcpPort: port,
    cloudUrl: "http://127.0.0.1:1",
    version: "0.0.0",
    startedAt: new Date().toISOString(),
  };
  records.push(record);
  await writeFile(join(folder, ".design", "cache", "runtime.json"), JSON.stringify(record));
  await writeFile(join(root, "daemons.json"), JSON.stringify(records));
  return record;
}

const listDesigns = (...names: string[]) =>
  writeFile(join(app, "velloo.json"), JSON.stringify({ designs: names }));

/** Each of `labels` is in `out`, in this order. */
function expectInOrder(out: string, ...labels: string[]) {
  const at = labels.map((label) => out.indexOf(label));
  expect(at, out).not.toContain(-1);
  expect(at).toEqual([...at].sort((a, b) => a - b));
}

async function isUp(d: DaemonRecord): Promise<boolean> {
  return fetch(d.canvasUrl).then(
    () => true,
    () => false,
  );
}

async function stop(args: string[] = [], cwd = app) {
  const child = Bun.spawn([process.execPath, cli, "stop", ...args], {
    cwd,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, out: out + err };
}

/** `velloo stop` at a terminal, pressing Enter on the menu if one opens. */
async function stopAtTerminal(args: string[] = [], cwd = app) {
  let out = "";
  let answered = false;
  const decoder = new TextDecoder();
  const child = Bun.spawn([process.execPath, cli, "stop", ...args], {
    cwd,
    env: { ...env, TERM: "xterm-256color", CI: undefined },
    terminal: {
      cols: 200,
      rows: 40,
      data(terminal, data) {
        out += decoder.decode(data, { stream: true });
        if (!answered && out.includes("Stop which canvas?") && out.includes("└")) {
          answered = true;
          terminal.write("\r");
        }
      },
    },
  });
  const code = await child.exited;
  child.terminal?.close();
  return { code, out, menu: answered };
}

describe("velloo stop without a terminal", () => {
  test("stops the one canvas running here and names the others", async () => {
    await listDesigns("web", "admin");
    const elsewhere = await running(root, "other");
    const here = await running(app, "admin");
    const { code, out } = await stop();
    expect(code, out).toBe(0);
    expect(out).toContain('stopped "admin"');
    expect(out).toContain("1 canvas running elsewhere");
    expect(out).toContain(elsewhere.canvasUrl);
    expect(await isUp(here)).toBe(false);
    expect(await isUp(elsewhere)).toBe(true);
  });

  test("says nothing about others when there are none", async () => {
    await running(app, "velloo");
    const { out } = await stop();
    expect(out).toContain('stopped "velloo"');
    expect(out).not.toContain("elsewhere");
  });

  test("with several running here, stops none and lists them first", async () => {
    await listDesigns("web", "admin");
    const other = await running(root, "other");
    const web = await running(app, "web");
    await running(app, "admin");
    const { code, out } = await stop();
    expect(code).toBe(1);
    expect(out).toContain("2 canvases running");
    expectInOrder(out, web.canvasUrl, other.canvasUrl);
    expect(await Promise.all(records.map(isUp))).toEqual([true, true, true]);
  });

  test("says so when a canvas could not be stopped", async () => {
    const here = await running(app, "velloo");
    await rm(join(here.root, ".design", "cache"), { recursive: true });
    const { code, out } = await stop();
    expect(code).toBe(1);
    expect(out).toContain("could not stop");
    expect(out).not.toContain("velloo: stopped");
    expect(await isUp(here)).toBe(true);
  });

  test("tells designs with no canvas apart from no design at all", async () => {
    await listDesigns("web", "admin");
    for (const name of ["web", "admin"]) {
      await mkdir(join(app, name, ".design"), { recursive: true });
      await writeFile(join(app, name, ".design", "config.json"), JSON.stringify({ name }));
    }
    await running(root, "other");
    const { code, out } = await stop();
    expect(code).toBe(1);
    expect(out).toContain("none of this directory's designs has a canvas running");
    expect((await stop([], root)).out).toContain("there is no design in this directory");
  });

  test("counts the design folder it runs in, whatever a velloo.json there lists", async () => {
    const here = await running(app, "velloo");
    await writeFile(join(here.root, "velloo.json"), JSON.stringify({ designs: ["brand"] }));
    const brand = await running(here.root, "brand");
    const { code, out } = await stop([], here.root);
    expect(code, out).toBe(0);
    expect(await isUp(here)).toBe(false);
    expect(await isUp(brand)).toBe(true);
  });

  test("--select refuses without a terminal, and beside a design or --all", async () => {
    const here = await running(app, "velloo");
    expect((await stop(["--select"])).out).toContain("interactive terminal");
    expect((await stop(["--select", "--all"])).out).toContain("--select or --all");
    expect((await stop(["velloo", "--select"])).out).toContain("--select or a design");
    expect(await isUp(here)).toBe(true);
  });
});

// Bun's pseudo-terminal is POSIX-only.
describe.skipIf(process.platform === "win32")("velloo stop at a terminal", () => {
  test("stops the one canvas running here without asking", async () => {
    const other = await running(root, "other");
    const here = await running(app, "velloo");
    const { code, out, menu } = await stopAtTerminal();
    expect(code, out).toBe(0);
    expect(menu).toBe(false);
    expect(out).toContain(other.canvasUrl);
    expect(await isUp(here)).toBe(false);
    expect(await isUp(other)).toBe(true);
  });

  test("with several running here, the menu lists them before the others", async () => {
    await listDesigns("web", "admin");
    const other = await running(root, "other");
    const web = await running(app, "web");
    const admin = await running(app, "admin");
    const { code, out, menu } = await stopAtTerminal();
    expect(code, out).toBe(0);
    expect(menu).toBe(true);
    expectInOrder(out, '"web"', '"admin"', '"other"');
    // Enter takes the first option, which is this directory's.
    expect(await isUp(web)).toBe(false);
    expect(await isUp(admin)).toBe(true);
    expect(await isUp(other)).toBe(true);
  });

  test("where none is running here, the menu offers the others", async () => {
    await running(root, "one");
    await running(root, "two");
    const { code, out, menu } = await stopAtTerminal();
    expect(code, out).toBe(0);
    expect(menu).toBe(true);
    expect(out).not.toContain("this directory");
  });

  test("asks before stopping the only canvas when it is another directory's", async () => {
    await running(root, "other");
    const { code, out, menu } = await stopAtTerminal();
    expect(code, out).toBe(0);
    expect(menu).toBe(true);
  });

  test("--select asks even about the only canvas running", async () => {
    const here = await running(app, "velloo");
    const { code, out, menu } = await stopAtTerminal(["--select"]);
    expect(code, out).toBe(0);
    expect(menu).toBe(true);
    expect(await isUp(here)).toBe(false);
  });
});
