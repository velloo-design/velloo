import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * An agent's config outlives the design it names: Claude Desktop's is pinned to
 * an absolute path, a project's `.mcp.json` to a name in `velloo.json`. When
 * that design is deleted the server must still start — one that exits shows up
 * as a failure notification on every launch, with no way to learn why.
 */

const cliPath = resolve(import.meta.dir, "../cli.ts");

let tmp: string;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "velloo-mcp-missing-"));
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

/** What an agent gets back from `velloo mcp <design>`: its instructions and tools. */
async function session(design: string): Promise<{ instructions: string; tools: string[] }> {
  const proc = Bun.spawn([process.execPath, cliPath, "mcp", design], {
    cwd: tmp,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
    env: { ...process.env, VELLOO_DAEMONS_PATH: join(tmp, "daemons.json") },
  });
  const send = (msg: object) => proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
  send({
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "missing-design-test", version: "0.0.0" },
    },
  });
  send({ id: 2, method: "tools/list" });
  proc.stdin.flush();
  const decoder = new TextDecoder();
  const replies: { id: number; result: Record<string, unknown> }[] = [];
  let buffered = "";
  try {
    for await (const chunk of proc.stdout) {
      const lines = (buffered + decoder.decode(chunk, { stream: true })).split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) replies.push(JSON.parse(line));
      if (replies.length >= 2) break;
    }
  } finally {
    proc.kill();
    await proc.exited;
  }
  const result = (id: number) => replies.find((reply) => reply.id === id)?.result ?? {};
  return {
    instructions: String(result(1).instructions),
    tools: ((result(2).tools ?? []) as { name: string }[]).map((tool) => tool.name),
  };
}

describe("velloo mcp on a design that isn't there", () => {
  test("a deleted folder: starts, says so, and leaves the folder deleted", async () => {
    const gone = join(tmp, "gone-design");
    const { instructions, tools } = await session(gone);
    expect(instructions).toContain(gone);
    expect(tools).toEqual(["open_design"]);
    expect(existsSync(gone)).toBe(false);
  }, 30_000);

  test("a name whose velloo.json entry points nowhere starts the same way", async () => {
    await writeFile(join(tmp, "velloo.json"), JSON.stringify({ designs: ["web"] }));
    const { instructions, tools } = await session("web");
    expect(instructions).toContain("could not be opened");
    expect(tools).toEqual(["open_design"]);
    expect(existsSync(join(tmp, "web"))).toBe(false);
  }, 30_000);
});
