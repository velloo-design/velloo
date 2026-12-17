import { describe, expect, test } from "bun:test";
import {
  DESIGN_BUNDLE_FORMAT,
  DesignBundleSchema,
  FrozenScreenSchema,
  frozenVariantKey,
} from "../publish.ts";
import { bundleFormatOf, DesignBundleMetaSchema } from "../publish-meta.ts";

const bundle = {
  formatVersion: DESIGN_BUNDLE_FORMAT,
  title: "Designs",
  viewport: { w: 1440, h: 900 },
  defaultLibrary: "default",
  libraries: {
    default: { id: "none", version: "1", source: "binary", componentsPath: "binary" },
  },
  extensions: {},
  viewportPresets: [],
  theme: {
    name: "default",
    colors: { background: "#fff", foreground: "#111", primary: "#333" },
    typography: {},
    spacing: {},
    radius: {},
  },
  themes: {},
  customCss: "",
  snippets: [],
  screens: [
    {
      id: "home",
      name: "Home",
      tree: { $ref: "Box", children: [{ $text: "Remote " }, { $ref: "Box" }] },
    },
  ],
  boards: [],
  annotations: {},
  notes: {},
  live: false,
  snapshotCssPath: "snapshot.css",
};

describe("the publish bundle", () => {
  test("carries a board's flow arrows, so a viewer has them to draw", () => {
    const edges = [{ from: "home-1", to: "home-2", label: "Next", state: "loading" }];
    const parsed = DesignBundleSchema.parse({
      ...bundle,
      boards: [
        {
          id: "main",
          name: "Main",
          frames: [
            { id: "home-1", screen: "home", x: 0, y: 0, w: 400, h: 300 },
            { id: "home-2", screen: "home", x: 500, y: 0, w: 400, h: 300 },
          ],
          edges,
        },
      ],
    });
    expect(parsed.boards[0]?.edges).toEqual(edges);
  });

  test("is format 3: a viewer that can't read shared frozen shells and bodies must refuse it", () => {
    expect(DESIGN_BUNDLE_FORMAT).toBe(3);
    // The cloud reads the stamp through its own projection, and compares.
    expect(bundleFormatOf(DesignBundleMetaSchema.parse(bundle))).toBe(3);
    expect(DesignBundleSchema.safeParse({ ...bundle, formatVersion: 1 }).success).toBe(false);
  });

  test("carries what makes a share the canvas: the app's stylesheet and frozen screens", () => {
    const parsed = DesignBundleSchema.safeParse({
      ...bundle,
      appStylesheets: { home: "app-1k2j3.css" },
      frozenScreens: {
        home: {
          [frozenVariantKey("default", "light")]: {
            shell: "frozen/s1.json",
            body: "frozen/b1.json",
          },
          [frozenVariantKey("default", "dark")]: {
            shell: "frozen/s2.json",
            body: "frozen/b1.json",
          },
        },
        // A format-2 bundle's one whole document per variant still reads.
        about: { [frozenVariantKey("default", "light")]: "frozen/abc123.json" },
      },
    });
    expect(parsed.success).toBe(true);
    expect(frozenVariantKey("brand", "dark")).toBe("brand/dark");
  });

  test("says which CSS framework the folder styles with, when the folder does", () => {
    // The no-library components come Tailwind-classed or inline-styled, and
    // only this tells a viewer which set the canvas drew.
    const none = DesignBundleSchema.safeParse({ ...bundle, styling: { framework: "none" } });
    expect(none.success && none.data.styling?.framework).toBe("none");
    // Absent in a folder that never chose, and in every bundle already stored.
    expect(DesignBundleSchema.parse(bundle).styling).toBeUndefined();
    expect(
      DesignBundleSchema.safeParse({ ...bundle, styling: { framework: "sass" } }).success,
    ).toBe(false);
    // An older cloud reads its own projection of the bundle, and is not stopped by the field.
    expect(
      DesignBundleMetaSchema.safeParse({ ...bundle, styling: { framework: "none" } }).success,
    ).toBe(true);
  });

  test("names only files of the bundle's own, by the shape publish writes", () => {
    // The viewer fetches these paths. One that points anywhere else is refused
    // here, before it is ever a URL.
    for (const appStylesheets of [
      { home: "../secrets.css" },
      { home: "https://evil.example/a.css" },
      { home: "assets/host/app.css" },
    ]) {
      expect(DesignBundleSchema.safeParse({ ...bundle, appStylesheets }).success).toBe(false);
    }
    for (const path of ["frozen/../design.json", "/frozen/a.json", "frozen/a.html"]) {
      for (const variant of [
        path,
        { shell: path, body: "frozen/b.json" },
        { shell: "frozen/s.json", body: path },
      ]) {
        const frozenScreens = { home: { "default/light": variant } };
        expect(DesignBundleSchema.safeParse({ ...bundle, frozenScreens }).success).toBe(false);
      }
    }
  });

  test("a frozen screen is its stylesheets, its markup and the root's attributes — nothing else", () => {
    const frozen = {
      head: [
        { tag: "link", attributes: { rel: "stylesheet", href: "https://fonts.example/css" } },
        { tag: "style", attributes: { "data-emotion": "css" }, css: ".a{color:red}" },
        { tag: "style", attributes: {}, file: "frozen/1a2b.css" },
        { tag: "style", attributes: {}, file: "app-9z.css" },
        { tag: "style", attributes: {}, file: "snapshot.css" },
      ],
      body: "<main></main>",
      htmlAttributes: { "data-mantine-color-scheme": "light", class: "dark" },
      bodyAttributes: {},
    };
    expect(FrozenScreenSchema.safeParse(frozen).success).toBe(true);
    expect(FrozenScreenSchema.safeParse({ ...frozen, script: "alert(1)" }).success).toBe(false);
    // Without the root's attributes the markup is right and its CSS is not.
    expect(FrozenScreenSchema.safeParse({ head: [], body: "" }).success).toBe(false);
  });

  test("a frozen screen's stylesheet is a style or a link, from the bundle's own files", () => {
    const withHead = (entry: unknown) =>
      FrozenScreenSchema.safeParse({
        head: [entry],
        body: "",
        htmlAttributes: {},
        bodyAttributes: {},
      }).success;
    expect(withHead({ tag: "style", attributes: {}, css: "" })).toBe(true);
    expect(withHead({ tag: "script", attributes: {}, css: "alert(1)" })).toBe(false);
    expect(withHead({ tag: "style", attributes: {}, onload: "x" })).toBe(false);
    for (const file of [
      "frozen/../design.json",
      "https://evil.example/x.css",
      "bundle.js",
      "/snapshot.css",
    ]) {
      expect(withHead({ tag: "style", attributes: {}, file })).toBe(false);
    }
  });
});
