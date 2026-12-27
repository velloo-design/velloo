import type { McpServer, RegisteredTool } from "@modelcontextprotocol/server";

type ToolHandler = (args: unknown, ctx: unknown) => unknown;

/** `registerTool` as a wrapper sees it: its overloads infer from schemas a wrapper only passes on. */
type RegisterTool = (
  name: string,
  config: Record<string, unknown>,
  handler: ToolHandler,
) => RegisteredTool;

/**
 * Replace `registerTool` with what `wrap` makes of the current one. Wrappers
 * chain: each has to return what the one it wraps returned.
 */
export function wrapRegisterTool(
  mcp: McpServer,
  wrap: (register: RegisterTool) => RegisterTool,
): void {
  const holder = mcp as unknown as { registerTool: RegisterTool };
  holder.registerTool = wrap(holder.registerTool.bind(mcp));
}
