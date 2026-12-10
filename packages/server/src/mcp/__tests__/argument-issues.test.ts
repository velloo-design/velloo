import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { summarizeIssues, unambiguousRenames } from "../argument-issues.ts";

/** The issues a real rejection carries, from parsing against a real schema. */
function issuesOf(schema: z.ZodType, value: unknown): z.core.$ZodIssue[] {
  const parsed = schema.safeParse(value);
  if (parsed.success) throw new Error("expected the value to be rejected");
  return parsed.error.issues;
}

describe("summarizeIssues", () => {
  const componentStatus = z.strictObject({
    ids: z.array(z.string().min(1)).min(1).optional(),
    screen: z.string().min(1).optional(),
  });

  test("names the accepted keys and suggests the one meant", () => {
    const problem = summarizeIssues(issuesOf(componentStatus, { components: ["Button"] }), [
      "ids",
      "screen",
      "library",
    ]);
    expect(problem).toContain("Unknown argument `components`");
    expect(problem).toContain("`ids`");
    expect(problem).toContain("accepts `ids`, `screen` and `library`");
  });

  test("reports a union failure as the shapes it takes, not one error per branch", () => {
    const tree = z.object({ tree: z.union([z.string(), z.number()]) });
    const problem = summarizeIssues(issuesOf(tree, { tree: {} }), ["tree"]);
    expect(problem).toContain("`tree`");
    expect(problem).toContain("string");
    expect(problem).not.toContain("invalid_union");
  });

  test("says what a mistyped argument expects and what arrived", () => {
    const problem = summarizeIssues(issuesOf(z.object({ name: z.string() }), { name: 3 }), [
      "name",
    ]);
    expect(problem).toBe("`name` expects string, got number.");
  });

  test("keeps a nested key's hint out of the top-level vocabulary", () => {
    const batch = z.strictObject({
      calls: z.array(z.strictObject({ tool: z.string(), args: z.record(z.string(), z.unknown()) })),
      atomic: z.boolean().optional(),
    });
    const problem = summarizeIssues(
      issuesOf(batch, { calls: [{ tool: "add_node", args: {}, atomic: true }] }),
      ["calls", "atomic"],
    );
    expect(problem).toBe("Unknown argument `atomic` at calls.0.");
  });

  test("names the shape a near-miss branch wanted, not just its sibling's type", () => {
    const schema = z.object({ t: z.union([z.string(), z.object({ a: z.string() })]) });
    const problem = summarizeIssues(issuesOf(schema, { t: {} }), ["t"]);
    expect(problem).toContain("it takes a string");
    expect(problem).toContain("`t.a` to be string");
  });

  test("quotes a union's literal values once", () => {
    const schema = z.object({ mode: z.union([z.literal("a"), z.literal("b")]) });
    const problem = summarizeIssues(issuesOf(schema, { mode: 3 }), ["mode"]);
    expect(problem).toContain('"a" or "b"');
    expect(problem).not.toContain("``");
  });

  test("a union left out is missing, not a mismatch", () => {
    const schema = z.object({
      from: z.union([z.literal("source"), z.object({ captureId: z.string() })]),
    });
    const problem = summarizeIssues(issuesOf(schema, {}), ["from"], "store_host_files", {});
    expect(problem).toContain('`from` is required: it takes "source" or an object.');
  });

  test("stops after a handful of sentences and points at the issues", () => {
    const wide = z.object(
      Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}`, z.string()])),
    );
    const value = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}`, i]));
    const problem = summarizeIssues(issuesOf(wide, value), ["f0"]);
    expect(problem).toContain("`f3` expects string");
    expect(problem).not.toContain("`f4`");
    expect(problem).toContain("(+8 more");
  });

  test("a string over its limit says by how much", () => {
    const schema = z.strictObject({
      brief: z.object({ content: z.string().max(10, "The copy is at most 10 characters") }),
    });
    const value = { brief: { content: "x".repeat(13) } };
    expect(summarizeIssues(issuesOf(schema, value), ["brief"], "update_sketchbook", value)).toBe(
      "`brief.content`: The copy is at most 10 characters — this one is 13, 3 over.",
    );
  });

  test("is absent when there is nothing to say", () => {
    expect(summarizeIssues([], ["ids"])).toBeUndefined();
  });
});

describe("an argument put on the wrong operation", () => {
  const compare = z.strictObject({ screenId: z.string(), source: z.object({ url: z.string() }) });

  test("says where it belongs, which spelling distance cannot", () => {
    const problem = summarizeIssues(
      issuesOf(compare, { screenId: "home", source: { url: "x" }, url: "x" }),
      ["screenId", "source"],
      "compare_to_url",
    );
    expect(problem).toContain("`url`: the live page goes in `source: { url }`");
  });

  test("screenshot of a live URL points at compare_to_url", () => {
    const shot = z.strictObject({ screenId: z.string() });
    const problem = summarizeIssues(
      issuesOf(shot, { screenId: "home", url: "x" }),
      ["screenId"],
      "screenshot",
    );
    expect(problem).toContain("compare_to_url");
  });

  test("another operation's unknown `url` gets no such hint", () => {
    const other = z.strictObject({ screenId: z.string() });
    const problem = summarizeIssues(
      issuesOf(other, { screenId: "a", url: "x" }),
      ["screenId"],
      "get_screen",
    );
    expect(problem).not.toContain("source: { url }");
  });

  test("update_props with a single path and props says they go in patches", () => {
    const upd = z.strictObject({ screenId: z.string(), patches: z.array(z.unknown()) });
    const problem = summarizeIssues(
      issuesOf(upd, { screenId: "a", path: [0], props: { x: 1 } }),
      ["screenId", "patches"],
      "update_props",
    );
    expect(problem).toContain("patches: [{ path, propPatch");
  });
});

describe("unambiguousRenames", () => {
  const getScreen = z.strictObject({ screenId: z.string(), mode: z.string().optional() });
  const twoIds = z.strictObject({ screenId: z.string(), snippetId: z.string().optional() });

  test("maps a near-miss key to the one accepted key it can mean", () => {
    const args = { screen: "home" };
    expect(unambiguousRenames(issuesOf(getScreen, args), ["screenId", "mode"], args)).toEqual({
      screen: "screenId",
    });
  });

  test("reads `components` as the `ids` it names", () => {
    const componentStatus = z.strictObject({
      ids: z.array(z.string()).optional(),
      screen: z.string().optional(),
      library: z.string().optional(),
    });
    const accepted = ["ids", "screen", "library"];
    const args = { components: ["Button", "Card"] };
    expect(unambiguousRenames(issuesOf(componentStatus, args), accepted, args)).toEqual({
      components: "ids",
    });
    const both = { components: ["Button"], ids: ["Card"] };
    expect(unambiguousRenames(issuesOf(componentStatus, both), accepted, both)).toEqual({});
  });

  test("leaves a key with two readings, a far-off key, or a present target alone", () => {
    const id = { id: "home" };
    expect(unambiguousRenames(issuesOf(twoIds, id), ["screenId", "snippetId"], id)).toEqual({});
    const url = { url: "http://x", screenId: "home" };
    expect(unambiguousRenames(issuesOf(getScreen, url), ["screenId", "mode"], url)).toEqual({});
    const both = { screen: "a", screenId: "b" };
    expect(unambiguousRenames(issuesOf(getScreen, both), ["screenId", "mode"], both)).toEqual({});
  });

  test("takes both names when they say the same thing", () => {
    const renderSnippet = z.strictObject({ snippetId: z.string(), args: z.unknown().optional() });
    const accepted = ["snippetId", "args"];
    const same = { id: "feature-card", snippetId: "feature-card" };
    expect(unambiguousRenames(issuesOf(renderSnippet, same), accepted, same)).toEqual({
      id: "snippetId",
    });
  });

  test("reads what an argument holds as the argument that holds it", () => {
    const previewEntry = z.strictObject({ source: z.string(), app: z.string().optional() });
    const code = { code: "export default function Preview({ children }) { return children; }" };
    expect(unambiguousRenames(issuesOf(previewEntry, code), ["source", "app"], code)).toEqual({
      code: "source",
    });

    const findNodes = z.strictObject({
      screenId: z.string(),
      ref: z.string().optional(),
      id: z.string().optional(),
      text: z.string().optional(),
    });
    const component = { screenId: "home", component: "Image" };
    expect(
      unambiguousRenames(
        issuesOf(findNodes, component),
        ["screenId", "ref", "id", "text"],
        component,
      ),
    ).toEqual({ component: "ref" });

    const type = { screenId: "home", type: "Button" };
    expect(
      unambiguousRenames(issuesOf(findNodes, type), ["screenId", "ref", "id", "text"], type),
    ).toEqual({ type: "ref" });
  });
});

describe("a generic argument name the operation names more specifically", () => {
  const importTheme = z.strictObject({
    css: z.string().optional(),
    designMd: z.string().optional(),
    designMdPath: z.string().optional(),
    cssPath: z.string().optional(),
    tailwindConfigPath: z.string().optional(),
  });
  const accepted = ["css", "designMd", "designMdPath", "cssPath", "tailwindConfigPath"];

  test("reads the value to pick the argument it belongs in", () => {
    for (const [value, meant] of [
      ["app/globals.css", "cssPath"],
      ["DESIGN.md", "designMdPath"],
      ["tailwind.config.ts", "tailwindConfigPath"],
    ] as const) {
      const args = { path: value };
      const problem = summarizeIssues(issuesOf(importTheme, args), accepted, "import_theme", args);
      expect(problem).toContain(`use \`${meant}\` instead of \`path\``);
      expect(unambiguousRenames(issuesOf(importTheme, args), accepted, args)).toEqual({
        path: meant,
      });
    }
  });

  test("an alias spelling can't reach is still found", () => {
    const args = { stylesheet: "src/index.css" };
    expect(unambiguousRenames(issuesOf(importTheme, args), accepted, args)).toEqual({
      stylesheet: "cssPath",
    });
  });

  test("`source` beside `tailwindConfig` is the stylesheet and its config", () => {
    // What GPT-6 Luna sent on the gantry task.
    const args = { source: "app/globals.css", tailwindConfig: "tailwind.config.ts" };
    expect(unambiguousRenames(issuesOf(importTheme, args), accepted, args)).toEqual({
      source: "cssPath",
      tailwindConfig: "tailwindConfigPath",
    });
  });

  test("a URL is told where a stylesheet comes from instead", () => {
    const args = { url: "http://127.0.0.1:3501" };
    const problem = summarizeIssues(issuesOf(importTheme, args), accepted, "import_theme", args);
    expect(problem).toContain("cannot fetch a page");
    expect(problem).toContain("`cssPath`");
    expect(unambiguousRenames(issuesOf(importTheme, args), accepted, args)).toEqual({});
  });

  test("without a telling value it offers every reading and renames nothing", () => {
    const args = { path: "theme" };
    const problem = summarizeIssues(issuesOf(importTheme, args), accepted, "import_theme", args);
    expect(problem).toContain(
      "use `designMdPath` or `cssPath` or `tailwindConfigPath` instead of `path`",
    );
    expect(unambiguousRenames(issuesOf(importTheme, args), accepted, args)).toEqual({});
  });
});
