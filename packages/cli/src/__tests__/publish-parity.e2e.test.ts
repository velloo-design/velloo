import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import {
  DesignBundleSchema,
  FrozenBodySchema,
  FrozenScreenSchema,
  FrozenShellSchema,
  FrozenVariantSchema,
} from "@velloo/protocol/publish";
import { captureScreenshot, chromiumExecutable } from "@velloo/renderer";
import { PNG } from "pngjs";
import { fixtureApp } from "../../../server/src/repo/__tests__/fixture-app.ts";
import { designConfig, scaffoldDesignFolder } from "../../../server/src/testing/design-folder.ts";

setDefaultTimeout(120_000);

/**
 * What a publish has to carry for the share to be the canvas.
 *
 * The cloud renders a share from the bundle and has none of the app's code. So
 * two things that reach the canvas through the app's own bundle have to travel
 * as data instead: its stylesheet, and — for a screen that uses the app's own
 * components — the DOM those components produced when they were mounted here.
 * This runs the real command (`--to` writes the bundle to a directory through
 * the same upload path) on an app with real components and reads what came
 * out. velloo-cloud's share-parity e2e then holds the viewer to it, pixel for
 * pixel.
 */

const hasChromium = (await chromiumExecutable()) !== null;
const cliPath = resolve(import.meta.dir, "../cli.ts");

const repo = (exportName: string) => ({ importPath: "./src/components", exportName });

describe.if(hasChromium)("velloo publish --to (chromium)", () => {
  let app: Awaited<ReturnType<typeof fixtureApp>>;
  let folder: Awaited<ReturnType<typeof scaffoldDesignFolder>>;
  let out: string;
  let log = "";

  beforeAll(async () => {
    app = await fixtureApp();
    folder = await scaffoldDesignFolder({
      label: "publish-parity",
      config: designConfig({
        library: { id: "none", version: "t", source: "binary", componentsPath: "binary" },
        styling: { framework: "none" },
        hostApp: { root: app.root },
      }),
      // A dark palette: the viewer offers its dark switch, so dark is frozen too.
      theme: { colorsDark: { background: "oklch(0.2 0 0)", foreground: "oklch(0.95 0 0)" } },
      screens: {
        components: {
          id: "components",
          name: "Components",
          tree: {
            $ref: "Box",
            children: [
              {
                $ref: "StatCard",
                $repo: repo("StatCard"),
                props: { label: "Uptime", value: "99.9%", tone: "positive" },
              },
              {
                $ref: "Box",
                props: { as: "p" },
                children: [
                  { $text: "Deployed " },
                  { $ref: "Box", props: { as: "b", children: "now" } },
                ],
              },
            ],
          },
        },
        plain: {
          id: "plain",
          name: "Plain",
          tree: { $ref: "Box", props: { as: "section", className: "fx-card", children: "Plain" } },
        },
        // Nothing authored: all of this screen's styling is the component's own default.
        defaults: {
          id: "defaults",
          name: "Defaults",
          tree: { $ref: "Button", props: { children: "Save" } },
        },
      },
    });
    const toApp = relative(folder.root, app.root);
    await folder.write(
      "preview.jsx",
      [
        `import ${JSON.stringify(join(toApp, "src/styles.css"))};`,
        'import "./library.css";',
        // What a component library's provider does: mark the root, and style from the mark.
        'document.documentElement.setAttribute("data-fixture-scheme", "on");',
        "export default function Preview({ children }) {",
        "  return <>{children}</>;",
        "}",
      ].join("\n"),
    );
    // A component library's stylesheet: long, and the same on every screen.
    await folder.write(
      "library.css",
      Array.from({ length: 120 }, (_, i) => `.lib-${i} { padding: ${i}px; margin: ${i}px; }`).join(
        "\n",
      ),
    );
    out = await mkdtemp(join(tmpdir(), "velloo-publish-parity-"));
    const run = Bun.spawn(["bun", cliPath, "publish", folder.root, "--to", out], {
      stdout: "pipe",
      stderr: "pipe",
    });
    log = `${await new Response(run.stdout).text()}${await new Response(run.stderr).text()}`;
    expect(await run.exited, log).toBe(0);
  });

  afterAll(async () => {
    await rm(out, { recursive: true, force: true });
    await folder?.cleanup();
    await app?.cleanup();
  });

  const design = async () =>
    DesignBundleSchema.parse(JSON.parse(await readFile(join(out, "design.json"), "utf8")));

  /** A variant as the viewer puts it back together: its shell and its body. */
  const frozenAt = async (variant: unknown) => {
    const { shell, body } = FrozenVariantSchema.parse(variant);
    const read = async (path: string) => JSON.parse(await readFile(join(out, path), "utf8"));
    return FrozenScreenSchema.parse({
      ...FrozenShellSchema.parse(await read(shell)),
      ...FrozenBodySchema.parse(await read(body)),
    });
  };

  test("nothing is uploaded, and the bundle is the one the cloud would store", async () => {
    expect(log).toContain("nothing was uploaded");
    expect(log).not.toContain("will not match the canvas");
    const doc = await design();
    expect(doc.formatVersion).toBe(3);
    expect(doc.screens.map((screen) => screen.id).sort()).toEqual([
      "components",
      "defaults",
      "plain",
    ]);
    // A text node travels as a text node: the viewer draws it bare, as here.
    expect(JSON.stringify(doc.screens)).toContain('{"$text":"Deployed "}');
  });

  test("the app's stylesheet ships once, for every screen it styles", async () => {
    const doc = await design();
    const sheet = doc.appStylesheets?.plain;
    expect(sheet).toMatch(/^app-[a-z0-9]+\.css$/);
    expect(doc.appStylesheets?.components).toBe(sheet as string);
    expect(await readFile(join(out, sheet as string), "utf8")).toContain(".fx-card");
    expect((await readdir(out)).filter((name) => name.startsWith("app-"))).toHaveLength(1);
  });

  test("a screen with the app's components ships as the DOM they mounted to", async () => {
    const doc = await design();
    const variants = doc.frozenScreens?.components ?? {};
    expect(Object.keys(variants).sort()).toEqual(["default/dark", "default/light"]);
    const frozen = await frozenAt(variants["default/light"]);
    // The real component's own markup, not the dashed frame that stands in for it.
    expect(frozen.body).toContain('data-tone="positive"');
    expect(frozen.body).toContain("99.9%");
    // Still addressable: comments anchor to these, and the text run to its parent.
    expect(frozen.body).toMatch(/data-node-path="0"/);
    expect(frozen.body).toMatch(/<p[^>]*data-node-text="0"[^>]*>Deployed <b/);
    // What the app's code put on the root travels: stylesheets key off it.
    expect(frozen.htmlAttributes["data-fixture-scheme"]).toBe("on");
    // The stylesheets the canvas had, and nothing that runs.
    const sheets = await Promise.all(
      frozen.head.map(async (style) =>
        style.file ? readFile(join(out, style.file), "utf8") : (style.css ?? ""),
      ),
    );
    expect(sheets.join("\n")).toContain(".fx-card");
    expect(sheets.join("\n")).toContain(".lib-119");
    expect(frozen.head.every((style) => style.tag === "style" || style.tag === "link")).toBe(true);
    expect(JSON.stringify(frozen)).not.toContain("<script");
    // Plain markup renders from its tree on the share: it needs no frozen copy.
    expect(doc.frozenScreens?.plain).toBeUndefined();
  });

  test("a stylesheet every frozen screen has ships once, not inside each of them", async () => {
    const doc = await design();
    const variants = doc.frozenScreens?.components ?? {};
    const heads = await Promise.all(
      ["default/light", "default/dark"].map(
        async (variant) => (await frozenAt(variants[variant])).head,
      ),
    );
    const filesOf = (head: (typeof heads)[number]) =>
      head.flatMap((style) => (style.file ? [style.file] : []));
    const [light, dark] = heads.map(filesOf);
    expect(light?.length).toBeGreaterThan(0);
    expect(dark).toEqual(light as string[]);
    // The app's stylesheet is already in the bundle under its own name: the
    // frozen screens point at that file instead of carrying a second copy.
    expect(light).toContain(doc.appStylesheets?.components as string);
    // One body, drawn alike in both schemes, and a shell for each scheme.
    expect(FrozenVariantSchema.parse(variants["default/light"]).body).toBe(
      FrozenVariantSchema.parse(variants["default/dark"]).body,
    );
    const frozenDir = await readdir(join(out, "frozen"));
    expect(frozenDir.filter((name) => name.endsWith(".json"))).toHaveLength(3);
    for (const name of frozenDir.filter((file) => file.endsWith(".json"))) {
      expect(await readFile(join(out, "frozen", name), "utf8")).not.toContain(".lib-119");
    }
  });

  test("a folder with no CSS framework says so, and is drawn with the components that need none", async () => {
    const doc = await design();
    // What the viewer picks its components from: the library id is the same
    // for the Tailwind-classed set, which nothing in this bundle would style.
    expect(doc.styling).toEqual({ framework: "none" });
    // The preview is drawn the same way. An inline-styled Button fills with
    // the theme's foreground; the classed one is the browser's own grey here.
    const png = await decodeJpeg(await readFile(join(out, "screenshots/defaults.jpg")));
    const scale = png.width / doc.viewport.w;
    // Inside the button's left padding: past the body's margin, short of its label.
    const [x, y] = [Math.round(14 * scale), Math.round(20 * scale)];
    const at = (y * png.width + x) * 4;
    // A JPEG's colours drift a little at an edge; the grey is far brighter.
    expect([...png.data.subarray(at, at + 3)].every((channel) => channel < 70)).toBe(true);
  });

  test("the preview is the picture of the page that was frozen", async () => {
    const doc = await design();
    expect(doc.screenshots?.screens.components).toBe("screenshots/components.jpg");
    const jpeg = await readFile(join(out, "screenshots/components.jpg"));
    expect([...jpeg.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
  });
});

describe.if(hasChromium)("velloo publish of components that don't render (chromium)", () => {
  let app: Awaited<ReturnType<typeof fixtureApp>>;
  let folder: Awaited<ReturnType<typeof scaffoldDesignFolder>>;

  beforeAll(async () => {
    app = await fixtureApp();
    await Bun.write(
      join(app.root, "src/components/fragile.jsx"),
      'export function Fragile() { throw new Error("no session"); }\n',
    );
    const fragile = { importPath: "./src/components/fragile", exportName: "Fragile" };
    const statCard = {
      $ref: "StatCard",
      $repo: repo("StatCard"),
      props: { label: "Uptime", value: "99.9%", tone: "positive" },
    };
    folder = await scaffoldDesignFolder({
      label: "publish-stand-ins",
      config: designConfig({
        library: { id: "none", version: "t", source: "binary", componentsPath: "binary" },
        styling: { framework: "none" },
        hostApp: { root: app.root },
      }),
      snippets: {
        "fragile-stand-in": {
          id: "fragile-stand-in",
          name: "Fragile stand-in",
          params: [],
          tree: { $ref: "Box", props: { children: "Signed in as Ana" } },
        },
      },
      screens: {
        fine: { id: "fine", name: "Fine", tree: statCard },
        broken: {
          id: "broken",
          name: "Broken",
          tree: { $ref: "Box", children: [statCard, { $ref: "Fragile", $repo: fragile }] },
        },
        proxied: {
          id: "proxied",
          name: "Proxied",
          tree: { $ref: "Fragile", $repo: { ...fragile, proxy: "fragile-stand-in" } },
        },
      },
      boards: {
        broken: board("broken"),
        fine: board("fine"),
        proxied: board("proxied"),
      },
    });
  });

  afterAll(async () => {
    await folder?.cleanup();
    await app?.cleanup();
  });

  const board = (screen: string) => ({
    id: screen,
    name: screen,
    groups: [],
    frames: [{ id: `${screen}-frame`, screen, x: 0, y: 0, w: 800, h: 600 }],
  });

  const publish = async (boardId: string, env: Record<string, string> = {}) => {
    const out = await mkdtemp(join(tmpdir(), "velloo-publish-stand-ins-"));
    const run = Bun.spawn(
      ["bun", cliPath, "publish", folder.root, "--to", out, "--boards", boardId],
      { stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } },
    );
    const log = `${await new Response(run.stdout).text()}${await new Response(run.stderr).text()}`;
    return { code: await run.exited, log, files: await readdir(out) };
  };

  test("one that throws stops the publish, though its screen mounted", async () => {
    const { code, log, files } = await publish("broken");
    expect(code, log).not.toBe(0);
    expect(log).toContain("Fragile (on Broken)");
    expect(log).not.toContain("StatCard (on");
    expect(log).toContain("component_status");
    expect(files).toEqual([]);
  });

  test("its proxy lets it through", async () => {
    const { code, log } = await publish("proxied");
    expect(code, log).toBe(0);
  });

  test("with no browser to draw in, publish says to install one", async () => {
    const empty = await mkdtemp(join(tmpdir(), "velloo-no-browser-"));
    const { code, log, files } = await publish("fine", { PLAYWRIGHT_BROWSERS_PATH: empty });
    expect(code, log).not.toBe(0);
    expect(log).toContain("StatCard (on Fine)");
    expect(log).toContain("browser install");
    expect(files).toEqual([]);
  });
});

/** A JPEG's pixels, decoded by the browser the publish used: nothing else here reads one. */
async function decodeJpeg(jpeg: Buffer): Promise<PNG> {
  const probe = PNG.sync.read(
    (
      await captureScreenshot({
        html: `<html><body style="margin:0"><img id="i" src="data:image/jpeg;base64,${jpeg.toString("base64")}"></body></html>`,
        viewport: { w: jpegWidth(jpeg), h: 10 },
        fullPage: true,
      })
    ).png,
  );
  return probe;
}

/** The width a baseline or progressive JPEG declares in its frame header. */
function jpegWidth(jpeg: Buffer): number {
  for (let i = 2; i < jpeg.length; ) {
    const marker = jpeg[i + 1] ?? 0;
    const length = jpeg.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc2) return jpeg.readUInt16BE(i + 7);
    i += 2 + length;
  }
  throw new Error("not a JPEG");
}
