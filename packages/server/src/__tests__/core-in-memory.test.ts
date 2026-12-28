import { afterEach, describe, expect, test } from "bun:test";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { Screen, Snippet } from "@velloo/schema";
import { createProvider as createShadcnProvider } from "@velloo/shadcn-snapshot";
import {
  collectingFolderStore,
  componentPreview,
  frameCsp,
  loadDesignFolder,
  loadDesignFolderFromFiles,
  type MutationContext,
  renderFrame,
  snippetPreview,
  specimenPreview,
  TailwindJit,
  themeByName,
  updateProps,
} from "../core.ts";
import { readDesignRules, writeDesignRules } from "../design-rules.ts";
import { designBoard, designScreen, scaffoldDesignFolder } from "../testing/design-folder.ts";

// Velloo cloud holds a design as a file map, not a folder: the same folder
// model, mutations and frame document must work with nothing on disk.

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

const scaffold = () =>
  scaffoldDesignFolder({
    screens: {
      login: designScreen("login", {
        tree: {
          $ref: "Card",
          props: { className: "p-6 rounded-3xl" },
          children: [{ $ref: "Button", props: { children: "Sign in", className: "w-full" } }],
        },
      }),
    },
    boards: { main: designBoard("main", ["login"]) },
  });

async function inMemory(files: Map<string, string>) {
  const root = "/velloo-core-test/does-not-exist";
  const folder = await loadDesignFolderFromFiles(root, files);
  const { store, changes } = collectingFolderStore(root);
  folder.store = store;
  const provider = createShadcnProvider();
  const ctx: MutationContext = {
    folder,
    providers: { default: provider },
    defaultProvider: provider,
    broadcast: () => undefined,
  };
  return { ctx, changes };
}

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  await cleanup?.();
  cleanup = null;
});

describe("the design core with nothing on disk", () => {
  test("a folder loads from a file map exactly as it does from disk", async () => {
    const scaffolded = await scaffold();
    cleanup = scaffolded.cleanup;
    const fromDisk = await loadDesignFolder(scaffolded.root, { preferences: false });
    const fromMemory = await loadDesignFolderFromFiles(
      "/memory/design",
      await filesOf(scaffolded.root),
    );
    expect(fromMemory.config).toEqual(fromDisk.config);
    expect(fromMemory.theme).toEqual(fromDisk.theme);
    expect([...fromMemory.screens]).toEqual([...fromDisk.screens]);
    expect([...fromMemory.boards]).toEqual([...fromDisk.boards]);
    expect([...fromMemory.snippets]).toEqual([...fromDisk.snippets]);
    expect([...fromMemory.themes]).toEqual([...fromDisk.themes]);
    expect([...fromMemory.annotations]).toEqual([...fromDisk.annotations]);
    expect([...fromMemory.notes]).toEqual([...fromDisk.notes]);
    expect(fromMemory.customCss).toBe(fromDisk.customCss);
  });

  test("a mutation becomes a changeset, and the frame renders it, without touching the filesystem", async () => {
    const scaffolded = await scaffold();
    cleanup = scaffolded.cleanup;
    const files = await filesOf(scaffolded.root);
    // A root that does not exist: any read or write that went to disk would fail.
    const root = "/velloo-core-test/does-not-exist";
    const folder = await loadDesignFolderFromFiles(root, files);
    const collected = collectingFolderStore(root);
    folder.store = collected.store;
    const provider = createShadcnProvider();
    const ctx: MutationContext = {
      folder,
      providers: { default: provider },
      defaultProvider: provider,
      broadcast: () => undefined,
    };

    const result = await updateProps(ctx, {
      screenId: "login",
      patches: [{ path: [0], propPatch: { children: "Continue", variant: "secondary" } }],
    });
    expect(result.ok).toBe(true);
    expect([...collected.changes.keys()]).toEqual(["screens/login.json"]);
    const written = JSON.parse(collected.changes.get("screens/login.json") ?? "{}");
    expect(written.tree.children[0].props).toMatchObject({
      children: "Continue",
      variant: "secondary",
    });
    // The changeset serializes the way the daemon writes the file.
    expect(collected.changes.get("screens/login.json")).toEndWith("}\n");
    await expect(stat(root)).rejects.toThrow();

    // Tailwind reads the design's classes from memory, and the frame shows the edit.
    const jit = new TailwindJit(
      [provider],
      join(root, "screens"),
      join(root, "snippets"),
      undefined,
      () => [],
      () => null,
      undefined,
      () =>
        [...files.entries()].map(([path, content]) => ({
          content: collected.changes.get(path) ?? content,
          extension: path.split(".").pop() ?? "json",
        })),
    );
    const snapshotCss = await jit.build();
    expect(snapshotCss).toContain("rounded-3xl");
    const screen = folder.screens.get("login");
    if (!screen) throw new Error("login screen missing");
    const html = await renderFrame(ctx, {
      screen,
      theme: themeByName(folder),
      dark: false,
      viewport: { w: 1024, h: 768 },
      snapshotCss,
      nonce: "test-nonce",
    });
    expect(html).toContain("Continue");
    expect(html).toContain('nonce="test-nonce"');
    expect(frameCsp("n1")).toContain("'nonce-n1'");
  });

  test("the design's rules are read from memory, so saving one keeps the others", async () => {
    const scaffolded = await scaffold();
    cleanup = scaffolded.cleanup;
    const files = await filesOf(scaffolded.root);
    files.set("guidance.md", "# Notes\n\n## Do's and Don'ts\n\n- Do keep one accent.\n");
    const { ctx, changes } = await inMemory(files);
    const before = await readDesignRules(ctx.folder);
    expect(before.source?.path).toBe("guidance.md");
    expect(before.rules.map((rule) => rule.text)).toEqual(["keep one accent."]);

    const saved = await writeDesignRules(ctx, {
      intent: before.intent,
      rules: [...before.rules, { kind: "dont", text: "center long text." }],
    });
    expect(saved.ok).toBe(true);
    expect(changes.get("guidance.md")).toContain("keep one accent.");
    expect(changes.get("guidance.md")).toContain("center long text.");
  });

  test("library, snippet and specimen previews are built and drawn", async () => {
    const scaffolded = await scaffold();
    cleanup = scaffolded.cleanup;
    const { ctx } = await inMemory(await filesOf(scaffolded.root));
    ctx.folder.snippets.set("hello", {
      id: "hello",
      name: "Hello",
      params: [{ name: "who", type: "string" }],
      tree: { $ref: "Text", props: { children: { $param: "who" } } },
    } as unknown as Snippet);
    const button = componentPreview(ctx, "Button", '{"variant":"outline"}');
    const snippet = snippetPreview(ctx, "hello");
    if (!button.ok || !snippet.ok) throw new Error("a preview was refused");
    const draw = (screen: Screen) =>
      renderFrame(ctx, {
        screen,
        theme: themeByName(ctx.folder),
        dark: false,
        viewport: { w: 480, h: 200 },
        snapshotCss: "",
        nonce: "n",
      });
    expect(await draw(button.value.screen)).toContain('data-variant="outline"');
    expect(await draw(snippet.value.screen)).toContain("$who");
    expect(await draw((await specimenPreview(ctx)).screen)).toContain("<body");
    expect(componentPreview(ctx, "Button", "{")).toMatchObject({ error: { status: 400 } });
    expect(snippetPreview(ctx, "gone")).toMatchObject({ error: { status: 404 } });
  });
});
