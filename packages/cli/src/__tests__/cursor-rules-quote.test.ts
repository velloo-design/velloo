import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shellArg } from "@velloo/renderer/velloo-command";
import { installCursorRules } from "../connect/cursor-rules.ts";

/**
 * The hint commands printed to the user must survive pasting into a shell, so
 * a design argument that is a path with a space gets quoted. The Cursor rules
 * embed the same `velloo connect` / `velloo run` commands.
 */

let projectRoot = "";

beforeEach(async () => {
  projectRoot = await mkdtemp(join(tmpdir(), "velloo-cursor-rules-quote-"));
});

afterEach(async () => {
  await rm(projectRoot, { recursive: true, force: true });
});

describe("installCursorRules", () => {
  test("quotes a design argument with a space in the embedded commands", async () => {
    const result = await installCursorRules(projectRoot, join(projectRoot, "My Designs", "web"));
    expect(result.installed).toBe(true);
    const body = await readFile(result.path ?? "", "utf8");
    expect(body).toContain(`velloo connect ${shellArg("My Designs/web")}`);
    expect(body).toContain(`velloo run ${shellArg("My Designs/web")}`);
  });

  test("leaves a plain design name unquoted", async () => {
    const result = await installCursorRules(projectRoot, join(projectRoot, "web"));
    const body = await readFile(result.path ?? "", "utf8");
    expect(body).toContain("velloo connect web");
    expect(body).toContain("velloo run web");
    expect(body).not.toMatch(/velloo connect ['"]web['"]/);
  });
});
