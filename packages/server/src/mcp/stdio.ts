import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";

/**
 * The largest message an agent may send. The SDK's stdio default is 10 MB, and
 * past it the whole session closes: `upload_asset` carries an image as base64
 * in one message, so a large photo would end the conversation's connection.
 */
export const MAX_MCP_MESSAGE_BYTES = 128 * 1024 * 1024;

/** The transport to the agent that spawned this process. */
export function agentStdio(): StdioServerTransport {
  return new StdioServerTransport(process.stdin, process.stdout, {
    maxBufferSize: MAX_MCP_MESSAGE_BYTES,
  });
}
