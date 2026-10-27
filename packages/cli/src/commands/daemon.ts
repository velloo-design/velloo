import { existsSync } from "node:fs";
import { relative, sep } from "node:path";
import { canvasDistPath } from "@velloo/canvas";
import {
  type CanvasAuth,
  type CanvasPublish,
  type CanvasUpdates,
  createServer,
  type ServerHandle,
} from "@velloo/server";
import { defineCommand } from "citty";
import { selfCommand } from "../bun-runtime.ts";
import { defaultCloudUrl } from "../cloud.ts";
import { loadCredential } from "../cloud-credentials.ts";
import { createCanvasAuth } from "../daemon/canvas-auth.ts";
import { createCanvasCloudSetup } from "../daemon/canvas-cloud-setup.ts";
import { createCanvasPublish } from "../daemon/canvas-publish.ts";
import { createCanvasUpdates } from "../daemon/canvas-updates.ts";
import {
  type DaemonRecord,
  daemonRoot,
  portCandidates,
  readRememberedPort,
  registryRemove,
  registryUpsert,
  rememberPort,
  removeLock,
  writeLock,
} from "../daemon/runtime.ts";
import { assertLoopbackHost } from "../host-security.ts";
import { scanApps } from "../scan/index.ts";
import { TOOL_VERSION } from "../version.ts";

/** No canvas tabs, outside MCP clients or working agents for this long → the daemon exits. */
const IDLE_MS = 5 * 60 * 1000;

function portFree(port: number, host: string): boolean {
  try {
    const s = Bun.serve({ port, hostname: host, fetch: () => new Response("") });
    s.stop(true);
    return true;
  } catch {
    return false;
  }
}

export default defineCommand({
  meta: {
    name: "__daemon",
    hidden: true,
    description:
      "(internal) Run the persistent canvas daemon. Spawned by `velloo run` / `velloo mcp`.",
  },
  args: {
    folder: { type: "positional", required: true, description: "Design folder (absolute)" },
    port: { type: "string", description: "Preferred canvas port" },
    host: { type: "string", description: "Bind hostname (default 127.0.0.1)" },
  },
  async run({ args }) {
    const root = daemonRoot(args.folder);
    const host = args.host ?? "127.0.0.1";
    assertLoopbackHost(host);
    const cloudUrl = defaultCloudUrl();
    const cred = await loadCredential(cloudUrl);
    // `token` is the boot-time snapshot; `resolveToken` re-reads ~/.velloo on
    // every cloud call, so signing in mid-session (here or via `velloo login`)
    // takes effect without restarting the daemon — the same liveness the
    // canvas account menu already has.
    const cloud = {
      url: cloudUrl,
      token: cred?.token,
      resolveToken: async () => (await loadCredential(cloudUrl))?.token,
    };

    // Live account state + sign-in/out for the canvas account menu — every call
    // re-reads ~/.velloo, so signing in (here or via `velloo login`/`logout`)
    // shows without restarting the daemon.
    const auth: CanvasAuth = createCanvasAuth(cloudUrl);
    // Publishing from the canvas runs the same core as `velloo publish`, over
    // the pipeline this daemon already has warm.
    // Takes `auth` so both read one verdict on the stored credential: the
    // account menu and the publish dialog must never disagree about it.
    const publish: CanvasPublish = createCanvasPublish(cloudUrl, auth);
    // "Design in the cloud": the same plan and consent as `velloo cloud setup`.
    const cloudSetup = createCanvasCloudSetup(cloudUrl, auth);
    // Self-update for the canvas menu. The daemon inherits the launcher's
    // install-method env, so it knows how this velloo replaces itself.
    const updates: CanvasUpdates = createCanvasUpdates();

    // Probe this folder's ports in order (see portCandidates), fall back to a
    // free one. Whatever it lands on is remembered below, so the next start
    // asks for it first and a canvas tab left open on it reconnects.
    const candidates = portCandidates({
      explicit: args.port ? Number(args.port) : undefined,
      remembered: await readRememberedPort(root),
      root,
    });
    const canvasPort = candidates.find((port) => portFree(port, host)) ?? 0;
    // The sketchbook offers the app's routes to redesign.
    const appRoutes = async (appRoot: string) => {
      const scanned = await scanApps(appRoot);
      return scanned.routes.map((route) => ({
        routePath: route.routePath,
        file: relative(appRoot, route.sourceFile).split(sep).join("/"),
      }));
    };
    // How an agent the canvas starts reaches this design over stdio.
    const agentMcpCommand = selfCommand(["mcp", root]);
    // Which cloud this daemon is on, said to that command outright: an agent
    // may not pass our environment on, and one that can't tell would stop us.
    const agentMcpEnv = { VELLOO_CLOUD_URL: cloudUrl };
    let handle: ServerHandle;
    try {
      handle = await createServer({
        folder: root,
        cloudSetup,
        port: canvasPort,
        host,
        mcp: { transport: "http", port: 0 },
        canvasDist: canvasDistPath,
        cloud,
        auth,
        publish,
        updates,
        agentMcpCommand,
        agentMcpEnv,
        appRoutes,
      });
    } catch (err) {
      // Lost the preferred port between probe and bind — take any free port.
      if (canvasPort === 0) throw err;
      handle = await createServer({
        folder: root,
        port: 0,
        host,
        mcp: { transport: "http", port: 0 },
        canvasDist: canvasDistPath,
        cloud,
        auth,
        publish,
        updates,
        agentMcpCommand,
        agentMcpEnv,
        appRoutes,
      });
    }

    const rec: DaemonRecord = {
      root,
      pid: process.pid,
      canvasUrl: handle.url,
      canvasPort: handle.port,
      mcpUrl: handle.mcpUrl ?? "",
      mcpPort: handle.mcpPort ?? 0,
      cloudUrl,
      version: TOOL_VERSION,
      startedAt: new Date().toISOString(),
    };
    await writeLock(rec);
    await registryUpsert(rec);
    // Best effort: an unwritten memo costs this folder its port next time, nothing more.
    await rememberPort(root, handle.port).catch(() => undefined);
    console.error(
      `velloo: canvas daemon up at ${handle.url} (mcp ${handle.mcpUrl}), pid ${process.pid}`,
    );

    let stopped = false;
    const shutdown = async () => {
      if (stopped) return;
      stopped = true;
      removeLock(root);
      await registryRemove(root).catch(() => undefined);
      // Stops every agent session before anything else, so no agent (or a
      // command it started) outlives the daemon.
      await handle.close().catch((err: unknown) => {
        console.error("velloo: shutdown didn't finish cleanly:", err);
      });
      process.exit(0);
    };
    // Say who stopped it: a daemon that vanishes mid-session otherwise leaves
    // nothing in daemon.log to tell a signal from a crash.
    for (const signal of ["SIGTERM", "SIGINT"] as const) {
      process.on(signal, () => {
        console.error(`velloo: received ${signal} — shutting down.`);
        void shutdown();
      });
    }

    // Folder-gone exit: deleting the design folder leaves the
    // watcher's fs.watch handles inert on macOS and the daemon serving stale
    // in-memory state, so poll the root directly. Two consecutive misses
    // before shutting down rides out transient FS states (atomic renames,
    // slow network mounts). The per-folder lockfile died with the folder —
    // removeLock tolerates that — so only the global registry needs cleanup,
    // which shutdown() already does.
    let rootMissing = 0;
    setInterval(() => {
      if (existsSync(root)) {
        rootMissing = 0;
        return;
      }
      rootMissing += 1;
      if (rootMissing >= 2) {
        console.error(`velloo: design folder ${root} is gone — shutting down.`);
        void shutdown();
      }
    }, 10_000);

    // Idle-exit: persist past a session, but don't linger forever. Reset the
    // timer while a canvas tab or an outside MCP client is connected, or an
    // agent the daemon started is at work — closing the tab mid-turn must not
    // kill the work. An idle agent, or one waiting on an approval no one can
    // see, doesn't count: the daemon stops it on the way out, and its history
    // stays to reopen.
    let idleSince: number | null = Date.now();
    setInterval(() => {
      const { canvas, mcp, agents } = handle.connections();
      if (canvas + mcp + agents > 0) {
        idleSince = null;
        return;
      }
      if (idleSince === null) {
        idleSince = Date.now();
        return;
      }
      if (Date.now() - idleSince >= IDLE_MS) {
        console.error("velloo: canvas idle for 5 min — shutting down.");
        void shutdown();
      }
    }, 30_000);

    await new Promise<void>(() => {});
  },
});
