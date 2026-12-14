import { beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import {
  buildAgentPlugin,
  exactMcpLaunch,
  MARKETPLACE,
  mcpLaunch,
  OLDEST_PLUGIN_CLI,
} from "../build-agent-plugin.ts";

const repoRoot = resolve(import.meta.dir, "../..");
const VERSION = "1.2.3";
const out = join(tmpdir(), `velloo-agent-plugin-${process.pid}`);
const json = (path: string) => JSON.parse(readFileSync(join(out, path), "utf8"));

beforeAll(() => buildAgentPlugin(VERSION, out));

describe("the public agent plugin", () => {
  test("carries every skill the repo ships", () => {
    const skills = (dir: string) =>
      readdirSync(dir).filter((name) => existsSync(join(dir, name, "SKILL.md")));
    expect(skills(join(out, "skills")).sort()).toEqual(skills(join(repoRoot, "skills")).sort());
  });

  test("starts the MCP server from every format but Claude Code's", () => {
    const launch = mcpLaunch(VERSION);
    expect(launch.command).toBe("npx");
    // Without `-y` npx waits for an answer no one can give; without the retry
    // flags an offline start outlasts the agent's limit.
    expect(launch.args).toEqual([
      "-y",
      "--fetch-retry-mintimeout=500",
      "--fetch-retry-maxtimeout=2000",
      `velloo@${OLDEST_PLUGIN_CLI} - ${VERSION}`,
      "mcp",
    ]);
    expect(json("mcp.json").mcpServers.velloo).toEqual({ type: "stdio", ...launch });
    expect(json("mcp_config.json").mcpServers.velloo).toEqual(launch);
    expect(json("gemini-extension.json").mcpServers.velloo).toEqual(launch);
  });

  // Anthropic's plugin directory refuses a range.
  test("starts exactly this release where Claude Code reads it", () => {
    const launch = { command: "npx", args: ["-y", `velloo@${VERSION}`, "mcp"] };
    expect(exactMcpLaunch(VERSION)).toEqual(launch);
    expect(json(".mcp.json").mcpServers.velloo).toEqual(launch);
  });

  // npm's `min-release-age` hides a new release, and an exact version then
  // resolves to nothing.
  test("asks npm for this release, or an older one the plugin still runs on", () => {
    const range = (version: string) => mcpLaunch(version).args.at(-2)?.replace("velloo@", "") ?? "";
    const allows = (version: string) => Bun.semver.satisfies(version, range(VERSION));
    expect(allows(VERSION)).toBe(true);
    expect(allows(OLDEST_PLUGIN_CLI)).toBe(true);
    expect(allows("0.10.0")).toBe(false);
    expect(allows("1.2.4")).toBe(false);
    expect(range(OLDEST_PLUGIN_CLI)).toBe(OLDEST_PLUGIN_CLI);
    // npm would answer a range with `latest`, the stable release.
    expect(range("1.3.0-dev.1")).toBe("1.3.0-dev.1");
  });

  // The range has spaces in it, and on Windows npx is a batch file started
  // through cmd.exe. This goes through the MCP SDK's own launcher, as most
  // agents do, to a stand-in npx that records what reached it.
  test("hands npx the version range as one argument", async () => {
    const dir = join(tmpdir(), `velloo-agent-plugin-npx-${process.pid}`);
    mkdirSync(dir, { recursive: true });
    const record = join(dir, "record.ts");
    const seen = join(dir, "args.json");
    writeFileSync(
      record,
      `await Bun.write(${JSON.stringify(seen)}, JSON.stringify(process.argv.slice(2)));`,
    );
    if (process.platform === "win32") {
      writeFileSync(join(dir, "npx.cmd"), `@"${process.execPath}" "${record}" %*\r\n`);
    } else {
      writeFileSync(join(dir, "npx"), `#!/bin/sh\nexec "${process.execPath}" "${record}" "$@"\n`, {
        mode: 0o755,
      });
    }

    const stdio = Bun.resolveSync(
      "@modelcontextprotocol/sdk/client/stdio.js",
      join(repoRoot, "packages/server"),
    );
    const { StdioClientTransport } = (await import(stdio)) as {
      StdioClientTransport: new (server: {
        command: string;
        args: string[];
        env: Record<string, string>;
      }) => { start(): Promise<void>; close(): Promise<void>; onclose?: () => void };
    };
    const launch = mcpLaunch(VERSION);
    const transport = new StdioClientTransport({
      ...launch,
      env: { PATH: `${dir}${delimiter}${process.env.PATH ?? ""}` },
    });
    const closed = new Promise<void>((done) => {
      transport.onclose = done;
    });
    await transport.start();
    await closed;
    expect(JSON.parse(readFileSync(seen, "utf8"))).toEqual(launch.args);
  });

  test("explains the npm fallback only where there is one", () => {
    expect(readFileSync(join(out, "README.md"), "utf8")).toContain("min-release-age");
    const exact = join(tmpdir(), `velloo-agent-plugin-exact-${process.pid}`);
    buildAgentPlugin(OLDEST_PLUGIN_CLI, exact);
    expect(readFileSync(join(exact, "README.md"), "utf8")).not.toContain("min-release-age");
  });

  test("stamps the release version into every manifest", () => {
    for (const path of [
      "plugin.json",
      ".claude-plugin/plugin.json",
      ".cursor-plugin/plugin.json",
      ".antigravity-plugin/plugin.json",
      "gemini-extension.json",
    ]) {
      expect({ path, version: json(path).version }).toEqual({ path, version: VERSION });
      expect({ path, name: json(path).name }).toEqual({ path, name: "velloo" });
    }
    expect(json(".claude-plugin/marketplace.json").plugins[0].version).toBe(VERSION);
  });

  // The Agent Plugins schemas are closed: a field they don't list makes a
  // client reject the whole manifest.
  test("keeps the Agent Plugins manifests within their closed schemas", () => {
    const plugin = json("plugin.json");
    expect(plugin.$schema).toBe("https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
    const allowed = [
      "$schema",
      "name",
      "version",
      "description",
      "author",
      "homepage",
      "repository",
      "license",
      "keywords",
      "extensions",
    ];
    expect(Object.keys(plugin).filter((key) => !allowed.includes(key))).toEqual([]);
    expect(plugin.name).toMatch(/^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/);
    expect(Object.keys(plugin.author).filter((k) => !["name", "email", "url"].includes(k))).toEqual(
      [],
    );

    const mcp = json("mcp.json");
    expect(Object.keys(mcp).sort()).toEqual(["$schema", "mcpServers"]);
    expect(mcp.$schema).toBe("https://agent-plugins.org/schemas/1.0.0/mcp.schema.json");
  });

  test("lists the plugin in the Claude and Codex marketplaces from the root", () => {
    const claude = json(".claude-plugin/marketplace.json");
    expect(claude.name).toBe(MARKETPLACE);
    expect(claude.plugins).toEqual([expect.objectContaining({ name: "velloo", source: "./" })]);

    const codex = json(".agents/plugins/marketplace.json");
    expect(codex.name).toBe(MARKETPLACE);
    expect(codex.plugins[0]).toMatchObject({
      name: "velloo",
      source: { source: "local", path: "./" },
      policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
    });
  });

  test("keeps Gemini's TOML commands apart from the Markdown ones", () => {
    const markdown = readdirSync(join(out, "commands")).filter((name) => name.endsWith(".md"));
    const toml = readdirSync(join(out, "commands", "velloo"));
    expect(markdown).toContain("setup.md");
    expect(toml.every((name) => name.endsWith(".toml"))).toBe(true);
    expect(toml).toContain("setup.toml");
  });

  test("ships the logo the manifests point at, and the license", () => {
    expect(json(".cursor-plugin/plugin.json").logo).toBe("assets/logo.svg");
    expect(existsSync(join(out, "assets", "logo.svg"))).toBe(true);
    expect(readFileSync(join(out, "LICENSE"), "utf8")).toContain("Apache License");
  });

  test("ships every image its README shows", () => {
    const readme = readFileSync(join(out, "README.md"), "utf8");
    const images = [...readme.matchAll(/(?:src|srcset)="\.\/([^"]+)"/g)].map((m) => m[1] ?? "");
    expect(images.length).toBeGreaterThan(0);
    expect(images.filter((path) => !existsSync(join(out, path)))).toEqual([]);
  });

  test("refuses a version that isn't a release", () => {
    expect(() => buildAgentPlugin("main", join(out, "never"))).toThrow("not a release version");
  });
});
