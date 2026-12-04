import { beforeEach, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProvider as createMuiProvider } from "@velloo/provider-mui";
import type { Screen } from "@velloo/schema";
import { createProvider as createShadcnProvider } from "@velloo/shadcn-snapshot";
import type { ActivityEvent } from "../../activity.ts";
import { type DesignFolder, loadDesignFolder } from "../../design-folder.ts";
import { designTheme } from "../../testing/design-folder.ts";
import type { WatchEvent } from "../../watcher.ts";
import { type MutationContext, updateProps } from "../index.ts";

/**
 * `update_props`'s `style` channel routes a payload through the screen's
 * *native* channel: a className string on a Tailwind (shadcn) folder, an `sx`
 * object on a MUI folder. It rejects a payload whose shape doesn't fit.
 *
 * This was its own `set_style` tool until the MCP consolidation; folding it
 * into `update_props` is what makes it batchable and lets one call change props
 * and style together (see the last test).
 */

const sampleTheme = designTheme({
  colors: {
    background: "#fff",
    foreground: "#111",
    primary: { DEFAULT: "#4f46e5", foreground: "#fff" },
  },
});

const config = {
  schemaVersion: 4,
  name: "test",
  toolVersion: "0.1.0",
  libraries: {
    shadcn: {
      id: "shadcn-upstream",
      version: "test",
      source: "binary",
      componentsPath: "binary",
    },
    mui: { id: "mui", version: "6", source: "binary", componentsPath: "binary" },
  },
  defaultLibrary: "shadcn",
  viewportPresets: [{ name: "Desktop", w: 1440, h: 900 }],
};

const shadcnScreen: Screen = {
  id: "dashboard",
  name: "Dashboard",
  library: "shadcn",
  tree: { $ref: "Card", props: { className: "p-4" }, children: [] },
};

const muiScreen: Screen = {
  id: "panel",
  name: "Panel",
  library: "mui",
  tree: { $ref: "Card", props: { variant: "outlined" }, children: [] },
};

let folder: DesignFolder;
let ctx: MutationContext;

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

const shadcnProvider = createShadcnProvider();
const muiProvider = createMuiProvider();

beforeEach(async () => {
  const tmp = join(
    tmpdir(),
    `velloo-setstyle-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  await mkdir(join(tmp, ".design"), { recursive: true });
  await mkdir(join(tmp, "theme"), { recursive: true });
  await mkdir(join(tmp, "screens"), { recursive: true });
  await writeJson(join(tmp, ".design/config.json"), config);
  await writeJson(join(tmp, "theme/default.json"), sampleTheme);
  await writeJson(join(tmp, "screens/dashboard.json"), shadcnScreen);
  await writeJson(join(tmp, "screens/panel.json"), muiScreen);
  folder = await loadDesignFolder(tmp);
  const events: (WatchEvent | ActivityEvent)[] = [];
  ctx = {
    folder,
    providers: { shadcn: shadcnProvider, mui: muiProvider },
    defaultProvider: shadcnProvider,
    broadcast: (e) => events.push(e),
  };
});

function rootProps(screenId: string): Record<string, unknown> | undefined {
  const s = ctx.folder.screens.get(screenId);
  return (s?.tree as { props?: Record<string, unknown> } | undefined)?.props;
}

describe("update_props style channel — Tailwind (shadcn)", () => {
  test("a className string replaces the node's className", async () => {
    const r = await updateProps(ctx, {
      screenId: "dashboard",
      patches: [{ path: [], style: "flex gap-4 p-6" }],
    });
    expect(r.ok).toBe(true);
    expect(rootProps("dashboard")?.className).toBe("flex gap-4 p-6");
  });

  test("a CSS object on a Tailwind folder lands as the inline style prop, and says so", async () => {
    const before = rootProps("dashboard")?.className;
    const r = await updateProps(ctx, {
      screenId: "dashboard",
      patches: [{ path: [], style: { letterSpacing: "-0.02em" } }],
    });
    expect(r.ok).toBe(true);
    expect(rootProps("dashboard")?.style).toEqual({ letterSpacing: "-0.02em" });
    expect(rootProps("dashboard")?.className).toBe(before);
    if (r.ok) expect(r.value.warnings?.join(" ")).toContain("inline `style` prop");
  });

  test("an empty string clears className", async () => {
    const r = await updateProps(ctx, { screenId: "dashboard", patches: [{ path: [], style: "" }] });
    expect(r.ok).toBe(true);
    expect(rootProps("dashboard")?.className).toBeUndefined();
  });
});

describe("update_props style channel — sx (MUI)", () => {
  test("an object payload lands on the sx prop", async () => {
    const r = await updateProps(ctx, {
      screenId: "panel",
      patches: [{ path: [], style: { display: "flex", gap: 2, p: 3 } }],
    });
    expect(r.ok).toBe(true);
    expect(rootProps("panel")?.sx).toEqual({ display: "flex", gap: 2, p: 3 });
    // The framework-native channel must not write className on a MUI folder.
    expect(rootProps("panel")?.className).toBeUndefined();
  });

  test("a second call merges shallowly; inner null removes one key", async () => {
    await updateProps(ctx, {
      screenId: "panel",
      patches: [{ path: [], style: { display: "flex", gap: 2 } }],
    });
    const r = await updateProps(ctx, {
      screenId: "panel",
      patches: [{ path: [], style: { gap: null, p: 4 } }],
    });
    expect(r.ok).toBe(true);
    expect(rootProps("panel")?.sx).toEqual({ display: "flex", p: 4 });
  });

  test("a string payload is rejected on a MUI folder", async () => {
    const r = await updateProps(ctx, { screenId: "panel", patches: [{ path: [], style: "p-6" }] });
    expect(r.ok).toBe(false);
    if (!r.ok && r.error.kind === "BadRequest") expect(r.error.message).toContain("object");
  });

  test("style: null clears the sx prop entirely", async () => {
    await updateProps(ctx, {
      screenId: "panel",
      patches: [{ path: [], style: { display: "flex" } }],
    });
    const r = await updateProps(ctx, { screenId: "panel", patches: [{ path: [], style: null }] });
    expect(r.ok).toBe(true);
    expect(rootProps("panel")?.sx).toBeUndefined();
  });
});

describe("update_props applies propPatch and style in one call", () => {
  test("both channels land, and the style routes to the framework's prop", async () => {
    const r = await updateProps(ctx, {
      screenId: "panel",
      patches: [{ path: [], propPatch: { elevation: 2 }, style: { display: "flex", gap: 2 } }],
    });
    expect(r.ok).toBe(true);
    expect(rootProps("panel")?.elevation).toBe(2);
    expect(rootProps("panel")?.sx).toEqual({ display: "flex", gap: 2 });
  });

  test("a style payload that doesn't fit the channel rejects the whole call", async () => {
    const before = rootProps("panel")?.sx;
    const r = await updateProps(ctx, {
      screenId: "panel",
      patches: [{ path: [], propPatch: { id: "hero" }, style: "flex gap-4" }],
    });
    expect(r.ok).toBe(false);
    // The propPatch must not have been written either.
    expect(rootProps("panel")?.id).toBeUndefined();
    expect(rootProps("panel")?.sx).toEqual(before);
  });
});
