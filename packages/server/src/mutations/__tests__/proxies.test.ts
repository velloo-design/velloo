import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ComponentNode, Node, Screen, Snippet } from "@velloo/schema";
import type { RepoCatalogEntry } from "../../repo/catalog.ts";
import { designConfig, type TestContext, testContext } from "../../testing/design-folder.ts";
import { addNode, addSnippet, removeSnippet, updateSnippet } from "../index.ts";
import { componentsNeedingProxy } from "../proxies.ts";

/**
 * A component that can't render outside the app shows as an empty frame in a
 * share, so a share of one is refused. A proxy is how a design answers that:
 * declared once, on the snippet, and carried by every element it stands for.
 */

const CARD = { importPath: "@/components/ai-card", exportName: "AiCard" };
const KEY = "repo::@/components/ai-card#AiCard";
const entry = { id: "AiCard", key: KEY, name: "AiCard", identity: CARD, props: [], styleProps: [] };

let t: TestContext;

const card = (props: Record<string, unknown> = {}): Node =>
  ({ $ref: "AiCard", $repo: CARD, props, children: [] }) as unknown as Node;
const box = (...children: Node[]): Node => ({ $ref: "Box", props: {}, children }) as Node;
const proxiesOn = (screenId: string): Array<string | undefined> =>
  ((t.folder.screens.get(screenId) as Screen).tree as ComponentNode).children?.map(
    (child) => (child as ComponentNode).$repo?.proxy,
  ) ?? [];

beforeEach(async () => {
  t = await testContext({ config: designConfig({}) });
  const known = new Map([["AiCard", entry as unknown as RepoCatalogEntry]]);
  t.ctx.repo = {
    catalog: async () => ({
      entries: [...known.values()],
      byId: known,
      byKey: new Map([[KEY, entry as unknown as RepoCatalogEntry]]),
      apps: [],
      warnings: [],
    }),
    resolveName: async () => null,
  } as unknown as NonNullable<typeof t.ctx.repo>;
  for (const id of ["home", "queue"]) {
    t.folder.screens.set(id, { id, name: id, tree: box(card(), card()) } as Screen);
  }
});
afterEach(() => t.cleanup());

async function declare(id: string): Promise<Snippet> {
  const added = await addSnippet(t.ctx, {
    name: id,
    id,
    params: [{ name: "title", type: "string", default: "Summary" }],
    tree: box(),
    proxyFor: "AiCard",
  });
  if (!added.ok) throw new Error(JSON.stringify(added.error));
  return added.value.snippet;
}

describe("a snippet declared as a component's proxy", () => {
  test("is drawn by every element already in the design, and each one added later", async () => {
    expect((await declare("ai-card")).proxyFor).toBe(KEY);
    expect(proxiesOn("home")).toEqual(["ai-card", "ai-card"]);
    expect(proxiesOn("queue")).toEqual(["ai-card", "ai-card"]);

    const added = await addNode(t.ctx, {
      screenId: "home",
      parentPath: [],
      componentRef: "AiCard",
      repo: CARD,
    } as unknown as Parameters<typeof addNode>[1]);
    expect(added.ok).toBe(true);
    expect(proxiesOn("home")).toEqual(["ai-card", "ai-card", "ai-card"]);
  });

  test("replaces the one declared before it, and can be withdrawn", async () => {
    await declare("first");
    await declare("second");
    expect(proxiesOn("home")).toEqual(["second", "second"]);
    expect(t.folder.snippets.get("first")?.proxyFor).toBeUndefined();

    await updateSnippet(t.ctx, { snippetId: "second", patch: { proxyFor: null } });
    expect(proxiesOn("home")).toEqual([undefined, undefined]);
    expect((await removeSnippet(t.ctx, { snippetId: "second" })).ok).toBe(true);
  });

  test("can't be removed while an element draws it", async () => {
    await declare("ai-card");
    const removed = await removeSnippet(t.ctx, { snippetId: "ai-card" });
    expect(removed).toMatchObject({
      ok: false,
      error: { kind: "SnippetInUse", screenIds: ["home", "queue"] },
    });
  });

  test("can't be drawn with the component itself, or stand in for one the app doesn't have", async () => {
    const own = await addSnippet(t.ctx, { name: "Loop", tree: box(card()), proxyFor: "AiCard" });
    expect(own).toMatchObject({ ok: false, error: { kind: "BadRequest" } });
    const unknown = await addSnippet(t.ctx, { name: "Gone", tree: box(), proxyFor: "Nope" });
    expect(unknown).toMatchObject({ ok: false, error: { kind: "BadRequest" } });
    expect(t.folder.snippets.size).toBe(0);

    await declare("ai-card");
    const later = await updateSnippet(t.ctx, {
      snippetId: "ai-card",
      patch: { tree: box(card()) },
    });
    expect(later).toMatchObject({ ok: false, error: { kind: "BadRequest" } });
  });
});

test("only a component found unable to render, with nothing standing in, needs a proxy", async () => {
  const home = () => [t.folder.screens.get("home")];
  expect(componentsNeedingProxy(t.ctx, home())).toEqual([]);
  t.ctx.canvasBundler = {
    runtimeForComponents: (ids: string[]) => ids.map((id) => ({ id, status: "unavailable" })),
  } as unknown as NonNullable<typeof t.ctx.canvasBundler>;
  expect(componentsNeedingProxy(t.ctx, home())).toEqual(["AiCard"]);
  await declare("ai-card");
  expect(componentsNeedingProxy(t.ctx, home())).toEqual([]);
});
