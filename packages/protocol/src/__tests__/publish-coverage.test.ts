import { describe, expect, test } from "bun:test";
import { describeUncovered, shownVariants, uncoveredComponents } from "../publish-coverage.ts";

const card = (proxy?: string, more: object = {}) => ({
  $ref: "SummaryCard",
  $repo: { importPath: "@/summary-card", exportName: "SummaryCard", ...(proxy ? { proxy } : {}) },
  ...more,
});
const bundle = (tree: unknown, more: object = {}) => ({
  theme: { name: "default" },
  themes: {},
  boards: [],
  snippets: [],
  screens: [{ id: "home", name: "Home", tree }],
  ...more,
});
const none = () => undefined;
const names = (doc: unknown, files: Record<string, unknown> = {}) =>
  uncoveredComponents(doc, (path) => (path in files ? JSON.stringify(files[path]) : undefined)).map(
    ({ component, reason }) => `${component}:${reason}`,
  );

const frame =
  '<div data-node-path="0" data-velloo-repo="SummaryCard" title="x" style="border:1px dashed">';

describe("uncoveredComponents", () => {
  test("a component with no frozen screen and no proxy is a frame", () => {
    expect(names(bundle({ $ref: "Box", children: [card()] }))).toEqual([
      "SummaryCard:not-captured",
    ]);
  });

  test("library components, text and an empty bundle need nothing", () => {
    expect(names(bundle({ $ref: "Box", children: [{ $text: "hi" }, { $ref: "Card" }] }))).toEqual(
      [],
    );
    for (const doc of [null, 4, [], {}, { screens: "x" }]) expect(names(doc)).toEqual([]);
  });

  test("it is found in a slot prop, a snippet and a snippet's argument", () => {
    expect(names(bundle({ $ref: "Card", props: { action: card() } }))).toHaveLength(1);
    const snippets = [{ id: "row", params: [], tree: { $ref: "Box", children: [card()] } }];
    expect(names(bundle({ $snippet: "row" }, { snippets }))).toHaveLength(1);
    expect(names(bundle({ $snippet: "gone", args: { slot: card() } }))).toHaveLength(1);
  });

  test("a component passed as a value is not an element", () => {
    const { $ref, $repo } = card();
    expect(names(bundle({ $ref: "Box", props: { as: { $type: { $ref, $repo } } } }))).toEqual([]);
  });

  test("a proxy covers it, unless the proxy is missing, itself uncovered, or in a circle", () => {
    const proxy = (tree: unknown) => ({ snippets: [{ id: "stand", params: [], tree }] });
    expect(names(bundle(card("stand"), proxy({ $ref: "Box" })))).toEqual([]);
    expect(names(bundle(card("stand")))).toHaveLength(1);
    expect(names(bundle(card("stand"), proxy({ $ref: "Box", children: [card()] })))).toHaveLength(
      1,
    );
    expect(names(bundle(card("stand"), proxy(card("stand"))))).toHaveLength(1);
  });

  test("what sits inside a proxied component counts only where the proxy draws it", () => {
    const child = { ...card(), $ref: "Inner" };
    const snippets = (params: object[]) => ({
      snippets: [{ id: "stand", params, tree: { $ref: "Box" } }],
    });
    const node = card("stand", { children: [child] });
    expect(names(bundle(node, snippets([])))).toEqual([]);
    expect(names(bundle(node, snippets([{ name: "children", type: "node" }])))).toEqual([
      "Inner:not-captured",
    ]);
  });

  test("a frozen screen covers it in every variant a viewer can be shown", () => {
    const files = { "frozen/a.json": { body: "<section>99.9%</section>" } };
    const variant = { shell: "frozen/s.json", body: "frozen/a.json" };
    const light = { frozenScreens: { home: { "default/light": variant } } };
    expect(names(bundle(card(), light), files)).toEqual([]);
    // Dark can be reached, and has no copy.
    const theme = { name: "default", colorsDark: {} };
    expect(names(bundle(card(), { ...light, theme }), files)).toHaveLength(1);
    // A format 2 bundle names one file per variant.
    const older = { frozenScreens: { home: { "default/light": "frozen/a.json" } } };
    expect(names(bundle(card(), older), files)).toEqual([]);
    // Named, but not in the upload, or not a page.
    expect(names(bundle(card(), light))).toHaveLength(1);
    expect(names(bundle(card(), light), { "frozen/a.json": { page: 1 } })).toHaveLength(1);
  });

  test("a component that failed inside its frozen screen is still a frame", () => {
    const frozenScreens = { home: { "default/light": { shell: "s", body: "frozen/a.json" } } };
    const files = { "frozen/a.json": { body: `<main>${frame}<span>x</span></div></main>` } };
    expect(names(bundle(card(), { frozenScreens }), files)).toEqual(["SummaryCard:did-not-render"]);
  });

  test("a page that only talks about the attribute is not one", () => {
    const frozenScreens = { home: { "default/light": "frozen/a.json" } };
    const body = '<div class="doc">write data-velloo-repo="X" here</div>';
    expect(names(bundle(card(), { frozenScreens }), { "frozen/a.json": { body } })).toEqual([]);
  });

  test("nested snippets are read once each, not once per use", () => {
    const depth = 60;
    const snippets = Array.from({ length: depth }, (_, i) => ({
      id: `s${i}`,
      params: [],
      tree: i + 1 < depth ? [{ $snippet: `s${i + 1}` }, { $snippet: `s${i + 1}` }] : card(),
    }));
    expect(names(bundle({ $snippet: "s0" }, { snippets }))).toHaveLength(1);
  });
});

test("a board's theme and a frame pinned dark add the variants they show", () => {
  const design = {
    theme: { name: "default" },
    themes: { night: { name: "night", colorsDark: {} } },
    boards: [
      { theme: "night", frames: [{ screen: "home" }] },
      { frames: [{ screen: "other", scheme: "dark" }] },
    ],
  };
  expect(shownVariants("home", design).map((v) => `${v.theme}/${v.scheme}`)).toEqual([
    "default/light",
    "night/light",
    "night/dark",
  ]);
  expect(shownVariants("other", design).map((v) => `${v.theme}/${v.scheme}`)).toEqual([
    "default/light",
    "default/dark",
  ]);
});

test("the refusal names each component once, with its screens, and stays short", () => {
  const screens = [1, 2, 3].map((n) => ({ id: `s${n}`, name: `Screen ${n}`, tree: card() }));
  expect(describeUncovered(uncoveredComponents(bundle(null, { screens }), none))).toBe(
    "the share would show an empty frame in place of one of the app's components: SummaryCard (on Screen 1, Screen 2, Screen 3)",
  );
  const many = Array.from({ length: 40 }, (_, i) => ({ ...card(), $ref: `Card${i}` }));
  const message = describeUncovered(uncoveredComponents(bundle(many), none));
  expect(message).toContain("40 of the app's components");
  expect(message).toContain("and 32 more");
});

test("a component a cloud design's kit runs needs neither; one it can't run still does", () => {
  const app = (name: string) => ({
    $ref: name,
    $repo: { importPath: "@/ui", exportName: name },
    props: {},
    children: [],
  });
  const bundle = {
    theme: { name: "default" },
    screens: [
      { id: "home", name: "Home", tree: { $ref: "Box", children: [app("Works"), app("Broken")] } },
    ],
  };
  const live = new Set(["repo::@/ui#Works"]);
  expect(
    uncoveredComponents(
      bundle,
      () => undefined,
      (key) => live.has(key),
    ).map((entry) => entry.component),
  ).toEqual(["Broken"]);
});
