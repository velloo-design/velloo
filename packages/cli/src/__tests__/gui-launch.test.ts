import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUN_RUNTIME_FLAGS } from "../bun-runtime.ts";
import { claudeDesktopConfigPath } from "../connect/agents.ts";
import { guiLaunch, launchOf } from "../connect/gui-launch.ts";
import { refreshGuiEntries } from "../connect/refresh.ts";

let tmp: string;

beforeEach(async () => {
  tmp = await realpath(
    await mkdir(join(tmpdir(), `velloo-gui-${Math.random().toString(36).slice(2)}`), {
      recursive: true,
    }).then((made) => made ?? tmpdir()),
  );
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

async function touch(path: string, content = ""): Promise<string> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, content);
  return path;
}

describe("guiLaunch", () => {
  test("a direct install runs its wrapper through `current`, not the version directory", async () => {
    const root = join(tmp, ".velloo");
    const version = join(root, "versions", "0.11.0");
    await touch(join(version, "bin", "velloo"), "#!/bin/sh\nexec true\n");
    await touch(join(version, "app", "node_modules", "velloo", "cli.js"));
    await touch(join(version, "runtime", "bun"));
    await symlink("versions/0.11.0", join(root, "current"));

    expect(
      guiLaunch({
        execPath: join(version, "runtime", "bun"),
        script: join(root, "current", "app", "node_modules", "velloo", "cli.js"),
      }),
    ).toEqual({ command: join(root, "current", "bin", "velloo"), args: [] });
  });

  test("Homebrew reads its Cellar through the formula's opt link", async () => {
    const cellar = join(tmp, "homebrew", "Cellar", "velloo", "0.11.0");
    const pkg = join(cellar, "libexec", "lib", "node_modules", "velloo");
    const bun = await touch(join(pkg, "node_modules", "@oven", "bun-darwin-aarch64", "bin", "bun"));
    const script = await touch(join(pkg, "cli.js"));
    await mkdir(join(tmp, "homebrew", "opt"), { recursive: true });
    await symlink("../Cellar/velloo/0.11.0", join(tmp, "homebrew", "opt", "velloo"));

    const opt = join(tmp, "homebrew", "opt", "velloo", "libexec", "lib", "node_modules", "velloo");
    expect(guiLaunch({ execPath: bun, script })).toEqual({
      command: join(opt, "node_modules", "@oven", "bun-darwin-aarch64", "bin", "bun"),
      args: [...BUN_RUNTIME_FLAGS, join(opt, "cli.js")],
    });
  });

  test("an npm install keeps its paths, which npm upgrades in place", async () => {
    const pkg = join(tmp, "lib", "node_modules", "velloo");
    const bun = await touch(join(pkg, "node_modules", "@oven", "bun-darwin-aarch64", "bin", "bun"));
    const script = await touch(join(pkg, "cli.js"));
    expect(guiLaunch({ execPath: bun, script })).toEqual({
      command: bun,
      args: [...BUN_RUNTIME_FLAGS, script],
    });
  });

  test("a version directory `current` no longer points at is kept as it is", async () => {
    const root = join(tmp, ".velloo");
    const old = join(root, "versions", "0.10.0");
    const bun = await touch(join(old, "runtime", "bun"));
    const script = await touch(join(old, "lib", "cli.js"));
    await mkdir(join(root, "versions", "0.11.0"), { recursive: true });
    await symlink("versions/0.11.0", join(root, "current"));
    expect(guiLaunch({ execPath: bun, script })).toEqual({
      command: bun,
      args: [...BUN_RUNTIME_FLAGS, script],
    });
  });
});

test("a compiled binary runs itself, with no script", async () => {
  const binary = await touch(join(tmp, "bin", "velloo"));
  expect(guiLaunch({ execPath: binary, script: "/$bunfs/root/velloo" })).toEqual({
    command: binary,
    args: [],
  });
});

describe("launchOf", () => {
  test("splits a launch Velloo wrote from `mcp` and what follows", () => {
    expect(launchOf({ command: "/u/.velloo/current/bin/velloo", args: ["mcp", "/d"] })).toEqual({
      launch: { command: "/u/.velloo/current/bin/velloo", args: [] },
      rest: ["mcp", "/d"],
    });
    const script = "/n/lib/node_modules/velloo/cli.js";
    expect(
      launchOf({ command: "/n/bun", args: [...BUN_RUNTIME_FLAGS, script, "mcp", "/d"] }),
    ).toEqual({
      launch: { command: "/n/bun", args: [...BUN_RUNTIME_FLAGS, script] },
      rest: ["mcp", "/d"],
    });
  });

  test("leaves a checkout's source and other servers alone", () => {
    expect(
      launchOf({ command: "/bin/bun", args: ["/src/velloo/packages/cli/src/cli.ts", "mcp", "/d"] }),
    ).toBeNull();
    expect(launchOf({ command: "npx", args: ["-y", "some-server"] })).toBeNull();
  });
});

describe("refreshGuiEntries", () => {
  const OLD_SCRIPT = "/u/.velloo/versions/0.10.0/app/node_modules/velloo/cli.js";

  async function desktopConfig(home: string, velloo: unknown): Promise<string> {
    const path = claudeDesktopConfigPath(home);
    await touch(
      path,
      JSON.stringify({
        preferences: { menuBarEnabled: false },
        mcpServers: { other: { command: "other" }, velloo },
      }),
    );
    return path;
  }

  test("moves Claude Desktop's entry to this Velloo and keeps the pinned design", async () => {
    const home = join(tmp, "home");
    const path = await desktopConfig(home, {
      command: "/u/.velloo/versions/0.10.0/runtime/bun",
      args: [...BUN_RUNTIME_FLAGS, OLD_SCRIPT, "mcp", "/designs/shop"],
      env: { VELLOO_MCP_SURFACE: "full" },
    });
    const before = await readFile(path, "utf8");

    const launch = { command: "/u/.velloo/current/bin/velloo", args: [] };
    expect(await refreshGuiEntries(home, launch)).toEqual([path]);

    const cfg = JSON.parse(await readFile(path, "utf8"));
    expect(cfg.mcpServers.velloo).toEqual({
      command: launch.command,
      args: ["mcp", "/designs/shop"],
      env: { VELLOO_MCP_SURFACE: "full" },
    });
    expect(cfg.mcpServers.other).toEqual({ command: "other" });
    expect(cfg.preferences).toEqual({ menuBarEnabled: false });
    expect(await readFile(`${path}.velloo-backup`, "utf8")).toBe(before);

    // Already current: nothing to rewrite.
    expect(await refreshGuiEntries(home, launch)).toEqual([]);
  });

  test("an upgrade run from a checkout's source leaves an installed entry alone", async () => {
    const home = join(tmp, "home");
    const installed = { command: "/u/.velloo/current/bin/velloo", args: ["mcp", "/d"] };
    const path = await desktopConfig(home, installed);
    const fromSource = { command: "/bin/bun", args: ["/src/velloo/packages/cli/src/cli.ts"] };
    expect(await refreshGuiEntries(home, fromSource)).toEqual([]);
    expect(JSON.parse(await readFile(path, "utf8")).mcpServers.velloo).toEqual(installed);
  });

  test("never wires Desktop that had no Velloo, nor rewrites an entry it didn't write", async () => {
    const home = join(tmp, "home");
    const launch = { command: "/u/.velloo/current/bin/velloo", args: [] };
    expect(await refreshGuiEntries(home, launch)).toEqual([]);

    const fromSource = { command: "/bin/bun", args: ["/src/cli.ts", "mcp", "/d"] };
    const path = await desktopConfig(home, fromSource);
    expect(await refreshGuiEntries(home, launch)).toEqual([]);
    expect(JSON.parse(await readFile(path, "utf8")).mcpServers.velloo).toEqual(fromSource);
  });
});
