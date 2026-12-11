#!/usr/bin/env bun
import { registerVellooVersion } from "@velloo/renderer/velloo-command";
import { defineCommand, runMain } from "citty";
import { COMMANDS } from "./commands/registry.ts";
import { maybeNotifyAboutUpdate } from "./update.ts";
import { TOOL_VERSION } from "./version.ts";

// Hints the server and commands print ("run `velloo …`") pin an npx command to
// this version when no `velloo` is on PATH — the plugin install.
registerVellooVersion(TOOL_VERSION);

const main = defineCommand({
  meta: {
    name: "velloo",
    version: TOOL_VERSION,
    description: "Open-source, local-first canvas for agent-driven design.",
  },
  subCommands: COMMANDS,
});

await runMain(main);

// Every command that returns to a prompt gets the notice. `mcp` and `__daemon`
// own their stdio (one speaks a protocol on it, the other is detached);
// interactive `run` doesn't return until the user quits the canvas session, so
// the notice would land after they're already done — the canvas itself carries
// the news there; and `upgrade` is the thing being suggested.
const command = process.argv[2];
if (!["mcp", "__daemon", "__update_check", "run", "upgrade"].includes(command ?? "")) {
  await maybeNotifyAboutUpdate();
}
