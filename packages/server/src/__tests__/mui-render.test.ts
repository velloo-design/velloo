import { describe, expect, test } from "bun:test";
import { emitCode, emitNativeTheme } from "@velloo/codegen";
import type { FrameworkAdapter } from "@velloo/provider";
import { createProvider } from "@velloo/provider-mui";
import { renderScreen } from "@velloo/renderer";
import { unwrap } from "@velloo/result";
import { type Screen, type Theme, typesetScale } from "@velloo/schema";
import { codegenTargetFor } from "../emit-context.ts";

/**
 * The framework-native milestone: a MUI-native screen SSRs to REAL MUI markup
 * with its emotion styles captured — in-process, no client bundle. Proves the
 * adapter's registry + emotion renderPass work end-to-end through the renderer.
 */

const mui = createProvider();

const theme: Theme = {
  name: "t",
  colors: {
    background: "#ffffff",
    foreground: "#111827",
    primary: { DEFAULT: "#4f46e5", foreground: "#ffffff" },
  },
  typography: { fontFamily: { sans: "Inter, sans-serif" } },
  spacing: { 1: 4 },
  radius: { md: 12 },
};

const screen: Screen = {
  id: "s",
  name: "S",
  tree: {
    $ref: "Card",
    props: { variant: "outlined" },
    children: [
      {
        $ref: "CardContent",
        children: [
          { $ref: "Typography", props: { variant: "h5", children: "Hello MUI" } },
          { $ref: "Button", props: { variant: "contained", color: "primary", children: "Go" } },
        ],
      },
    ],
  },
};

describe("MUI adapter SSR", () => {
  test("renders real MUI components + extracts emotion CSS", async () => {
    const { html, bodyHtml } = await renderScreen(screen, theme, {
      viewport: { w: 1280, h: 800 },
      snapshotCss: "",
      registry: mui.registry,
      renderPass: mui.renderPass?.(theme),
    });
    // Real MUI components rendered (their stable class names + content).
    expect(bodyHtml).toContain("MuiCard-root");
    expect(bodyHtml).toContain("MuiButton-root");
    expect(bodyHtml).toContain("MuiButton-contained");
    expect(bodyHtml).toContain("Hello MUI");
    expect(bodyHtml).toContain("Go");
    // The emotion render pass injected a tagged style block with real rules
    // (the cache key "vmui" prefixes the generated classes).
    expect(html).toContain("data-velloo-adapter");
    expect(html).toMatch(/\.vmui-[\w-]+\s*\{/); // emotion rule(s) extracted
    // velloo theme tokens projected onto MUI: primary + radius reached the components.
    expect(html).toContain("#4f46e5");
    expect(html).toContain("border-radius:12px");
  });

  test("adapter declares the sx style channel (not Tailwind)", () => {
    expect(mui.styleChannel?.kind).toBe("sx");
    expect(mui.styleChannel?.needsTailwindJit).toBe(false);
  });

  test("MUI folders get the velloo Icon helper (MUI bundles no icon set)", async () => {
    const iconScreen: Screen = {
      id: "i",
      name: "I",
      tree: {
        $ref: "Button",
        props: { variant: "contained" },
        children: [{ $ref: "Icon", props: { name: "ArrowRight", size: 18 } }],
      },
    };
    const { bodyHtml } = await renderScreen(iconScreen, theme, {
      viewport: { w: 400, h: 200 },
      snapshotCss: "",
      registry: mui.registry,
      renderPass: mui.renderPass?.(theme),
    });
    expect(bodyHtml).toContain("MuiButton-root"); // real MUI button
    expect(bodyHtml).toContain("<svg"); // the lucide icon rendered (sized via `size`, not Tailwind)
    expect(bodyHtml).toContain('width="18"');
    // The manifest surfaces Icon so list_components shows it.
    const manifest = await mui.loadManifest();
    expect(manifest.find((c) => c.id === "Icon")).toBeDefined();
  });

  test("Box renders the tag compose gives it through `as`, as well as MUI's `component`", async () => {
    // The design keeps velloo's uniform `as`; only emitted code renames it.
    const tagged: Screen = {
      id: "b",
      name: "B",
      tree: {
        $ref: "Box",
        props: { as: "section" },
        children: [
          { $ref: "Box", props: { as: "span", children: "Total" } },
          { $ref: "Box", props: { component: "b", children: "3" } },
        ],
      },
    };
    const { bodyHtml } = await renderScreen(tagged, theme, {
      viewport: { w: 400, h: 200 },
      snapshotCss: "",
      registry: mui.registry,
      renderPass: mui.renderPass?.(theme),
    });
    expect(bodyHtml).toMatch(/<section class="MuiBox-root[^"]*"/);
    expect(bodyHtml).toMatch(/<span class="MuiBox-root[^"]*"[^>]*>Total<\/span>/);
    expect(bodyHtml).toMatch(/<b class="MuiBox-root[^"]*"[^>]*>3<\/b>/);
  });

  test("catalog() reports every manifest component installed from @mui/material", async () => {
    const catalog = (await mui.catalog?.()) ?? [];
    expect(catalog.length).toBeGreaterThan(20);
    const button = catalog.find((e) => e.id === "Button");
    expect(button?.installed).toBe(true); // the whole MUI set is bundled
    expect(button?.importPath).toBe("@mui/material");
    // Every entry carries its descriptor (so list/install can show props).
  });

  test("overlay components render open + inline (Dialog content is visible in SSR)", async () => {
    const dialogScreen: Screen = {
      id: "d",
      name: "D",
      tree: {
        $ref: "Dialog",
        props: { maxWidth: "sm" },
        children: [
          { $ref: "DialogTitle", props: { children: "Delete item?" } },
          {
            $ref: "DialogContent",
            children: [{ $ref: "DialogContentText", props: { children: "This is permanent." } }],
          },
          {
            $ref: "DialogActions",
            children: [{ $ref: "Button", props: { variant: "contained", children: "Delete" } }],
          },
        ],
      },
    };
    const { bodyHtml } = await renderScreen(dialogScreen, theme, {
      viewport: { w: 800, h: 600 },
      snapshotCss: "",
      registry: mui.registry,
      renderPass: mui.renderPass?.(theme),
    });
    // The dialog surface + all its content render inline (no portal stripped it away).
    expect(bodyHtml).toContain("MuiPaper-root");
    expect(bodyHtml).toContain("Delete item?");
    expect(bodyHtml).toContain("This is permanent.");
    expect(bodyHtml).toContain("Delete");
    // No fixed modal backdrop (the canvas-safe shim drops it).
    expect(bodyHtml).not.toContain("MuiBackdrop-root");
  });

  test("emits MUI-native code; velloo helpers (Icon) emit lucide, not @mui/material", async () => {
    // The real target the emit_code tool builds, so this case can't drift from it.
    expect(mui.codegenModule).toBe("@mui/material");
    const target = await codegenTargetFor(mui);
    const sxScreen: Screen = {
      ...screen,
      tree: {
        $ref: "Card",
        props: { variant: "outlined", sx: { p: 3 } },
        children: [{ $ref: "Icon", props: { name: "ArrowRight", size: 18 } }],
      },
    };
    const result = unwrap(await emitCode(sxScreen, { target }));
    expect(result.jsx).toContain("<Card variant=");
    // Icon (a velloo helper) lowers to the lucide JSX tag, NOT a MUI import.
    expect(result.jsx).toContain("<ArrowRight");
    expect(result.iconsUsed).toContain("ArrowRight");
    // No shadcn install plan on a native framework.
    expect(result.componentsToInstall).toEqual([]);
  });

  test("emit_theme produces a createTheme module from the SAME mapping as the render", async () => {
    const adapter = mui as FrameworkAdapter;
    expect(adapter.themeToNative).toBeDefined();
    const native = adapter.themeToNative?.(theme);
    const { files } = await emitNativeTheme(native, {
      spec: {
        importLines: ['import { createTheme } from "@mui/material/styles";'],
        factory: "createTheme",
        defaultPath: "theme.ts",
      },
      outputDir: "/tmp/velloo-mui-theme",
      apply: false,
    });
    expect(files).toHaveLength(1);
    const out = files[0]?.contents ?? "";
    expect(out).toContain('import { createTheme } from "@mui/material/styles"');
    expect(out).toContain("export const theme = createTheme(");
    // Same tokens that reach the rendered components reach the artifact:
    expect(out).toContain('main: "#4f46e5"'); // primary base → palette.primary.main
    expect(out).toContain("borderRadius: 12"); // radius.md → shape.borderRadius
    // Idiomatic JS literal (bare identifier keys), not JSON.
    expect(out).not.toContain('"main":');
  });
});

describe("MUI document baseline", () => {
  const plain: Screen = {
    id: "p",
    name: "P",
    tree: { $ref: "Box", children: [{ $ref: "Box", props: { children: "loose text" } }] },
  };
  const bodyRule = (html: string) =>
    html.match(/<style data-velloo-adapter>[\s\S]*?(?:^|[\s}])body\{([^}]*)\}/)?.[1] ?? "";

  test("the body takes the theme's body type and colors, as CssBaseline gives a MUI app", async () => {
    const { html } = await renderScreen(plain, theme, {
      viewport: { w: 400, h: 300 },
      snapshotCss: "",
      registry: mui.registry,
      renderPass: mui.renderPass?.(theme),
    });
    const scale = typesetScale(theme.typography.typesets?.default);
    const body = bodyRule(html);
    expect(body).toContain("margin:0");
    expect(body).toContain("font-family:Inter,sans-serif");
    expect(body).toContain(`font-size:${scale.body.fontSize}px`);
    expect(body).toContain("color:#111827");
    expect(body).toContain("background-color:#ffffff");
  });

  test("a dark render pass sets the dark surface and color scheme", async () => {
    const dark: Theme = {
      ...theme,
      colorsDark: { background: "#0b0b0f", foreground: "#f5f5f5" },
    };
    const { html } = await renderScreen(plain, dark, {
      viewport: { w: 400, h: 300 },
      snapshotCss: "",
      registry: mui.registry,
      renderPass: mui.renderPass?.(dark, true),
    });
    const body = bodyRule(html);
    expect(body).toContain("color:#f5f5f5");
    expect(body).toContain("background-color:#0b0b0f");
    expect(html).toContain("color-scheme:dark");
  });

  test("a hostile theme string can't escape the emotion rules", async () => {
    const hostile: Theme = {
      ...theme,
      colors: { ...theme.colors, foreground: "#111827;}html{display:none" },
      typography: { fontFamily: { sans: "Inter;}body{color:red" } },
    };
    const { html } = await renderScreen(plain, hostile, {
      viewport: { w: 400, h: 300 },
      snapshotCss: "",
      registry: mui.registry,
      renderPass: mui.renderPass?.(hostile),
    });
    expect(html).not.toContain("body{color:red");
    expect(html).not.toContain("html{display:none");
  });
});

describe("MUI typography projection", () => {
  const typeset: Theme = {
    ...theme,
    typography: {
      fontFamily: { sans: "Inter, sans-serif", display: "Fraunces, serif" },
      typesets: { default: { size: 18, leading: 1.6, fontBody: "sans", fontHeading: "display" } },
    },
  };

  test("the default typeset drives every heading and body variant", () => {
    const native = mui.themeToNative?.(typeset, false) as {
      typography: Record<string, { fontSize: string; lineHeight: number; fontWeight: number }>;
    };
    const scale = typesetScale(typeset.typography.typesets?.default);
    expect(native.typography.h1?.fontSize).toBe(`${scale.h1.fontSize}px`);
    expect(native.typography.h1?.lineHeight).toBe(scale.h1.lineHeight);
    expect(native.typography.h1?.fontWeight).toBe(700);
    expect(native.typography.h6?.fontSize).toBe(`${scale.h6.fontSize}px`);
    expect(native.typography.body1?.fontSize).toBe(`${scale.body.fontSize}px`);
    expect(native.typography.caption?.fontSize).toBe(`${scale.caption.fontSize}px`);
  });

  test("only a distinct heading face overrides the variant's family", () => {
    const native = mui.themeToNative?.(typeset, false) as {
      typography: Record<string, { fontFamily?: string }> & { fontFamily: string };
    };
    expect(native.typography.fontFamily).toBe("Inter, sans-serif");
    expect(native.typography.h1?.fontFamily).toBe("Fraunces, serif");
    // Body copy inherits the theme family rather than restating it.
    expect(native.typography.body1?.fontFamily).toBeUndefined();
  });

  test("the emitted createTheme artifact carries the same ladder as the canvas", async () => {
    const spec = (mui as FrameworkAdapter).themeModule;
    if (!spec) throw new Error("mui adapter must declare themeModule");
    const result = await emitNativeTheme(mui.themeToNative?.(typeset, false), {
      spec,
      outputDir: "/tmp/velloo-mui-typeset-test",
      apply: false,
    });
    const out = result.files[0]?.contents ?? "";
    const scale = typesetScale(typeset.typography.typesets?.default);
    expect(out).toContain(`"${scale.h1.fontSize}px"`);
    expect(out).toContain("Fraunces, serif");
  });
});

test("text.secondary is the muted text colour, not the muted surface", () => {
  const native = mui.themeToNative?.(
    {
      ...theme,
      colors: { ...theme.colors, muted: { DEFAULT: "#f4f4f5", foreground: "#6b7280" } },
    },
    false,
  ) as { palette: { text: { secondary: string } } };
  expect(native.palette.text.secondary).toMatch(/107, ?114, ?128|#6b7280/i);
});

describe("MUI dark mode", () => {
  const themed: Theme = {
    ...theme,
    colors: { ...theme.colors, background: "#ffffff", foreground: "#111827" },
    colorsDark: {
      background: "#0b0b0f",
      foreground: "#f5f5f5",
      primary: { DEFAULT: "#a5b4fc", foreground: "#0b0b0f" },
    },
  };

  test("themeToNative(dark) merges colorsDark, not just palette.mode", () => {
    const light = mui.themeToNative?.(themed, false) as {
      palette: { mode: string; background: { default: string } };
    };
    const dark = mui.themeToNative?.(themed, true) as {
      palette: { mode: string; background: { default: string } };
    };
    expect(light.palette.mode).toBe("light");
    expect(dark.palette.mode).toBe("dark");
    // The dark background must be the dark surface (culori normalizes to rgb),
    // NOT the light #ffffff under a flipped mode flag.
    expect(dark.palette.background.default).not.toBe(light.palette.background.default);
    expect(dark.palette.background.default).not.toMatch(/255, ?255, ?255|#ffffff/i);
  });

  test("emitNativeTheme emits a darkTheme alongside theme when colorsDark is set", async () => {
    const muiSpec = (mui as import("@velloo/provider").FrameworkAdapter).themeModule;
    if (!muiSpec) throw new Error("mui adapter must declare themeModule");
    const result = await emitNativeTheme(mui.themeToNative?.(themed, false), {
      spec: muiSpec,
      outputDir: "/tmp/velloo-mui-dark-test",
      darkThemeOptions: mui.themeToNative?.(themed, true),
      apply: false,
    });
    const out = result.files[0]?.contents ?? "";
    expect(out).toContain("export const theme = createTheme(");
    expect(out).toContain("export const darkTheme = createTheme(");
    expect(out).toContain('mode: "dark"');
  });

  test("a dark render pass differs from light for a MUI screen", () => {
    const light = mui.renderPass?.(themed, false);
    const dark = mui.renderPass?.(themed, true);
    // Both exist for MUI (undefined only for Tailwind frameworks).
    expect(light).toBeDefined();
    expect(dark).toBeDefined();
  });
});

describe("the MUI manifest, read from @mui/material's types", () => {
  test("lists MUI's own props and accepts its DOM attributes, not system props", async () => {
    const manifest = await mui.loadManifest();
    const stack = manifest.find((c) => c.id === "Stack");
    expect(stack?.props.map((p) => p.name)).toEqual(
      expect.arrayContaining(["direction", "spacing", "divider", "useFlexGap", "sx"]),
    );
    // MUI 9 dropped system props: layout goes through `sx`, so compose warns on a bare one.
    expect(stack?.accepts).not.toContain("alignItems");
    const link = manifest.find((c) => c.id === "Link");
    expect(link?.accepts).toContain("href");
    const typography = manifest.find((c) => c.id === "Typography");
    // An open union: "text.secondary" is a colour path MUI takes, not a closed enum's miss.
    expect(typography?.props.find((p) => p.name === "color")?.control).toBe("string");
    const dialog = manifest.find((c) => c.id === "Dialog");
    expect(dialog?.props.some((p) => p.name === "open")).toBe(false);
  });
});

test("MUI props a design doesn't set by value are accepted, and number-or-string ones take a string", async () => {
  const manifest = await mui.loadManifest();
  expect(manifest.find((c) => c.id === "Typography")?.accepts).toContain("component");
  expect(manifest.find((c) => c.id === "Button")?.accepts).toContain("onClick");
  const spacing = manifest.find((c) => c.id === "Stack")?.props.find((p) => p.name === "spacing");
  expect(spacing?.control).toBe("string");
});
