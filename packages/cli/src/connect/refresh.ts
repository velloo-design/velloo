import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { AGENTS } from "./agents.ts";
import { installCursorRules } from "./cursor-rules.ts";
import { guiLaunch, launchOf } from "./gui-launch.ts";
import { installClaudePlugin, installGeminiExtension } from "./plugin.ts";
import { installSkills } from "./skill.ts";
import { writeAgentConfig } from "./write-config.ts";

export interface RefreshResult {
  /** Human-readable lines describing what was brought up to date. */
  refreshed: string[];
}

/**
 * Re-install the agent-facing guidance this velloo ships — the Claude plugin,
 * the neutral `.agents/skills/` copies, the Gemini extension, the Cursor rule —
 * for whatever is *already* installed.
 *
 * Upgrading the binary moves the skills and the plugin forward too, and a stale
 * skill is worse than a missing one: it keeps confidently describing tools and
 * workflows that changed underneath it. So `velloo upgrade` refreshes them
 * alongside the folder format.
 *
 * Strictly a refresh, never a new wiring: each artifact is rewritten only where
 * one already exists. Upgrading a folder is not consent to start configuring an
 * agent the user never connected — that stays `velloo connect`.
 */
export async function refreshAgentArtifacts(opts: {
  projectRoots: string[];
  designFolder: string;
  homeDir?: string;
}): Promise<RefreshResult> {
  const homeDir = opts.homeDir ?? homedir();
  const refreshed: string[] = [];

  if (existsSync(join(homeDir, ".velloo", "claude-plugins", "plugins", "velloo"))) {
    const plugin = await installClaudePlugin(homeDir);
    if (plugin) refreshed.push(`claude plugin (${plugin.marketplaceDir})`);
  }

  for (const projectRoot of opts.projectRoots) {
    const skillsDir = join(projectRoot, ".agents", "skills");
    if (existsSync(skillsDir)) {
      const skills = await installSkills(projectRoot);
      if (skills.length > 0) refreshed.push(`${skills.length} skills (${skillsDir})`);
    }
  }

  if (existsSync(join(homeDir, ".velloo", "gemini-extension"))) {
    const ext = await installGeminiExtension(homeDir);
    if (ext) refreshed.push(`gemini extension (${ext.dir})`);
  }

  for (const projectRoot of opts.projectRoots) {
    const cursorRule = join(projectRoot, ".cursor", "rules", "velloo.mdc");
    if (existsSync(cursorRule)) {
      const rules = await installCursorRules(projectRoot, opts.designFolder);
      if (rules.installed && rules.path) refreshed.push(`cursor rule (${rules.path})`);
    }
  }

  const desktop = await refreshGuiEntries(homeDir);
  refreshed.push(...desktop.map((path) => `Claude Desktop config (${path})`));

  return { refreshed };
}

/**
 * Point each GUI app's existing Velloo entry at this Velloo. Its command is an
 * absolute path, and one that names a version keeps starting that version
 * after an upgrade; `velloo mcp` and the design it pins stay as they were.
 * Entries that start Velloo some other way are left alone. Returns the files
 * rewritten.
 */
export async function refreshGuiEntries(homeDir: string, launch = guiLaunch()): Promise<string[]> {
  if (!launch) return [];
  const rewritten: string[] = [];
  for (const agent of Object.values(AGENTS)) {
    if (!agent.gui) continue;
    const path = agent.path(".", homeDir);
    let entry: unknown;
    try {
      entry = (JSON.parse(await readFile(path, "utf8")) as { mcpServers?: { velloo?: unknown } })
        .mcpServers?.velloo;
    } catch {
      continue;
    }
    if (!isStdioEntry(entry)) continue;
    const current = launchOf(entry);
    if (!current) continue;
    const args = [...launch.args, ...current.rest];
    if (entry.command === launch.command && args.join("\0") === entry.args.join("\0")) continue;
    const written = await writeAgentConfig(
      ".",
      agent,
      { transport: "stdio", command: launch.command, args },
      homeDir,
    );
    if (written.action !== "unchanged") rewritten.push(path);
  }
  return rewritten;
}

function isStdioEntry(value: unknown): value is { command: string; args: string[] } {
  if (value === null || typeof value !== "object") return false;
  const { command, args } = value as { command?: unknown; args?: unknown };
  return (
    typeof command === "string" &&
    Array.isArray(args) &&
    args.every((arg) => typeof arg === "string")
  );
}
