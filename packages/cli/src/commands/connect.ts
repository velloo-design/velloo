import { resolve } from "node:path";
import { chromiumExecutable, chromiumInstallCmd } from "@velloo/renderer";
import { shellArg } from "@velloo/renderer/velloo-command";
import { localDesignOf } from "@velloo/server";
import { defineCommand } from "citty";
import pc from "picocolors";
import { AGENTS, ampWorkspaceRoot } from "../connect/agents.ts";
import {
  AGENT_IDS,
  askAgentWiring,
  connect,
  GLOBAL_AGENT_IDS,
  localDesignScopeProblem,
  MANUAL_AGENT_ID,
  manualSetupText,
  PROJECT_AGENT_IDS,
} from "../connect/index.ts";
import { PUBLIC_CLAUDE_PLUGIN } from "../connect/plugin.ts";
import { resolveProjectRoot } from "../connect/project-root.ts";
import { assertFolderFormatCurrent, DesignFolderFormatError } from "../daemon/runtime.ts";
import { DESIGN_ARG_DESCRIPTION, resolveDesign } from "../design.ts";
import { fail } from "../fail.ts";
import { createProgress } from "../progress.ts";

export default defineCommand({
  meta: {
    name: "connect",
    description: "Wire the velloo MCP server into your AI coding agent's config",
  },
  args: {
    design: {
      type: "positional",
      required: false,
      description: DESIGN_ARG_DESCRIPTION,
    },
    agent: {
      type: "string",
      description: `Comma-separated agents: ${AGENT_IDS.join(", ")}, manual — print the config for any other agent (default ${PROJECT_AGENT_IDS.join(",")})`,
    },
    projectRoot: {
      type: "string",
      description:
        "Where to write project config (Amp looks up settings from cwd, other agents use the design's velloo.json root or nearest package.json)",
    },
    http: {
      type: "boolean",
      default: false,
      description: "Wire the HTTP transport (agent dials a running server) instead of stdio",
    },
    mcpUrl: {
      type: "string",
      description: "MCP server URL for --http, as printed by `velloo mcp --http`",
    },
    skill: {
      type: "boolean",
      default: true,
      description:
        "Install agent guidance beside the MCP config: the Claude Code plugin (enabled for your user in ~/.claude/settings.json), .agents/skills, a Cursor rule. --no-skill wires the MCP server only",
    },
  },
  async run({ args }) {
    const folder = await resolveDesign(args.design, "connect", { interactive: true });
    // Wiring an agent config is format-independent, so an out-of-date folder
    // only warns — but warn NOW, or the first thing the wired agent meets is
    // the MCP upgrade gate instead of the design tools.
    try {
      assertFolderFormatCurrent(folder);
    } catch (err) {
      if (!(err instanceof DesignFolderFormatError)) throw err;
      console.log(pc.yellow(`⚠ ${err.message.slice("velloo: ".length)}`));
    }
    const interactive = Boolean(process.stdin.isTTY);
    const cwd = process.cwd();
    const projectRoot = args.projectRoot ? resolve(args.projectRoot) : undefined;

    // Explicit --agent wins; otherwise ask interactively (init's wiring
    // question), falling back to the project defaults when there's no TTY.
    let agents: string[];
    let manual = false;
    const local = localDesignOf(folder) !== null;
    if (args.agent) {
      agents = args.agent
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const problem = localDesignScopeProblem(folder, agents);
      if (problem) fail("connect", problem);
    } else if (interactive) {
      const wiring = await askAgentWiring({
        projectRoot: await resolveProjectRoot(folder, projectRoot),
        ampRoot: local ? undefined : (projectRoot ?? (await ampWorkspaceRoot(cwd))),
        globalOnly: local,
      });
      if (wiring === null) fail("connect", "cancelled.");
      if (wiring.agents.length === 0 && !wiring.manual) {
        console.log(pc.dim("No agents selected — nothing wired."));
        return;
      }
      manual = wiring.manual;
      agents = wiring.agents;
    } else {
      agents = local ? GLOBAL_AGENT_IDS : PROJECT_AGENT_IDS;
    }
    // `--agent manual` also just prints the config — no files written.
    if (agents.includes(MANUAL_AGENT_ID)) {
      manual = true;
      agents = agents.filter((id) => id !== MANUAL_AGENT_ID);
    }

    if (manual) {
      console.log("");
      console.log(pc.bold("  Manual MCP setup"));
      for (const line of manualSetupText().split("\n")) console.log(`  ${line}`);
      console.log("");
    }
    if (agents.length === 0) return;

    const progress = createProgress();
    progress.start("connecting agent");
    let result: Awaited<ReturnType<typeof connect>>;
    try {
      result = await connect({
        designFolder: folder,
        agents,
        projectRoot,
        cwd,
        transport: args.http ? "http" : "stdio",
        mcpUrl: args.mcpUrl,
        installSkill: args.skill,
      });
    } catch (error) {
      progress.fail("agent connection failed");
      throw error;
    }

    if (result.unknownAgents.length > 0) {
      progress.fail("agent connection failed");
      fail(
        "connect",
        `unknown agent(s): ${result.unknownAgents.join(", ")}. Valid: ${AGENT_IDS.join(", ")}.`,
      );
    }
    progress.succeed("connected agent");

    console.log("");
    console.log(pc.green("✓ Connected velloo to your agent."));
    console.log("");
    const verb = { created: "wrote   ", updated: "updated ", unchanged: "kept    " } as const;
    for (const c of result.configs) {
      console.log(`    ${verb[c.action]} ${pc.cyan(c.path)}`);
      if (c.backup)
        console.log(
          `    backup   ${pc.cyan(c.backup)} ${pc.dim("(the file as it was before Velloo changed it)")}`,
        );
    }
    if (result.plugin) {
      console.log(
        `    plugin   ${pc.cyan("velloo@velloo")} ${pc.dim(`(skills + commands + subagents — local marketplace at ${result.plugin.marketplaceDir})`)}`,
      );
      // The one write outside the project: say which file, and how to not have it.
      console.log(
        `    updated  ${pc.cyan(result.plugin.settingsPath)} ${pc.dim("(enables the plugin for your user — --no-skill skips it)")}`,
      );
    }
    if (result.dialsNoUrl.length > 0) {
      console.log(
        `    skipped  ${pc.cyan(result.dialsNoUrl.join(", "))} ${pc.dim("(its config file only starts local commands: wire it without --http)")}`,
      );
    }
    if (result.coveredByPlugin.length > 0) {
      console.log(
        `    skipped  ${pc.cyan(result.coveredByPlugin.join(", "))} ${pc.dim(`(Claude Code has the ${PUBLIC_CLAUDE_PLUGIN} plugin, which brings the server and skills)`)}`,
      );
    }
    for (const s of result.skills ?? []) {
      console.log(`    skill    ${pc.cyan(s.path ?? s.name)}`);
    }
    if (result.geminiExtension) {
      console.log(
        `    gemini   ${pc.cyan(result.geminiExtension.dir)} ${
          result.geminiExtension.linked
            ? pc.dim("(linked)")
            : pc.dim(`(link it: gemini extensions link ${result.geminiExtension.dir})`)
        }`,
      );
    }
    if (result.cursorRules?.installed && result.cursorRules.path) {
      console.log(`    rule     ${pc.cyan(result.cursorRules.path)}`);
    }
    const designArg = args.design ? ` ${shellArg(args.design)}` : "";
    console.log("");
    console.log(pc.bold("  Next"));
    if (result.transport === "http") {
      console.log(
        `    1. ${pc.cyan(`velloo mcp --http${designArg}`)} ${pc.dim("— starts the MCP server your agent dials")}`,
      );
      console.log(`    2. Restart your agent so it loads the new MCP config.`);
    } else {
      console.log(
        `    1. Restart your agent so it loads the new MCP config ${pc.dim("— it starts velloo itself")}.`,
      );
      if (result.configs.some((c) => AGENTS[c.agent]?.gui && c.action !== "unchanged")) {
        console.log(
          `       ${pc.dim(`Claude Desktop: quit it fully (${process.platform === "darwin" ? "⌘Q" : "File → Exit"}) and reopen. In a chat, ask Claude to show you a screen: it draws inline, and you can comment on it there.`)}`,
        );
      }
      let step = 2;
      // The inline view is drawn by the headless browser, and a chat has no
      // terminal to install it from when the view first asks.
      if (
        result.configs.some((c) => AGENTS[c.agent]?.gui) &&
        (await chromiumExecutable()) === null
      ) {
        console.log(
          `    ${step++}. ${pc.cyan(chromiumInstallCmd())} ${pc.dim("— the inline view in Claude Desktop is drawn with this headless browser")}`,
        );
      }
      console.log(
        `    ${step}. ${pc.cyan(`velloo run${designArg}`)} ${pc.dim("— optional: open the canvas to watch")}`,
      );
    }
    console.log("");
  },
});
