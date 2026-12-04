import { afterEach, describe, expect, test } from "bun:test";
import { isComponentNode, type Node, repoKey } from "@velloo/schema";
import { type TestContext, testContext } from "../../testing/design-folder.ts";
import { compileRestrictedJsx } from "../restricted-jsx.ts";

/**
 * An agent writing a page by hand reaches for Velloo's `<Icon name="Star">`,
 * where the same page composed from the app's file keeps `<Star />` from
 * lucide-react — so the design emits Velloo's icon instead of the app's import.
 * An icon the app's own pack exports is placed as that pack's.
 */
let t: TestContext;
afterEach(async () => {
  await t.cleanup();
});

const lucide = (name: string) => {
  const identity = { importPath: "lucide-react", exportName: name };
  return {
    id: name,
    name,
    identity,
    key: repoKey(identity),
    kind: "icon" as const,
    source: "package" as const,
    packageName: "lucide-react",
    styleProps: ["className"],
  };
};

async function compile(source: string, entries = [lucide("Star")], resolvable: string[] = []) {
  t = await testContext({ label: "app-icons", screens: { home: true } });
  const screen = t.ctx.folder.screens.get("home");
  if (!screen) throw new Error("missing screen");
  const ctx = {
    ...t.ctx,
    repo: {
      catalog: () =>
        Promise.resolve({
          entries,
          apps: [],
          byId: new Map(entries.map((entry) => [entry.id, entry])),
          byKey: new Map(entries.map((entry) => [entry.key, entry])),
        }),
      // The pack exports more icons than the app renders today.
      resolveName: (name: string) =>
        Promise.resolve(resolvable.includes(name) ? lucide(name) : null),
      host: () => undefined,
      preview: () => undefined,
      recipes: () => [],
    },
  } as never;
  const result = await compileRestrictedJsx(ctx, screen, source);
  if (!result.ok) throw new Error(result.issues.map((issue) => issue.message).join("; "));
  return result.node;
}

const children = (node: Node) => (isComponentNode(node) ? (node.children ?? []) : []);

describe("Velloo's <Icon> in a design for an app with an icon pack", () => {
  test("is the app's icon when its pack has one by that name, keeping the other props", async () => {
    const node = await compile(`<Box><Icon name="Star" className="h-4 w-4" size={16} /></Box>`);
    expect(children(node)[0]).toEqual({
      $ref: "Star",
      $repo: { importPath: "lucide-react", exportName: "Star" },
      props: { className: "h-4 w-4", size: 16 },
    });
  });

  test("keeps Velloo's 16px when no size is given, where the pack's own default is larger", async () => {
    expect(await compile(`<Icon name="Star" />`)).toMatchObject({
      $ref: "Star",
      props: { size: 16 },
    });
  });

  test("finds an icon the app doesn't render yet, written kebab-case", async () => {
    const node = await compile(
      `<Icon name="sliders-horizontal" />`,
      [lucide("Star")],
      ["SlidersHorizontal"],
    );
    expect(node).toMatchObject({
      $ref: "SlidersHorizontal",
      $repo: { importPath: "lucide-react", exportName: "SlidersHorizontal" },
    });
  });

  test("stays Velloo's Icon when the pack has no such icon, or the app has no pack", async () => {
    expect(await compile(`<Icon name="Rocket" />`)).toMatchObject({
      $ref: "Icon",
      props: { name: "Rocket" },
    });
    expect(await compile(`<Icon name="Star" />`, [])).toMatchObject({
      $ref: "Icon",
      props: { name: "Star" },
    });
  });
});
