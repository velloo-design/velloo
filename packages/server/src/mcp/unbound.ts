import { vellooCommand } from "@velloo/renderer/velloo-command";

/**
 * What `velloo mcp` serves before it knows which project it is working for.
 *
 * An agent plugin starts its MCP servers in the plugin's own folder (the Agent
 * Plugins spec requires it, and Codex and Cursor send no MCP roots or project
 * path), so a plugin-launched `velloo mcp` usually finds no design where it
 * starts. Exiting would leave the agent with a dead server it can't diagnose;
 * instead the proxy answers on its own with one tool, `open_design`, which the
 * agent calls with its working directory. The agent always knows that path.
 */

export const OPEN_DESIGN_TOOL = "open_design";

export const UNBOUND_INSTRUCTIONS =
  "Velloo (a design canvas for this project's UI) is installed, but this session is not " +
  "attached to a project yet: its MCP server started outside the project, as an agent " +
  `plugin's server does. Before any design work, call \`${OPEN_DESIGN_TOOL}\` with the ` +
  "absolute path of the project you are working in (your current working directory). It " +
  "loads the design tools and their instructions. If the user hasn't asked about design " +
  "or UI, leave this server alone.";

/** A reason longer than this (a long path, many design names) is clipped, so the advice after it stays visible. */
const MAX_REASON_CHARS = 600;

/**
 * The instructions when the agent's config names a design that isn't there.
 * Only the person can fix that config, so the agent is asked to tell them.
 */
export function missingDesignInstructions(reason: string): string {
  const why = reason.length > MAX_REASON_CHARS ? `${reason.slice(0, MAX_REASON_CHARS)}…` : reason;
  return (
    "Velloo (a design canvas for this project's UI) is running, but the design its MCP config " +
    `names could not be opened: ${why}\n\n` +
    "When the user asks about design or UI, tell them this first. If the design moved, or they " +
    `want another one, call \`${OPEN_DESIGN_TOOL}\` with the absolute path of its folder or of ` +
    "its project. That lasts for this session only: to fix it for good they run " +
    `\`${vellooCommand("connect <design folder>")}\` in the project, naming a design that exists ` +
    "(with `--agent claude-desktop` for Claude Desktop), or remove the `velloo` server from " +
    "this agent's MCP config."
  );
}

export const OPEN_DESIGN_DEFINITION = {
  name: OPEN_DESIGN_TOOL,
  title: "Open a project's design",
  annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
  description:
    "Attach this session to the Velloo design of a project and load the design tools. Pass " +
    "the absolute path of the project you are working in (your current working directory), " +
    "or of a design folder. When the folder has no design yet, the result says how to create one.",
  inputSchema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Absolute path of the project folder (or a design folder inside it).",
      },
    },
    required: ["path"],
  },
} as const;

/** What the caller's `open` hook answers: a daemon to bind to, or why not. */
export type OpenDesignResult = { url: string; name: string } | { error: string };
