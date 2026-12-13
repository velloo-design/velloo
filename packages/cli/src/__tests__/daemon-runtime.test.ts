import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CURRENT_SCHEMA_VERSION } from "@velloo/schema";
import { defaultCloudUrl } from "../cloud.ts";
import {
  assertFolderFormatCurrent,
  type DaemonRecord,
  DEFAULT_CANVAS_PORT,
  DesignFolderFormatError,
  daemonMatchesRuntime,
  daemonOutranksRuntime,
  daemonRoot,
  derivedPort,
  ensureDaemon,
  newerDaemonNote,
  portCandidates,
  readLock,
  readRememberedPort,
  registryRemove,
  registryUpsert,
  rememberPort,
  removeLock,
  stopDaemon,
  writeLock,
} from "../daemon/runtime.ts";
import { TOOL_VERSION } from "../version.ts";

let tmp: string;
let root: string;

beforeEach(async () => {
  tmp = join(tmpdir(), `velloo-daemon-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  root = join(tmp, "design");
  await mkdir(join(root, ".design"), { recursive: true });
  process.env.VELLOO_DAEMONS_PATH = join(tmp, "daemons.json");
});

afterEach(async () => {
  delete process.env.VELLOO_DAEMONS_PATH;
  await rm(tmp, { recursive: true, force: true });
});

function rec(over: Partial<DaemonRecord> = {}): DaemonRecord {
  return {
    root,
    pid: 4242,
    canvasUrl: "http://127.0.0.1:7300",
    canvasPort: 7300,
    mcpUrl: "http://127.0.0.1:7301/mcp",
    mcpPort: 7301,
    cloudUrl: "http://localhost:7400",
    version: "0.0.1",
    startedAt: "2026-06-18T00:00:00.000Z",
    ...over,
  };
}

describe("daemon runtime", () => {
  test("lockfile round-trips and lives under the gitignored cache dir", async () => {
    await writeLock(rec());
    // It must land under .design/cache/ (already gitignored), not loose in .design/.
    const onDisk = JSON.parse(
      await readFile(join(root, ".design", "cache", "runtime.json"), "utf8"),
    );
    expect(onDisk.canvasPort).toBe(7300);
    expect((await readLock(root))?.pid).toBe(4242);
  });

  test("a record left by another folder is not this folder's daemon", async () => {
    // What `cp -R` of a design leaves behind: the original's record in the copy's cache.
    const original = join(tmp, "original");
    await mkdir(join(root, ".design", "cache"), { recursive: true });
    await writeFile(
      join(root, ".design", "cache", "runtime.json"),
      JSON.stringify(rec({ root: original })),
    );
    expect(await readLock(root)).toBeNull();
    expect(await stopDaemon(root)).toBe(false);
  });

  test("removeLock clears it; readLock tolerates a missing file", async () => {
    await writeLock(rec());
    removeLock(root);
    expect(await readLock(root)).toBeNull();
  });

  test("registry upserts by root (no duplicates) and removes", async () => {
    await registryUpsert(rec());
    await registryUpsert(rec({ pid: 9999, canvasPort: 7305 })); // same root → replace
    const reg = JSON.parse(await readFile(process.env.VELLOO_DAEMONS_PATH as string, "utf8"));
    expect(reg).toHaveLength(1);
    expect(reg[0].pid).toBe(9999);

    await registryRemove(root);
    expect(JSON.parse(await readFile(process.env.VELLOO_DAEMONS_PATH as string, "utf8"))).toEqual(
      [],
    );
  });

  test("daemonRoot resolves an existing path to its realpath", () => {
    // tmp exists, so it resolves (macOS maps /var → /private/var, etc.).
    expect(daemonRoot(root)).toContain("design");
  });

  test("daemon reuse requires both the current version and cloud target", () => {
    const current = rec({ version: TOOL_VERSION });
    expect(daemonMatchesRuntime(current, "http://localhost:7400")).toBe(true);
    expect(daemonMatchesRuntime(current, "https://api.velloo.ai")).toBe(false);
    expect(daemonMatchesRuntime(rec({ version: "older" }), "http://localhost:7400")).toBe(false);

    // Records written before cloudUrl was added must restart once so they pick
    // up the active target instead of silently retaining an unknown one.
    const legacy = { ...current } as Partial<DaemonRecord>;
    delete legacy.cloudUrl;
    expect(daemonMatchesRuntime(legacy as DaemonRecord, "http://localhost:7400")).toBe(false);
  });
});

/**
 * A canvas tab points at a port, not at a folder, so a folder that comes back
 * on a different port strands every tab left open on it — and takes the
 * per-origin canvas prefs (last board, per-board zoom) with it.
 */
describe("port stickiness", () => {
  test("the port memo round-trips and outlives the lockfile", async () => {
    await rememberPort(root, 7318);
    await writeLock(rec({ canvasPort: 7318 }));
    // Stopping clears "running"; it must not clear "where this folder runs".
    removeLock(root);
    expect(await readRememberedPort(root)).toBe(7318);
  });

  test("a missing or corrupt memo reads as no memory", async () => {
    expect(await readRememberedPort(root)).toBeNull();
    await mkdir(join(root, ".design", "cache"), { recursive: true });
    await writeFile(join(root, ".design", "cache", "port.json"), "{ not json");
    expect(await readRememberedPort(root)).toBeNull();
    await writeFile(join(root, ".design", "cache", "port.json"), JSON.stringify({ canvasPort: 0 }));
    expect(await readRememberedPort(root)).toBeNull();
  });

  // 7305 rather than a port inside the derived band: `root` is a random temp
  // path, so any in-band literal is one hash away from being this folder's own
  // derived port, and the candidate list would dedupe it back out.
  test("a remembered port is asked for before the default", () => {
    expect(portCandidates({ remembered: 7305, root })).toEqual([
      7305,
      DEFAULT_CANVAS_PORT,
      derivedPort(root),
    ]);
  });

  test("with no memory, the default comes first and the derived port backs it up", () => {
    expect(portCandidates({ root })).toEqual([DEFAULT_CANVAS_PORT, derivedPort(root)]);
  });

  test("a folder remembered on the default port doesn't ask for it twice", () => {
    expect(portCandidates({ remembered: DEFAULT_CANVAS_PORT, root })).toEqual([
      DEFAULT_CANVAS_PORT,
      derivedPort(root),
    ]);
  });

  test("--port stands alone: an explicit port is an instruction, not a preference", () => {
    expect(portCandidates({ explicit: 7399, remembered: 7318, root })).toEqual([7399]);
  });

  test("the derived port is stable per folder and off 7300/7301", () => {
    for (const path of [root, join(tmp, "other"), "/a", "/b/c", tmpdir()]) {
      const port = derivedPort(path);
      expect(derivedPort(path)).toBe(port);
      expect(port).toBeGreaterThan(DEFAULT_CANVAS_PORT + 1);
      expect(port).toBeLessThan(7400);
    }
  });

  /**
   * Two folders landing on the same port is not a bug — the band holds 90 of
   * them, so any given pair collides about 1% of the time, and the daemon just
   * moves to the next candidate. What has to hold is that the derivation
   * actually spreads folders out. Fixed paths, so the count can't drift with a
   * temp directory's name.
   */
  test("folders spread across the band rather than piling onto one port", () => {
    const ports = new Set(Array.from({ length: 50 }, (_, i) => derivedPort(`/velloo/folder-${i}`)));
    expect(ports.size).toBeGreaterThan(25);
  });
});

describe("design-folder format gate", () => {
  const writeConfig = (config: unknown) =>
    writeFile(join(root, ".design", "config.json"), JSON.stringify(config));

  test("an outdated folder is refused with the upgrade hint", async () => {
    await writeConfig({ schemaVersion: 1 });
    expect(() => assertFolderFormatCurrent(root)).toThrow(/Run `velloo upgrade /);
    try {
      assertFolderFormatCurrent(root);
      throw new Error("expected the gate to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(DesignFolderFormatError);
      expect((err as DesignFolderFormatError).found).toBe(1);
      expect((err as DesignFolderFormatError).current).toBe(CURRENT_SCHEMA_VERSION);
    }
  });

  test("a folder from a newer velloo is refused with the update-velloo hint", async () => {
    await writeConfig({ schemaVersion: CURRENT_SCHEMA_VERSION + 1 });
    expect(() => assertFolderFormatCurrent(root)).toThrow(/Upgrade velloo/);
  });

  test("a current folder and a missing config both pass (the daemon owns the rest)", async () => {
    expect(() => assertFolderFormatCurrent(root)).not.toThrow(); // no config.json yet
    await writeConfig({ schemaVersion: CURRENT_SCHEMA_VERSION });
    expect(() => assertFolderFormatCurrent(root)).not.toThrow();
  });

  test("ensureDaemon refuses an outdated folder before spawning anything", async () => {
    await writeConfig({ schemaVersion: 1 });
    const start = Date.now();
    await expect(ensureDaemon(root)).rejects.toThrow(/Run `velloo upgrade /);
    // The pre-spawn gate, not the 15s health timeout.
    expect(Date.now() - start).toBeLessThan(2000);
    expect(await readLock(root)).toBeNull();
  });
});

describe("a design that isn't there", () => {
  test("is refused without bringing its folder back", async () => {
    const gone = join(tmp, "deleted-design");
    await expect(ensureDaemon(gone)).rejects.toThrow(/there is no design at .*deleted-design/);
    expect(existsSync(gone)).toBe(false);
  });
});

describe("a daemon that dies at startup", () => {
  test("is quoted in full however much non-ASCII its log already holds", async () => {
    // Current format, but no theme: the daemon starts and dies loading it.
    await writeFile(
      join(root, ".design", "config.json"),
      JSON.stringify({ schemaVersion: CURRENT_SCHEMA_VERSION }),
    );
    await mkdir(join(root, ".design", "cache"), { recursive: true });
    await writeFile(join(root, ".design", "cache", "daemon.log"), "earlier failure — logged\n");
    const failure = async () =>
      ensureDaemon(root).then(
        () => "started",
        (err: Error) => err.message,
      );
    const first = await failure();
    expect(first).toContain("exited during startup:\n");
    await writeFile(join(root, ".design", "cache", "daemon.log"), "— — — —\n".repeat(500));
    expect(await failure()).toBe(first);
  }, 30_000);
});

/**
 * A plugin's pinned `npx velloo@<version> mcp` and a global CLI of another
 * version share one folder's daemon. When each replaced any daemon not its
 * own version, every start of one stopped the other's canvas.
 */
describe("version skew between two velloos", () => {
  const cloud = "http://localhost:7400";

  test("only a strictly newer release on the same cloud outranks this binary", () => {
    expect(daemonOutranksRuntime(rec({ version: "0.12.0" }), cloud, "0.11.0")).toBe(true);
    expect(daemonOutranksRuntime(rec({ version: "1.0.0" }), cloud, "0.11.3")).toBe(true);
    expect(daemonOutranksRuntime(rec({ version: "0.11.0" }), cloud, "0.11.0-dev.4")).toBe(true);
    expect(daemonOutranksRuntime(rec({ version: "0.11.0" }), cloud, "0.12.0")).toBe(false);
    expect(daemonOutranksRuntime(rec({ version: "0.11.0" }), cloud, "0.11.0")).toBe(false);
    // Another cloud target is still replaced, whatever its version.
    expect(
      daemonOutranksRuntime(rec({ version: "0.12.0" }), "https://api.velloo.ai", "0.11.0"),
    ).toBe(false);
    // Two builds of one version (the dev and local channels) differ only in
    // the stamp: the one starting now replaces the other, as before.
    expect(
      daemonOutranksRuntime(
        rec({ version: "0.1.0 (abc1234 · 2026-12-11)" }),
        cloud,
        "0.1.0 (def5678 · 2026-12-10)",
      ),
    ).toBe(false);
    expect(daemonOutranksRuntime(rec({ version: "garbage" }), cloud, "0.11.0")).toBe(false);
  });

  test("the note names both versions only when attached to a newer daemon", () => {
    expect(newerDaemonNote(rec({ version: "0.12.0" }), "0.11.0")).toContain(
      "velloo 0.12.0, newer than this 0.11.0",
    );
    expect(newerDaemonNote(rec({ version: "0.11.0" }), "0.11.0")).toBeNull();
    expect(newerDaemonNote(rec({ version: "0.10.0" }), "0.11.0")).toBeNull();
  });

  test("ensureDaemon attaches to a newer live daemon instead of stopping it", async () => {
    // The newer daemon: a live health endpoint for this folder, and a process
    // of its own for the pid, so a regression signals that, not this test.
    await writeFile(
      join(root, ".design", "config.json"),
      JSON.stringify({ schemaVersion: CURRENT_SCHEMA_VERSION }),
    );
    const realRoot = daemonRoot(root);
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => Response.json({ app: "velloo", root: realRoot }),
    });
    const holder = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30_000)"]);
    try {
      const port = server.port as number;
      const newer = rec({
        root: realRoot,
        pid: holder.pid,
        canvasPort: port,
        canvasUrl: `http://127.0.0.1:${port}`,
        cloudUrl: defaultCloudUrl(),
        version: "999.0.0",
      });
      await writeLock(newer);

      const start = Date.now();
      const got = await ensureDaemon(root);
      expect(got.version).toBe("999.0.0");
      expect(got.pid).toBe(holder.pid);
      expect(Date.now() - start).toBeLessThan(2000);
      expect(holder.exitCode).toBeNull();
      expect((await readLock(realRoot))?.version).toBe("999.0.0");
    } finally {
      holder.kill();
      server.stop(true);
    }
  });
});
