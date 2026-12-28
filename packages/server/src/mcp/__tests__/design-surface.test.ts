import { afterEach, describe, expect, test } from "bun:test";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { createProvider as createShadcnProvider } from "@velloo/shadcn-snapshot";
import { collectingFolderStore, loadDesignFolderFromFiles } from "../../core.ts";
import type { MutationContext } from "../../mutations/context.ts";
import { designBoard, designScreen, scaffoldDesignFolder } from "../../testing/design-folder.ts";
import {
  createDesignToolSurface,
  DESIGN_OPERATIONS,
  type DesignToolSurface,
} from "../design-surface.ts";

// Velloo cloud's design agent calls the guided façade over a design held as a
// file map: the local operations, limited to the ones that touch the design.

async function filesOf(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  async function walk(dir: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) await walk(abs);
      else out.set(relative(root, abs).split(sep).join("/"), await readFile(abs, "utf8"));
    }
  }
  await walk(root);
  return out;
}

const ROOT = "/velloo-design-surface-test/does-not-exist";

let surface: DesignToolSurface | null = null;
let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  await surface?.close();
  await cleanup?.();
  surface = null;
  cleanup = null;
});

async function open() {
  const scaffolded = await scaffoldDesignFolder({
    screens: {
      login: designScreen("login", {
        tree: {
          $ref: "Card",
          props: { className: "p-6" },
          children: [{ $ref: "Button", props: { children: "Sign in" } }],
        },
      }),
    },
    boards: { main: designBoard("main", ["login"]) },
  });
  cleanup = scaffolded.cleanup;
  const folder = await loadDesignFolderFromFiles(ROOT, await filesOf(scaffolded.root));
  const collected = collectingFolderStore(ROOT);
  folder.store = collected.store;
  const provider = createShadcnProvider();
  const ctx: MutationContext = {
    folder,
    providers: { default: provider },
    defaultProvider: provider,
    broadcast: () => undefined,
  };
  surface = await createDesignToolSurface(ctx);
  return { surface, changes: collected.changes };
}

const text = (result: { content: Array<{ type: string; text?: string }> }) =>
  result.content.map((part) => part.text ?? "").join("\n");

describe("the design tool surface", () => {
  test("offers read_velloo and call_velloo over exactly the design operations", async () => {
    const { surface } = await open();
    expect(surface.tools.map((t) => t.name).sort()).toEqual(["call_velloo", "read_velloo"]);
    const operations = surface.tools.flatMap((tool) => {
      const schema = tool.inputSchema as {
        properties: { operation: { enum: string[] } };
      };
      return schema.properties.operation.enum;
    });
    const offered = new Set(operations.filter((op) => op !== "operation_schema"));
    // Every allowed operation is really there: a renamed tool fails here, not in production.
    expect([...offered].sort()).toEqual([...DESIGN_OPERATIONS].sort());
  });

  test("reads and changes the design, as a changeset, without touching the filesystem", async () => {
    const { surface, changes } = await open();
    const read = await surface.call("read_velloo", {
      operation: "get_screen",
      arguments: { screenId: "login", mode: "jsx" },
    });
    expect(read.isError).not.toBe(true);
    expect(text(read)).toContain("Sign in");

    const changed = await surface.call("call_velloo", {
      operation: "update_props",
      arguments: {
        screenId: "login",
        patches: [{ path: [0], propPatch: { children: "Continue" } }],
      },
    });
    expect(changed.isError).not.toBe(true);
    expect([...changes.keys()]).toEqual(["screens/login.json"]);
    expect(changes.get("screens/login.json")).toContain("Continue");
    await expect(stat(ROOT)).rejects.toThrow();
  });

  test("operations that reach files, the repository or a browser are not there", async () => {
    const { surface } = await open();
    for (const [tool, operation] of [
      ["read_velloo", "screenshot"],
      ["read_velloo", "emit_code"],
      ["call_velloo", "import_theme"],
      ["call_velloo", "emit_theme"],
      ["call_velloo", "add_asset"],
    ] as const) {
      const result = await surface.call(tool, { operation, arguments: {} });
      expect(result.isError).toBe(true);
    }
  });

  test("compose takes JSX, never an app file", async () => {
    const { surface, changes } = await open();
    const refused = await surface.call("call_velloo", {
      operation: "compose",
      arguments: { screenId: "login", mode: "replace", file: "../../../etc/hosts" },
    });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("send the JSX itself");
    expect(changes.size).toBe(0);
  });
});
