import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import type { DaemonContext, MutationContext } from "../mutations/context.ts";
import type { TailwindJit } from "../styles/tailwind-jit.ts";
import { applyMcpToolSurface } from "./surface.ts";
import { applyToolPolicy } from "./tool-policy.ts";
import { registerBatchTool } from "./tools/batch.ts";
import { registerComposeTool } from "./tools/compose.ts";
import { registerDesignLanguageTools } from "./tools/design-language.ts";
import { registerDiscoveryTools } from "./tools/discovery.ts";
import { registerMutationTools } from "./tools/mutations.ts";
import { registerNoteTools } from "./tools/notes.ts";
import type { McpResult } from "./tools/result.ts";
import { registerThemeTools } from "./tools/theme.ts";

/**
 * Velloo's guided tool surface — `read_velloo` and `call_velloo` — over a
 * design held anywhere a {@link MutationContext} can be built, without a
 * daemon: what Velloo cloud's design agent calls.
 *
 * It is the local façade itself, so an agent gets the same operations,
 * argument repair, schema help and errors it gets from `velloo mcp`. What
 * differs is what is offered: only {@link DESIGN_OPERATIONS}, the operations
 * that read or change the design. Nothing that reads a file, the app's
 * repository or a browser, emits code, or reaches the network is registered,
 * so an agent on this surface cannot read or change application code.
 */
export const DESIGN_OPERATIONS = [
  // Reads.
  "list_boards",
  "get_board",
  "list_screens",
  "get_screen",
  "get_snippet",
  "list_components",
  "get_theme",
  "list_themes",
  "score_theme_contrast",
  "list_annotations",
  "list_notes",
  // Screens, boards and frames.
  "add_screen",
  "update_screen",
  "remove_screen",
  "add_board",
  "update_board",
  "remove_board",
  "reorder_boards",
  "update_viewport_presets",
  "add_frame",
  "update_frame",
  "remove_frame",
  "connect_frames",
  // Trees.
  "compose",
  "update_props",
  "move_node",
  "remove_node",
  "set_node_id",
  "batch",
  // Snippets.
  "add_snippet",
  "update_snippet",
  "remove_snippet",
  "update_snippet_instance",
  // Theme and design language.
  "set_theme",
  "add_theme",
  "update_theme",
  "remove_theme",
  "set_design_language",
  // Annotations and notes.
  "add_annotation",
  "update_annotation",
  "remove_annotation",
  "add_note",
  "update_note",
  "remove_note",
] as const;

export type DesignSurfaceTool = "read_velloo" | "call_velloo";

export interface DesignToolSurface {
  /** The two tools as an agent is given them: name, description, JSON Schema input. */
  tools: Array<{ name: DesignSurfaceTool; description: string; inputSchema: unknown }>;
  /** Run one call the agent made. Errors come back as an `isError` result, as over MCP. */
  call(tool: DesignSurfaceTool, args: unknown): Promise<McpResult>;
  close(): Promise<void>;
}

export async function createDesignToolSurface(
  ctx: MutationContext,
  opts: { jit?: TailwindJit } = {},
): Promise<DesignToolSurface> {
  const allowed = new Set<string>(DESIGN_OPERATIONS);
  const mcp = new McpServer({ name: "velloo", version: "1.0.0" });
  const surface = applyMcpToolSurface(
    mcp,
    { mode: "guided" },
    () =>
      [...ctx.folder.boards.values()].flatMap((board) =>
        board.frames.map((frame) => ({
          boardId: board.id,
          frameId: frame.id,
          screenId: frame.screen,
        })),
      ),
    (operation) => allowed.has(operation),
  );
  applyToolPolicy(mcp);
  // The daemon's registrations take its context for the repository and file
  // tools they also register; those are not allowed here, and what is reads
  // only the design.
  const daemonView = ctx as DaemonContext;
  registerDiscoveryTools(mcp, daemonView);
  registerComposeTool(mcp, ctx, opts.jit);
  registerMutationTools(mcp, daemonView, opts.jit);
  registerThemeTools(mcp, ctx);
  registerDesignLanguageTools(mcp, ctx);
  registerNoteTools(mcp, ctx);
  registerBatchTool(mcp, ctx, opts.jit);
  surface.finish();

  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverSide);
  const client = new Client({ name: "velloo-cloud", version: "1.0.0" });
  await client.connect(clientSide);
  const listed = await client.listTools();
  // Only the two façades: a plan would mix reads and changes in one call, and
  // the cloud tracks what each call read to guard what the next one changes.
  const tools = listed.tools
    .filter((tool): tool is typeof tool & { name: DesignSurfaceTool } =>
      ["read_velloo", "call_velloo"].includes(tool.name),
    )
    .map((tool) => ({
      name: tool.name,
      description: tool.description ?? "",
      inputSchema: tool.inputSchema,
    }));

  return {
    tools,
    async call(tool, args) {
      const input = (args ?? {}) as Record<string, unknown>;
      // compose's `file` is an app file to read; the app is never here.
      const target = input.arguments as Record<string, unknown> | undefined;
      if (input.operation === "compose" && target && "file" in target) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                kind: "InvalidOperationArguments",
                operation: "compose",
                problem:
                  "There are no app files here: send the JSX itself in `jsx` instead of a `file`.",
              }),
            },
          ],
        };
      }
      return (await client.callTool({ name: tool, arguments: input })) as McpResult;
    },
    async close() {
      await client.close();
      await mcp.close();
    },
  };
}
