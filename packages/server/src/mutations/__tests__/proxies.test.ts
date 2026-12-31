import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ComponentNode, Node, Screen, Snippet } from "@velloo/schema";
import type { RepoCatalogEntry } from "../../repo/catalog.ts";
import { designConfig, type TestContext, testContext } from "../../testing/design-folder.ts";
import { runBatch } from "../batch.ts";
import { addNode, addSnippet, removeSnippet, updateSnippet } from "../index.ts";
import { componentsNeedingProxy, shareAdvice } from "../proxies.ts";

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

  test("leaves no element drawing it when the batch that declared it is rolled back", async () => {
    const earlier = await declare("earlier");
    const out = await runBatch(t.ctx, [
      {
        tool: "add_snippet",
        args: { name: "Later", id: "later", tree: box(), proxyFor: "AiCard" },
      },
      { tool: "remove_screen", args: { screenId: "nope" } },
    ]);
    expect(out).toMatchObject({ completed: 1, rolledBack: true });
    expect(t.folder.snippets.has("later")).toBe(false);
    expect(t.folder.snippets.get(earlier.id)?.proxyFor).toBe(KEY);
    for (const id of ["home", "queue"]) expect(proxiesOn(id)).toEqual([earlier.id, earlier.id]);
  });

  test("a rolled-back batch leaves the proxy an existing snippet had", async () => {
    await declare("first");
    await addSnippet(t.ctx, { name: "Second", id: "second", tree: box() });
    const failing = { tool: "remove_screen", args: { screenId: "nope" } } as const;
    for (const [snippetId, proxyFor] of [
      ["second", "AiCard"],
      ["first", null],
    ] as const) {
      const out = await runBatch(t.ctx, [
        { tool: "update_snippet", args: { snippetId, patch: { proxyFor } } },
        failing,
      ]);
      expect(out).toMatchObject({ completed: 1, rolledBack: true });
      expect(t.folder.snippets.get("first")?.proxyFor).toBe(KEY);
      expect(t.folder.snippets.get("second")?.proxyFor).toBeUndefined();
      for (const id of ["home", "queue"]) expect(proxiesOn(id)).toEqual(["first", "first"]);
    }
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

describe("what an agent hears about a share", () => {
  const verdicts = new Map<string, string>();
  let drawn: string[];
  let failsOn: string[];
  const advise = (ids: string[], confirm = false) =>
    shareAdvice(
      t.ctx,
      ids.map((id) => t.folder.screens.get(id)),
      { confirm },
    );

  beforeEach(() => {
    verdicts.clear();
    drawn = [];
    failsOn = [];
    t.ctx.canvasBundler = {
      version: 1,
      runtimeForComponents: (keys: string[]) =>
        keys.flatMap((id) => (verdicts.has(id) ? [{ id, status: verdicts.get(id) }] : [])),
    } as unknown as NonNullable<typeof t.ctx.canvasBundler>;
    t.ctx.screenCheck = {
      browserInstalled: async () => true,
      installCommand: "velloo browser install",
      run: async (screen) => {
        drawn.push(screen.id);
        const failed = failsOn.includes(screen.id);
        verdicts.set(KEY, failed ? "unavailable" : "exact");
        return failed ? [KEY] : [];
      },
    };
  });

  test("a screen nothing has drawn is drawn before it is called fine", async () => {
    failsOn = ["home"];
    expect((await advise(["home"]))?.message).toContain("AiCard");
    expect(drawn).toEqual(["home"]);
  });

  test("one screen's failure doesn't refuse a share of another", async () => {
    verdicts.set(KEY, "unavailable");
    expect(await advise(["queue"], true)).toBeNull();
    expect(drawn).toEqual(["queue"]);
  });

  test("a failure is reported whichever screen was drawn last", async () => {
    failsOn = ["home"];
    expect((await advise(["home", "queue"]))?.message).toContain("AiCard");
  });

  test("a screen already drawn isn't drawn again on every edit", async () => {
    verdicts.set(KEY, "exact");
    expect(await advise(["home"])).toBeNull();
    expect(drawn).toEqual([]);
  });

  test("a component with a proxy needs neither a check nor the browser", async () => {
    await declare("summary");
    if (t.ctx.screenCheck) t.ctx.screenCheck.browserInstalled = async () => false;
    expect(await advise(["home"], true)).toBeNull();
    expect(drawn).toEqual([]);
  });
});
