#!/usr/bin/env bun
/**
 * Assemble the public agent plugin: one folder that installs into Claude Code,
 * Codex, Cursor, GitHub Copilot, Gemini CLI, Antigravity and the agents that
 * read their formats (Grok Build, Factory Droid, Devin, Kiro), published by the release
 * workflow to velloo-design/velloo-plugin.
 *
 *   bun scripts/build-agent-plugin.ts --version 0.11.0 [--out <dir>]
 *
 * The skills, slash commands and subagents come from the same sources
 * `velloo connect` installs (skills/, plugins/claude/velloo, plugins/gemini).
 * What differs is the MCP server: connect wires `velloo mcp` into each agent's
 * own config, while an installed plugin has to bring it along, so every
 * manifest here starts it through npx, at this release (`mcpLaunch`, or
 * `exactMcpLaunch` for `.mcp.json`). Each format reads only its own files, so
 * they share one root: the Agent Plugins `plugin.json` + `mcp.json` (Codex,
 * Copilot, Cursor, Kiro), `.claude-plugin/`
 * + `.mcp.json`, `.cursor-plugin/`, `.antigravity-plugin/` + `mcp_config.json`,
 * and `gemini-extension.json`, which Gemini's gallery requires at a repo root.
 */
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const repoRoot = resolve(import.meta.dir, "..");

const PLUGIN_REPO = "velloo-design/velloo-plugin";
/** The Claude/Codex marketplace name — distinct from the `velloo` marketplace connect builds locally. */
export const MARKETPLACE = "velloo-plugin";

const DESCRIPTION =
  "Design UI with your coding agent on Velloo, a local canvas built from your app's own components: skills, commands and the Velloo MCP server.";
const KEYWORDS = ["design", "ui", "canvas", "mcp", "shadcn", "tailwind", "mui", "design-system"];
const AUTHOR = { name: "Velloo", url: "https://velloo.design" };
const HOMEPAGE = "https://velloo.design";
const REPOSITORY = `https://github.com/${PLUGIN_REPO}`;
const LICENSE = "Apache-2.0";

/** The first release whose `velloo mcp` starts in a project with no design, as a plugin's must. */
export const OLDEST_PLUGIN_CLI = "0.11.0";

/**
 * The MCP server as `.mcp.json` starts it, for Claude Code, Grok Build and any
 * other agent that reads Claude Code's plugin format: this exact release.
 * Anthropic's plugin directory refuses a version range there ("Can't confirm
 * which code runs"), and `claude plugin validate` doesn't catch one. The cost is
 * that npm's `min-release-age` keeps the server from starting there for a
 * release's first days, which {@link mcpLaunch} avoids in the other formats.
 */
export function exactMcpLaunch(version: string): { command: string; args: string[] } {
  return { command: "npx", args: ["-y", `velloo@${version}`, "mcp"] };
}

/**
 * The MCP server every other manifest starts: the CLI from npm, at this release.
 *
 * It is asked for as a range ending at this release, not as the exact version:
 * npm's `min-release-age` hides a release for its first days, an exact version
 * then fails with ETARGET, and the plugin has no server for that long. With a
 * range npm takes the newest release the person's own setting allows, and this
 * one whenever nothing hides it. (`min-release-age-exclude` is no way out: npx
 * ignores it, as of npm 12.0.2.) A prerelease stays exact: npm answers a range
 * with the version tagged `latest` when that fits, which would be the stable one.
 *
 * npx looks a range up on every start, where an exact version came straight
 * from its cache. Offline, npm's default retries hold that up for 70 seconds,
 * past the time agents give a server to start; these bring it to about three.
 */
export function mcpLaunch(version: string): { command: string; args: string[] } {
  const spec = fallsBack(version) ? `${OLDEST_PLUGIN_CLI} - ${version}` : version;
  return {
    command: "npx",
    args: [
      "-y",
      "--fetch-retry-mintimeout=500",
      "--fetch-retry-maxtimeout=2000",
      `velloo@${spec}`,
      "mcp",
    ],
  };
}

/** Whether a plugin of this version may start an older CLI — see {@link mcpLaunch}. */
function fallsBack(version: string): boolean {
  return !version.includes("-") && Bun.semver.order(version, OLDEST_PLUGIN_CLI) > 0;
}

export function buildAgentPlugin(version: string, out: string): void {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`build-agent-plugin: "${version}" is not a release version`);
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  const copy = (from: string, to: string) =>
    cpSync(join(repoRoot, from), join(out, to), { recursive: true });
  const write = (path: string, value: unknown) => {
    const file = join(out, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
  };

  copy("skills", "skills");
  copy("plugins/claude/velloo/commands", "commands");
  copy("plugins/claude/velloo/agents", "agents");
  // Gemini reads only `.toml` under commands/, Claude and Cursor only Markdown.
  copy("plugins/gemini/commands/velloo", "commands/velloo");
  copy("plugins/gemini/GEMINI.md", "GEMINI.md");
  copy(".github/assets/velloo-mark.svg", "assets/logo.svg");
  copy(".github/assets/quickstart.webp", "assets/directions.webp");
  copy(".github/assets/quickstart-dark.webp", "assets/directions-dark.webp");
  copy("LICENSE", "LICENSE");

  const launch = mcpLaunch(version);
  const common = {
    name: "velloo",
    version,
    description: DESCRIPTION,
    author: AUTHOR,
    homepage: HOMEPAGE,
    repository: REPOSITORY,
    license: LICENSE,
    keywords: KEYWORDS,
  };

  // Agent Plugins 1.0 — Codex, Copilot, Cursor, Kiro, Devin.
  write("plugin.json", {
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    ...common,
  });
  write("mcp.json", {
    $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
    mcpServers: { velloo: { type: "stdio", ...launch } },
  });

  // Claude Code, and the agents that read its marketplace (Copilot CLI,
  // Factory Droid, Devin).
  write(".claude-plugin/plugin.json", common);
  write(".mcp.json", { mcpServers: { velloo: exactMcpLaunch(version) } });
  write(".claude-plugin/marketplace.json", {
    name: MARKETPLACE,
    owner: AUTHOR,
    description: "The Velloo design canvas for your coding agent.",
    plugins: [{ name: "velloo", source: "./", description: DESCRIPTION, version }],
  });

  // Codex reads its own marketplace file first, and requires `policy` there.
  write(".agents/plugins/marketplace.json", {
    name: MARKETPLACE,
    interface: { displayName: "Velloo" },
    plugins: [
      {
        name: "velloo",
        source: { source: "local", path: "./" },
        policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
        category: "Productivity",
      },
    ],
  });

  write(".cursor-plugin/plugin.json", {
    name: "velloo",
    version,
    description: DESCRIPTION,
    author: { name: AUTHOR.name },
    homepage: HOMEPAGE,
    repository: REPOSITORY,
    license: LICENSE,
    keywords: KEYWORDS,
    logo: "assets/logo.svg",
  });

  write(".antigravity-plugin/plugin.json", {
    $schema: "https://antigravity.google/schemas/v1/plugin.json",
    ...common,
    displayName: "Velloo",
    logo: "assets/logo.svg",
    suggestedPrompts: [
      "Set Velloo up for this app",
      "Explore three directions for the settings page on the Velloo canvas",
      "Implement the design I chose in Velloo",
    ],
  });
  write("mcp_config.json", { mcpServers: { velloo: launch } });

  write("gemini-extension.json", {
    name: "velloo",
    version,
    description: DESCRIPTION,
    mcpServers: { velloo: launch },
    contextFileName: "GEMINI.md",
  });

  write("README.md", readme(version));
}

function readme(version: string): string {
  const fallback = fallsBack(version)
    ? `- **If your npm holds back new releases** (\`min-release-age\`), the server runs the newest one
  your setting allows, back to ${OLDEST_PLUGIN_CLI}, and moves to ${version} once that is old enough. Claude
  Code, Grok Build and other agents that read Claude Code's plugin format ask for exactly
  ${version}, so there the server starts once your setting allows that version.
`
    : "";
  return `# Velloo plugin

**Decide the design with your agent.**

[Velloo](https://velloo.design) is an open-source design canvas for you, your team and your
coding agent. Explore directions worth building, decide them with your team, and build the
one you choose from your app's own components.

<p align="center">
  <a href="https://velloo.design/docs/quickstart/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./assets/directions-dark.webp">
      <img src="./assets/directions.webp" alt="Three directions for the landing page of Podnotes, an app that turns podcast episodes into show notes. Each has a mood board above a full-page mock; the first, Audio to page, is circled by hand and marked 'keep!'." width="100%">
    </picture>
  </a>
</p>

This plugin adds Velloo's MCP server, skills and commands to the agent you already use.

## Install

**Claude Code**

\`\`\`bash
claude plugin install velloo --marketplace ${PLUGIN_REPO}
\`\`\`

**Codex**

\`\`\`bash
codex plugin marketplace add ${PLUGIN_REPO}
codex plugin add velloo@${MARKETPLACE}
\`\`\`

**GitHub Copilot CLI**

\`\`\`bash
copilot plugin install ${PLUGIN_REPO}
\`\`\`

In VS Code, run **Chat: Install Plugin from Source** and enter \`${PLUGIN_REPO}\`.

**Cursor**: in the agent chat, run \`/add-plugin https://github.com/${PLUGIN_REPO}\`.

**Gemini CLI**

\`\`\`bash
gemini extensions install https://github.com/${PLUGIN_REPO}
\`\`\`

**Antigravity**

\`\`\`bash
agy plugin install https://github.com/${PLUGIN_REPO}
\`\`\`

**Grok Build**

\`\`\`bash
grok plugin install ${PLUGIN_REPO} --trust
\`\`\`

\`--trust\` lets Grok start the plugin's MCP server.

**Factory Droid**

\`\`\`bash
droid plugin marketplace add ${PLUGIN_REPO}
droid plugin install velloo@${MARKETPLACE}
\`\`\`

**Any agent that reads skills** (Amp, opencode, Zed and others):

\`\`\`bash
npx skills add ${PLUGIN_REPO}
\`\`\`

Skills alone don't start the MCP server; run \`npx velloo connect\` in your project to wire
it into your agent.

## Get started

1. In your app's folder, ask your agent to **set Velloo up for this app**. If the project has
   no design yet, the agent asks you, then creates one with \`velloo init\`. It brings in your
   theme and fonts, checks that your components render, and proposes a design language for you
   to approve.
2. Ask for what you came for:

   > Start a sketchbook for the landing page. Show me three directions before you build
   > anything.

   The sketchbook is where your agent tries ideas before it writes any code: a brief from
   your app, directions with their own colours, type and layout, and a mood board and
   full-page mock for each.
3. Keep the one you like. Your agent designs it as a real screen from your components, then
   builds it in your app.

Drawing images and sharing use a free Velloo Cloud account; the rest works without one.
[Quickstart →](https://velloo.design/docs/quickstart/)

## Commands

For agents that load a plugin's commands, such as Claude Code. Asking in your own words works
anywhere.

| Command | What it does |
|---|---|
| \`/velloo:setup\` | Set Velloo up for this app |
| \`/velloo:sketchbook\` | Explore directions, mood boards and page mocks before building |
| \`/velloo:design\` | Design a screen or flow on the canvas |
| \`/velloo:implement\` | Turn a design into code in your app |
| \`/velloo:review\` | Get an independent review of your screens (not in Gemini CLI) |

## Good to know

- **Node.js 18 or newer** is the only requirement. The plugin runs Velloo ${version} from
  npm through \`npx\`; the first start downloads it.
${fallback}- **Add the CLI for the terminal.** The plugin puts no \`velloo\` on your \`PATH\`. For
  \`velloo run\`, \`login\`, \`publish\` and \`upgrade\`, run \`npm install -g velloo@${version}\`, and
  keep the two on the same version.
- **One setup per agent.** If you already ran \`velloo connect\` for an agent, it wired the same
  server into that agent's config. Use one or the other, so Velloo's tools aren't loaded twice.

This is version ${version}. The plugin is generated from
[velloo-design/velloo](https://github.com/velloo-design/velloo) on every release; open issues
and pull requests there.

## What it runs and sends

- **On your machine:** the MCP server, and a canvas it serves to your browser on
  \`127.0.0.1\`. Designs are files in your project, or under \`~/.velloo\` if you choose to
  keep them outside it. There are no hooks, no account is needed, and there is no telemetry.
- **Your app's components:** the canvas loads them from your project and runs them in your
  browser, so a design shows the real ones.
- **Your coding agent:** the canvas's Agent tab starts the Codex, Claude Code or other agent
  already installed on your machine, only when you start a session there. Velloo never
  answers an approval request for you; only its own tools are approved in advance.
- **Web pages:** comparing a screen with your running app, or capturing a page, opens the
  address you or your agent gives in a browser on your machine.
- **npm:** \`npx\` downloads the [\`velloo\`](https://www.npmjs.com/package/velloo) package.
  Velloo checks for a new release at most once a day, anonymously;
  \`VELLOO_DISABLE_UPDATE_CHECK=1\` turns that off.
- **Google Fonts:** a design whose theme uses a Google font loads it from there.
- **A headless browser**, for screenshots, is downloaded only when you run
  \`velloo browser install\`.
- **Velloo Cloud:** optional, and used only once you sign in: to publish a design you choose
  to share, read the comments on it, generate images, or send feedback you approved.

## License

Apache-2.0. The Velloo name and mark are trademarks and are not covered by the license; see
[TRADEMARK.md](https://github.com/velloo-design/velloo/blob/main/TRADEMARK.md).
`;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { version: { type: "string" }, out: { type: "string" } },
  });
  if (!values.version) throw new Error("build-agent-plugin: pass --version X.Y.Z");
  const out = resolve(values.out ?? join(repoRoot, "release-artifacts", "agent-plugin"));
  buildAgentPlugin(values.version, out);
  if (!existsSync(join(out, "skills"))) throw new Error("build-agent-plugin: no skills copied");
  console.error(`build-agent-plugin: wrote ${out}`);
}
