import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { shellArg } from "@velloo/renderer/velloo-command";
import { designArgumentFor } from "./project-root.ts";

export interface CursorRulesResult {
  installed: boolean;
  path?: string | undefined;
  reason?: string | undefined;
}

/**
 * Cursor's equivalent of the Claude skill: a project rule at
 * `.cursor/rules/velloo.mdc` that tells the agent the velloo MCP exists and
 * how to drive it. Mirrors the skill's intent in Cursor's MDC format; the
 * authoritative tool reference is still the MCP server's `initialize` output.
 */
export async function installCursorRules(
  projectRoot: string,
  designFolder: string,
): Promise<CursorRulesResult> {
  const pinned = await designArgumentFor(projectRoot, designFolder);
  const arg = pinned ? ` ${shellArg(pinned)}` : "";
  const body = `---
description: Drive UI design through the Velloo MCP server (a local design canvas backed by this project's shadcn components).
alwaysApply: false
---

# Velloo design

Velloo is a local, code-shaped design canvas exposed over MCP. ${
    pinned
      ? `The design folder for this project is \`${pinned}\`.`
      : "`velloo design list` shows this project's designs; the MCP server's instructions say which one a session is on."
  }

- Cursor starts the velloo MCP server itself (wired as \`velloo mcp\`), so the
  tools are available once the MCP config is loaded — nothing to start first. If
  they're missing, ask the user to run \`velloo connect${arg}\` and
  restart Cursor. To watch the canvas, the user runs \`velloo run${arg}\`
  (stays in the foreground; \`b\` background, \`s\` stop, \`o\` open). If you start
  it yourself, pass \`--background\` so you aren't stuck in that session. It
  prints the canvas URL (defaults to \`:7300\`, or a free port if that's taken,
  so don't assume 7300). When a canvas is already up, the server's
  \`initialize\` instructions hand you its live URL.
- You are the designer: compose screens from the project's shadcn components via
  the velloo MCP tools, verify visually with \`screenshot\`, then \`emit_code\` to
  turn a design into real code in this project's conventions.
- Read the server's \`initialize\` instructions — they are the authoritative tool
  reference; this rule is just the pointer.
- Designs are static on the canvas (no handlers, routing, or data fetching);
  write those when you implement.
`;
  const dest = join(projectRoot, ".cursor", "rules", "velloo.mdc");
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, body, "utf8");
  return { installed: true, path: dest };
}
