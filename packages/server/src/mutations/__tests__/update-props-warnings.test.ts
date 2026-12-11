import { afterEach, describe, expect, test } from "bun:test";
import { createProvider as createNoneProvider } from "@velloo/provider-none";
import { unwrap } from "@velloo/result";
import type { Screen } from "@velloo/schema";
import { designConfig, type TestContext, testContext } from "../../testing/design-folder.ts";
import { updateProps } from "../index.ts";

/**
 * `propPatch` sets each prop whole — the canvas inspector writes the complete
 * `style` object on every edit and relies on that to delete a key — so the
 * writes that probably weren't meant come back as warnings, not as changes.
 */

const page: Screen = {
  id: "home",
  name: "Home",
  tree: {
    $ref: "Box",
    props: { style: { width: "100%", margin: "0 auto" } },
    children: [],
  },
};

let t: TestContext;
afterEach(() => t.cleanup());

describe("update_props warnings", () => {
  test("a style on a path that finds no node reports the path, not the style's shape", async () => {
    t = await testContext({ label: "update-props-path", screens: { home: page } });
    // The root counted as index 0, on a Tailwind screen, with a CSS object.
    const result = await updateProps(t.ctx, {
      screenId: "home",
      patches: [{ path: [0, 1], style: { backgroundImage: "none" } }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("InvalidPath");
      expect(JSON.stringify(result.error)).not.toContain("className string");
    }
  });

  test("an object prop replaced whole names the keys it dropped", async () => {
    t = await testContext({ label: "update-props-warn", screens: { home: page } });
    const result = unwrap(
      await updateProps(t.ctx, {
        screenId: "home",
        patches: [{ path: [], propPatch: { style: { maxWidth: 1104 } } }],
      }),
    );
    // The semantics stay replacement; the agent is told what that cost.
    expect(t.ctx.folder.screens.get("home")?.tree).toMatchObject({
      props: { style: { maxWidth: 1104 } },
    });
    expect(result.warnings).toEqual([expect.stringContaining("dropping `width`, `margin`")]);
    // A CSS object sent as a Tailwind screen's `style` lands on the inline prop, merging.
    expect(result.warnings?.[0]).toContain("which merges key by key");
  });

  test("points at the merging `style` channel where it writes that prop", async () => {
    t = await testContext({
      label: "update-props-warn",
      provider: createNoneProvider(),
      config: designConfig({
        library: { id: "none", version: "t", source: "binary", componentsPath: "binary" },
        styling: { framework: "none" },
      }),
      screens: { home: page },
    });
    const result = unwrap(
      await updateProps(t.ctx, {
        screenId: "home",
        patches: [{ path: [], propPatch: { style: { maxWidth: 1104 } } }],
      }),
    );
    expect(result.warnings?.[0]).toContain("which merges key by key");
  });

  test("keeping every key, or clearing the prop, is not a warning", async () => {
    t = await testContext({ label: "update-props-warn", screens: { home: page } });
    const kept = unwrap(
      await updateProps(t.ctx, {
        screenId: "home",
        patches: [
          { path: [], propPatch: { style: { width: "100%", margin: "0 auto", maxWidth: 1104 } } },
        ],
      }),
    );
    expect(kept.warnings).toBeUndefined();
    const cleared = unwrap(
      await updateProps(t.ctx, {
        screenId: "home",
        patches: [{ path: [], propPatch: { style: null } }],
      }),
    );
    expect(cleared.warnings).toBeUndefined();
  });

  test("an empty propPatch says nothing changed", async () => {
    t = await testContext({ label: "update-props-warn", screens: { home: page } });
    const result = unwrap(
      await updateProps(t.ctx, { screenId: "home", patches: [{ path: [], propPatch: {} }] }),
    );
    expect(result.warnings).toEqual(["[] propPatch is empty — nothing changed on this node."]);
  });
});
