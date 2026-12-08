import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { designConfig } from "../../testing/design-folder.ts";
import { agentCwd } from "../launch.ts";

const parent = realpathSync(mkdtempSync(join(tmpdir(), "velloo-launch-")));
const root = join(parent, "design");
mkdirSync(join(parent, "web"), { recursive: true });

test("a session works in the app the design is bound to", () => {
  const config = { ...designConfig(), hostApp: { root: "../web" } };
  expect(agentCwd({ root, config })).toBe(join(parent, "web"));
});

test("an app that was moved or deleted leaves the session in the folder's parent", () => {
  const config = { ...designConfig(), hostApp: { root: "../gone" } };
  expect(agentCwd({ root, config })).toBe(parent);
});
