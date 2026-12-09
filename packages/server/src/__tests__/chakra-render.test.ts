import { describe, expect, test } from "bun:test";
import { emitCode, emitNativeTheme } from "@velloo/codegen";
import type { FrameworkAdapter } from "@velloo/provider";
import { styleChannelOf } from "@velloo/provider";
import { type ChakraSystemConfig, createProvider } from "@velloo/provider-chakra";
import { renderScreen } from "@velloo/renderer";
import { unwrap } from "@velloo/result";
import { type Screen, type Theme, TYPESET_SCALE_NAMES, typesetScale } from "@velloo/schema";
import { codegenTargetFor } from "../emit-context.ts";

/**
 * The chakra twin of mui-render.test.ts / antd-render.test.ts: a
 * chakra-native screen SSRs to REAL Chakra v3 markup with its emotion styles
 * captured — in-process, no client bundle. Proves the adapter's registry +
 * emotion renderPass work end-to-end through the renderer, and sweeps the
 * WHOLE registry through SSR (chakra parts throw outside their Root's
 * context, so the sweep is the canvas-safety contract for every id).
 */

const chakra = createProvider();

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
    $ref: "CardRoot",
    props: { variant: "outline" },
    children: [
      {
        $ref: "CardBody",
        children: [
          { $ref: "Heading", props: { size: "lg", children: "Hello chakra" } },
          { $ref: "Button", props: { colorPalette: "brand", children: "Go" } },
        ],
      },
    ],
  },
};

const native = (t: Theme, dark = false) => chakra.themeToNative?.(t, dark) as ChakraSystemConfig;

describe("chakra adapter SSR", () => {
  test("renders real chakra components + extracts emotion styles", async () => {
    const { html, bodyHtml } = await renderScreen(screen, theme, {
      viewport: { w: 1280, h: 800 },
      snapshotCss: "",
      registry: chakra.registry,
      renderPass: chakra.renderPass?.(theme),
    });
    // Real chakra components rendered (their stable class names + content).
    expect(bodyHtml).toContain("chakra-card__root");
    expect(bodyHtml).toContain("chakra-heading");
    expect(bodyHtml).toContain("chakra-button");
    expect(bodyHtml).toContain("Hello chakra");
    expect(bodyHtml).toContain("Go");
    // The emotion render pass injected a tagged style block with real rules.
    expect(html).toContain("data-velloo-adapter");
    expect(html).toMatch(/\.vchakra-[a-z0-9]+/); // per-render emotion cache key
    // velloo theme tokens projected onto chakra: the brand scale (primary at
    // brand.500, verbatim), the semantic surfaces, and the radius all reached
    // the extracted globals as --chakra-* CSS variables.
    expect(html).toContain("--chakra-colors-brand-500");
    expect(html).toContain("#4f46e5");
    expect(html).toMatch(/--chakra-colors-bg:\s*#ffffff/i);
    expect(html).toMatch(/--chakra-radii-md:\s*12px/);
    // The cascade layers survive extraction whole: an empty reset layer would
    // serialize as a bare `@layer reset` and swallow the base layer after it.
    expect(html).toContain("@layer reset{");
    expect(html).not.toContain("@layer reset@layer");
  });

  test("adapter styles through `css` (chakra's style object, no Tailwind)", () => {
    expect(chakra.styleChannel?.kind).toBe("sx");
    expect(chakra.styleChannel?.prop).toBe("css");
    expect(chakra.styleChannel?.needsTailwindJit).toBe(false);
    expect(chakra.styleChannels).toEqual(["sx"]);
    // The resolver hands every consumer the adapter's own channel, not MUI's `sx`.
    expect(styleChannelOf(chakra).prop).toBe("css");
  });

  test("chakra folders get the velloo Icon helper (chakra's icon set isn't surfaced)", async () => {
    const iconScreen: Screen = {
      id: "i",
      name: "I",
      tree: {
        $ref: "Button",
        props: { colorPalette: "brand" },
        children: [{ $ref: "Icon", props: { name: "ArrowRight", size: 18 } }],
      },
    };
    const { bodyHtml } = await renderScreen(iconScreen, theme, {
      viewport: { w: 400, h: 200 },
      snapshotCss: "",
      registry: chakra.registry,
      renderPass: chakra.renderPass?.(theme),
    });
    expect(bodyHtml).toContain("chakra-button"); // real chakra button
    expect(bodyHtml).toContain("<svg"); // the lucide icon rendered (sized via `size`, not Tailwind)
    expect(bodyHtml).toContain('width="18"');
    // The manifest surfaces Icon so list_components shows it.
    const manifest = await chakra.loadManifest();
    expect(manifest.find((c) => c.id === "Icon")).toBeDefined();
  });

  test("Velloo helpers use Chakra's css channel on their root", async () => {
    const imageScreen: Screen = {
      id: "image",
      name: "Image",
      tree: {
        $ref: "Image",
        props: {
          src: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
          css: { width: "123px", height: "45px", objectFit: "contain" },
        },
      },
    };
    const { html, bodyHtml } = await renderScreen(imageScreen, theme, {
      viewport: { w: 400, h: 200 },
      snapshotCss: "",
      registry: chakra.registry,
      renderPass: chakra.renderPass?.(theme),
    });
    expect(bodyHtml).toContain("vchakra-");
    expect(html).toContain("width:123px");
    expect(html).toContain("height:45px");
    expect(html).toContain("object-fit:contain");
    expect(html).toContain("object-fit:inherit");
    const image = (await chakra.loadManifest()).find((entry) => entry.id === "Image");
    expect(image?.props.some((prop) => prop.name === "css")).toBe(true);
    expect(image?.props.some((prop) => prop.name === "sx")).toBe(false);
  });

  test("helper props named like CSS properties reach the helper, not the style system", async () => {
    const render = async (tree: Screen["tree"]) =>
      (
        await renderScreen({ id: "h", name: "H", tree }, theme, {
          viewport: { w: 400, h: 200 },
          snapshotCss: "",
          registry: chakra.registry,
          renderPass: chakra.renderPass?.(theme),
        })
      ).bodyHtml;
    const svg = await render({
      $ref: "SVG",
      props: { content: "<circle cx='5' cy='5' r='4'/>", viewBox: "0 0 10 10" },
    });
    expect(svg).toContain("<circle");
    const image = await render({ $ref: "Image", props: { src: "/a.png", alt: "a", fill: false } });
    expect(image).not.toContain("image-wrapper");
  });

  test("catalog() reports every manifest component installed from @chakra-ui/react", async () => {
    const catalog = (await chakra.catalog?.()) ?? [];
    expect(catalog.length).toBeGreaterThan(50);
    const button = catalog.find((e) => e.id === "Button");
    expect(button?.installed).toBe(true); // the whole curated chakra set is bundled
    expect(button?.importPath).toBe("@chakra-ui/react");
  });

  test("every compound part names its dotted export, and only registry ids are listed", async () => {
    const manifest = await chakra.loadManifest();
    for (const entry of manifest) {
      expect(chakra.registry[entry.id]).toBeDefined();
      if (entry.nativeExport) expect(entry.nativeExport.replaceAll(".", "")).toBe(entry.id);
    }
    expect(manifest.find((c) => c.id === "CardRoot")?.nativeExport).toBe("Card.Root");
  });

  test("overlay compositions render open + inline (Dialog content is visible in SSR)", async () => {
    const dialogScreen: Screen = {
      id: "d",
      name: "D",
      tree: {
        $ref: "DialogRoot",
        props: { size: "md" },
        children: [
          { $ref: "DialogBackdrop" },
          {
            $ref: "DialogPositioner",
            children: [
              {
                $ref: "DialogContent",
                children: [
                  { $ref: "DialogCloseTrigger" },
                  {
                    $ref: "DialogHeader",
                    children: [{ $ref: "DialogTitle", props: { children: "Delete item?" } }],
                  },
                  { $ref: "DialogBody", props: { children: "This is permanent." } },
                  {
                    $ref: "DialogFooter",
                    children: [
                      { $ref: "Button", props: { colorPalette: "red", children: "Delete" } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    };
    const { bodyHtml } = await renderScreen(dialogScreen, theme, {
      viewport: { w: 800, h: 600 },
      snapshotCss: "",
      registry: chakra.registry,
      renderPass: chakra.renderPass?.(theme),
    });
    // The dialog surface + all its content render inline. Chakra's own Dialog
    // portals and SSRs to NOTHING — the canvas-safe shims render a surface.
    expect(bodyHtml).toContain("Delete item?");
    expect(bodyHtml).toContain("This is permanent.");
    expect(bodyHtml).toContain("Delete");
    // No portal machinery / fixed backdrop (the shims drop them).
    expect(bodyHtml).not.toContain("chakra-dialog__backdrop");
    expect(bodyHtml).not.toContain("chakra-dialog__positioner");
  });

  test("trigger overlays (Menu) render the trigger + the pinned-open surface", async () => {
    const menuScreen: Screen = {
      id: "m",
      name: "M",
      tree: {
        $ref: "MenuRoot",
        children: [
          {
            $ref: "MenuTrigger",
            props: { asChild: true },
            children: [{ $ref: "Button", props: { variant: "outline", children: "Actions" } }],
          },
          {
            $ref: "MenuPositioner",
            children: [
              {
                $ref: "MenuContent",
                children: [
                  { $ref: "MenuItem", props: { value: "edit", children: "Edit" } },
                  { $ref: "MenuSeparator" },
                  { $ref: "MenuItem", props: { value: "delete", children: "Delete" } },
                ],
              },
            ],
          },
        ],
      },
    };
    const { bodyHtml } = await renderScreen(menuScreen, theme, {
      viewport: { w: 400, h: 300 },
      snapshotCss: "",
      registry: chakra.registry,
      renderPass: chakra.renderPass?.(theme),
    });
    expect(bodyHtml).toContain("Actions"); // the trigger renders inline
    expect(bodyHtml).toContain("Edit"); // the menu surface is pinned open
    expect(bodyHtml).toContain("Delete");
  });

  test("emits chakra-native code with dotted parts; velloo helpers (Icon) emit lucide", async () => {
    // The real target the emit_code tool builds, so this case can't drift from it.
    expect(chakra.codegenModule).toBe("@chakra-ui/react");
    const target = await codegenTargetFor(chakra);
    const styledScreen: Screen = {
      ...screen,
      tree: {
        $ref: "CardRoot",
        props: { variant: "outline", css: { p: 6 } },
        children: [
          {
            $ref: "CardBody",
            children: [
              { $ref: "Heading", props: { size: "lg", children: "Hi" } },
              { $ref: "Icon", props: { name: "ArrowRight", size: 18 } },
              {
                $ref: "Image",
                props: { src: "assets/hero.png", css: { width: "100%", objectFit: "contain" } },
              },
            ],
          },
        ],
      },
    };
    const result = unwrap(await emitCode(styledScreen, { target }));
    expect(result.jsx).toContain("<Card.Root");
    expect(result.jsx).toContain("<Card.Body");
    expect(result.jsx).toContain("<Heading");
    // The css channel serializes verbatim as a css object.
    expect(result.jsx).toContain("css={{ p: 6 }}");
    // Icon (a velloo helper) lowers to the lucide JSX tag, NOT a chakra import.
    expect(result.jsx).toContain("<ArrowRight");
    expect(result.iconsUsed).toContain("ArrowRight");
    expect(result.jsx).toContain('<Image src="assets/hero.png"');
    expect(result.jsx).toContain('css={{ width: "100%", objectFit: "contain" }}');
    expect(result.helpersToMaterialize).toContain("Image");
    // No shadcn install plan on a native framework.
    expect(result.componentsToInstall).toEqual([]);
  });

  test("emit_theme produces a createSystem module from the SAME mapping as the render", async () => {
    const adapter = chakra as FrameworkAdapter;
    expect(adapter.themeToNative).toBeDefined();
    if (!adapter.themeModule) throw new Error("chakra adapter must declare themeModule");
    const { files } = await emitNativeTheme(adapter.themeToNative?.(theme), {
      spec: adapter.themeModule,
      outputDir: "/tmp/velloo-chakra-theme",
      apply: false,
    });
    expect(files).toHaveLength(1);
    expect(files[0]?.path.endsWith("chakra-theme.ts")).toBe(true);
    const out = files[0]?.contents ?? "";
    expect(out).toContain('import { createSystem, defaultConfig } from "@chakra-ui/react"');
    expect(out).toContain("export const theme = createSystem(defaultConfig, {");
    // Same tokens that reach the rendered components reach the artifact:
    expect(out).toContain('"500": { value: "#4f46e5" }'); // primary verbatim at brand.500
    expect(out).toContain('DEFAULT: { value: "#ffffff" }');
    expect(out).toContain('md: { value: "12px" }');
    // Idiomatic JS literal (bare identifier keys), not JSON.
    expect(out).not.toContain('"semanticTokens":');
  });
});

// --- the full-registry SSR sweep --------------------------------------------

/**
 * Minimal valid compositions covering EVERY registry id. Chakra parts
 * (Card.Body, Table.Cell, Tabs.Content, Stat.UpIndicator, …) read context
 * their Root provides and THROW standalone — so each id must appear here
 * inside a working composition, and the coverage test fails when a new
 * registry id isn't added to the sweep.
 */
const SWEEP_TREES: Screen["tree"][] = [
  {
    $ref: "Container",
    props: { maxW: "3xl" },
    children: [
      {
        $ref: "Stack",
        props: { gap: 4 },
        children: [
          { $ref: "Heading", props: { size: "lg", children: "Sweep" } },
          { $ref: "Text", props: { children: "body" } },
          {
            $ref: "HStack",
            props: { gap: 3 },
            children: [
              { $ref: "Button", props: { colorPalette: "brand", children: "Go" } },
              {
                $ref: "IconButton",
                props: { "aria-label": "settings" },
                children: [{ $ref: "Icon", props: { name: "Settings", size: 16 } }],
              },
              { $ref: "Spacer" },
              { $ref: "Badge", props: { children: "New" } },
              { $ref: "TagRoot", children: [{ $ref: "TagLabel", props: { children: "Design" } }] },
            ],
          },
          {
            $ref: "Flex",
            props: { gap: 4 },
            children: [
              {
                $ref: "AvatarRoot",
                children: [
                  { $ref: "AvatarImage", props: { src: "/assets/ada.png" } },
                  { $ref: "AvatarFallback", props: { name: "Ada Lovelace" } },
                ],
              },
              { $ref: "Skeleton", props: { height: "20px" } },
              {
                $ref: "ProgressRoot",
                props: { value: 62 },
                children: [
                  { $ref: "ProgressLabel", props: { children: "Storage" } },
                  { $ref: "ProgressTrack", children: [{ $ref: "ProgressRange" }] },
                  { $ref: "ProgressValueText" },
                ],
              },
            ],
          },
          { $ref: "Separator" },
          {
            $ref: "Grid",
            props: { templateColumns: "repeat(2, 1fr)", gap: 4 },
            children: [
              { $ref: "GridItem", children: [{ $ref: "Box", props: { children: "cell" } }] },
              {
                $ref: "VStack",
                props: { gap: 2 },
                children: [
                  {
                    $ref: "FieldRoot",
                    props: { invalid: true },
                    children: [
                      { $ref: "FieldLabel", props: { children: "Email" } },
                      { $ref: "Input", props: { placeholder: "Email" } },
                      { $ref: "FieldHelperText", props: { children: "Never shared." } },
                      { $ref: "FieldErrorText", props: { children: "Required." } },
                    ],
                  },
                  { $ref: "Textarea", props: { placeholder: "More…" } },
                  {
                    $ref: "NativeSelectRoot",
                    children: [
                      { $ref: "NativeSelectField", props: { placeholder: "Pick" } },
                      { $ref: "NativeSelectIndicator" },
                    ],
                  },
                  {
                    $ref: "CheckboxRoot",
                    props: { defaultChecked: true },
                    children: [
                      { $ref: "CheckboxHiddenInput" },
                      { $ref: "CheckboxControl", children: [{ $ref: "CheckboxIndicator" }] },
                      { $ref: "CheckboxLabel", props: { children: "Remember" } },
                    ],
                  },
                  {
                    $ref: "RadioGroupRoot",
                    props: { defaultValue: "monthly" },
                    children: [
                      {
                        $ref: "RadioGroupItem",
                        props: { value: "monthly" },
                        children: [
                          { $ref: "RadioGroupItemHiddenInput" },
                          { $ref: "RadioGroupItemIndicator" },
                          { $ref: "RadioGroupItemText", props: { children: "Monthly" } },
                        ],
                      },
                    ],
                  },
                  {
                    $ref: "SwitchRoot",
                    props: { defaultChecked: true },
                    children: [
                      { $ref: "SwitchHiddenInput" },
                      { $ref: "SwitchControl", children: [{ $ref: "SwitchThumb" }] },
                      { $ref: "SwitchLabel", props: { children: "On" } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  {
    $ref: "CardRoot",
    children: [
      {
        $ref: "CardHeader",
        children: [
          { $ref: "CardTitle", props: { children: "T" } },
          { $ref: "CardDescription", props: { children: "d" } },
        ],
      },
      { $ref: "CardBody", children: [{ $ref: "Text", props: { children: "b" } }] },
      { $ref: "CardFooter", children: [{ $ref: "Button", props: { children: "ok" } }] },
    ],
  },
  {
    $ref: "AlertRoot",
    props: { status: "info" },
    children: [
      { $ref: "AlertIndicator" },
      {
        $ref: "AlertContent",
        children: [
          { $ref: "AlertTitle", props: { children: "Synced" } },
          { $ref: "AlertDescription", props: { children: "All saved." } },
        ],
      },
    ],
  },
  {
    $ref: "StatRoot",
    children: [
      { $ref: "StatLabel", props: { children: "Users" } },
      { $ref: "StatValueText", props: { children: "42" } },
      {
        $ref: "StatHelpText",
        children: [{ $ref: "StatUpIndicator" }, { $ref: "StatDownIndicator" }],
      },
    ],
  },
  {
    $ref: "SliderRoot",
    props: { defaultValue: [30], "aria-label": ["volume"] },
    children: [
      {
        $ref: "SliderControl",
        children: [
          { $ref: "SliderTrack", children: [{ $ref: "SliderRange" }] },
          { $ref: "SliderThumbs" },
        ],
      },
    ],
  },
  {
    $ref: "TableScrollArea",
    children: [
      {
        $ref: "TableRoot",
        children: [
          { $ref: "TableCaption", props: { children: "People" } },
          {
            $ref: "TableHeader",
            children: [
              {
                $ref: "TableRow",
                children: [{ $ref: "TableColumnHeader", props: { children: "Name" } }],
              },
            ],
          },
          {
            $ref: "TableBody",
            children: [
              { $ref: "TableRow", children: [{ $ref: "TableCell", props: { children: "Ada" } }] },
            ],
          },
        ],
      },
    ],
  },
  {
    $ref: "TabsRoot",
    props: { defaultValue: "a", variant: "enclosed" },
    children: [
      {
        $ref: "TabsList",
        children: [
          { $ref: "TabsTrigger", props: { value: "a", children: "A" } },
          { $ref: "TabsTrigger", props: { value: "b", children: "B" } },
          { $ref: "TabsIndicator" },
        ],
      },
      { $ref: "TabsContent", props: { value: "a", children: "pane a" } },
      { $ref: "TabsContent", props: { value: "b", children: "pane b" } },
    ],
  },
  { $ref: "ListRoot", children: [{ $ref: "ListItem", props: { children: "one" } }] },
  {
    $ref: "BreadcrumbRoot",
    children: [
      {
        $ref: "BreadcrumbList",
        children: [
          {
            $ref: "BreadcrumbItem",
            children: [{ $ref: "BreadcrumbLink", props: { href: "#", children: "Home" } }],
          },
          { $ref: "BreadcrumbSeparator" },
          {
            $ref: "BreadcrumbItem",
            children: [{ $ref: "BreadcrumbCurrentLink", props: { children: "Reports" } }],
          },
        ],
      },
    ],
  },
  {
    $ref: "DialogRoot",
    children: [
      { $ref: "DialogTrigger", children: [{ $ref: "Button", props: { children: "Open" } }] },
      { $ref: "DialogBackdrop" },
      {
        $ref: "DialogPositioner",
        children: [
          {
            $ref: "DialogContent",
            children: [
              { $ref: "DialogCloseTrigger" },
              {
                $ref: "DialogHeader",
                children: [{ $ref: "DialogTitle", props: { children: "Delete?" } }],
              },
              { $ref: "DialogBody", props: { children: "sure?" } },
              { $ref: "DialogFooter", children: [{ $ref: "Button", props: { children: "Del" } }] },
            ],
          },
        ],
      },
    ],
  },
  {
    $ref: "DrawerRoot",
    children: [
      { $ref: "DrawerTrigger", children: [{ $ref: "Button", props: { children: "Open" } }] },
      { $ref: "DrawerBackdrop" },
      {
        $ref: "DrawerPositioner",
        children: [
          {
            $ref: "DrawerContent",
            children: [
              { $ref: "DrawerCloseTrigger" },
              {
                $ref: "DrawerHeader",
                children: [{ $ref: "DrawerTitle", props: { children: "Filters" } }],
              },
              { $ref: "DrawerBody", props: { children: "body" } },
              { $ref: "DrawerFooter", props: { children: "footer" } },
            ],
          },
        ],
      },
    ],
  },
  {
    $ref: "PopoverRoot",
    children: [
      { $ref: "PopoverTrigger", children: [{ $ref: "Button", props: { children: "Open" } }] },
      {
        $ref: "PopoverPositioner",
        children: [
          {
            $ref: "PopoverContent",
            children: [
              { $ref: "PopoverArrow" },
              {
                $ref: "PopoverHeader",
                children: [{ $ref: "PopoverTitle", props: { children: "H" } }],
              },
              { $ref: "PopoverBody", props: { children: "B" } },
              { $ref: "PopoverFooter", props: { children: "F" } },
            ],
          },
        ],
      },
    ],
  },
  {
    $ref: "MenuRoot",
    children: [
      { $ref: "MenuTrigger", children: [{ $ref: "Button", props: { children: "Actions" } }] },
      {
        $ref: "MenuPositioner",
        children: [
          {
            $ref: "MenuContent",
            children: [
              { $ref: "MenuItem", props: { value: "edit", children: "Edit" } },
              { $ref: "MenuSeparator" },
            ],
          },
        ],
      },
    ],
  },
  {
    $ref: "TooltipRoot",
    children: [
      { $ref: "TooltipTrigger", children: [{ $ref: "Button", props: { children: "hover" } }] },
      {
        $ref: "TooltipPositioner",
        children: [
          {
            $ref: "TooltipContent",
            children: [{ $ref: "TooltipArrow" }, { $ref: "Text", props: { children: "tip" } }],
          },
        ],
      },
    ],
  },
  {
    $ref: "Layer",
    children: [
      { $ref: "Image", props: { src: "/assets/x.png", alt: "x" } },
      { $ref: "Placeholder", props: { label: "hero" } },
      { $ref: "SVG", props: { content: "<circle cx='5' cy='5' r='4'/>", viewBox: "0 0 10 10" } },
      { $ref: "Gradient", props: { from: "#4f46e5" } },
    ],
  },
  {
    $ref: "Prose",
    props: { preset: "docs" },
    children: [{ $ref: "Text", props: { children: "long-form copy" } }],
  },
];

function collectRefs(node: Screen["tree"], into: Set<string>): void {
  if (!("$ref" in node)) return; // snippet instances don't appear in the sweep
  into.add(node.$ref);
  for (const child of node.children ?? []) collectRefs(child, into);
}

describe("chakra full-registry SSR sweep", () => {
  test("the sweep covers every registry id (add new ids to SWEEP_TREES)", () => {
    const covered = new Set<string>();
    for (const tree of SWEEP_TREES) collectRefs(tree, covered);
    const registryIds = Object.keys(chakra.registry).sort();
    expect([...covered].sort()).toEqual(registryIds);
  });

  test("every sweep composition SSRs through the render pass", async () => {
    for (const [i, tree] of SWEEP_TREES.entries()) {
      const { bodyHtml } = await renderScreen(
        { id: `sweep-${i}`, name: `Sweep ${i}`, tree },
        theme,
        {
          viewport: { w: 1024, h: 768 },
          snapshotCss: "",
          registry: chakra.registry,
          renderPass: chakra.renderPass?.(theme),
        },
      );
      expect(bodyHtml.length).toBeGreaterThan(0);
    }
  });
});

describe("chakra typography projection", () => {
  const typeset: Theme = {
    ...theme,
    typography: {
      fontFamily: { sans: "Inter, sans-serif", display: "Fraunces, serif", mono: "Menlo" },
      typesets: { default: { size: 18, leading: 1.6, fontBody: "sans", fontHeading: "display" } },
    },
  };

  test("the default typeset drives fontSizes/lineHeights, keyed by role", () => {
    const { tokens } = native(typeset).theme;
    const scale = typesetScale(typeset.typography.typesets?.default);
    expect(tokens.fontSizes.body?.value).toBe(`${scale.body.fontSize}px`);
    expect(tokens.fontSizes.h1?.value).toBe(`${scale.h1.fontSize}px`);
    expect(tokens.lineHeights.h1?.value).toBe(scale.h1.lineHeight);
    expect(tokens.fontWeights.h1?.value).toBe(700);
    // Every role in the ladder is projected, not a hand-picked subset.
    for (const role of TYPESET_SCALE_NAMES) expect(tokens.fontSizes[role]).toBeDefined();
  });

  test("the heading face is the typeset's heading role, not the body font", () => {
    const { fonts } = native(typeset).theme.tokens;
    expect(fonts.heading?.value).toBe("Fraunces, serif");
    expect(fonts.body?.value).toBe("Inter, sans-serif");
    expect(fonts.mono?.value).toBe("Menlo");
  });

  test("a folder with no typesets still gets the baseline ladder and the sans face", () => {
    const { tokens } = native(theme).theme;
    expect(tokens.fonts.heading?.value).toBe("Inter, sans-serif");
    expect(tokens.fontSizes.body?.value).toBe("16px");
    expect(tokens.fontSizes.h1?.value).toBe("40px");
  });
});

describe("chakra dark mode", () => {
  const themed: Theme = {
    ...theme,
    colorsDark: {
      background: "#0b0b0f",
      foreground: "#f5f5f5",
      primary: { DEFAULT: "#a5b4fc", foreground: "#0b0b0f" },
    },
  };

  test("themeToNative(dark) merges colorsDark into REAL values, not just a mode flag", () => {
    const light = native(themed).theme;
    const dark = native(themed, true).theme;
    // The dark background must be the REAL dark surface, NOT the light
    // #ffffff under a flipped mode.
    expect(light.semanticTokens.colors.bg?.DEFAULT?.value).toBe("#ffffff");
    expect(dark.semanticTokens.colors.bg?.DEFAULT?.value).toBe("#0b0b0f");
    expect(dark.semanticTokens.colors.fg?.DEFAULT?.value).toBe("#f5f5f5");
    // The brand scale re-derives from the dark primary (verbatim at 500), and
    // its text color is the primary's own foreground.
    expect(light.tokens.colors.brand["500"]?.value).toBe("#4f46e5");
    expect(dark.tokens.colors.brand["500"]?.value).toBe("#a5b4fc");
    expect(dark.semanticTokens.colors.brand?.contrast?.value).toBe("#0b0b0f");
  });

  test("a muted slot is a surface (bg.muted) carrying its own text color (fg.muted)", () => {
    const muted: Theme = {
      ...theme,
      colors: { ...theme.colors, muted: { DEFAULT: "#f4f4f5", foreground: "#71717a" } },
    };
    const { colors } = native(muted).theme.semanticTokens;
    expect(colors.bg?.muted?.value).toBe("#f4f4f5");
    expect(colors.fg?.muted?.value).toBe("#71717a");
  });

  test("oklch theme colors pass through; the derived scale steps are hex", () => {
    const oklchTheme: Theme = {
      ...theme,
      colors: {
        background: "oklch(1 0 0)",
        foreground: "oklch(0.145 0 0)",
        primary: { DEFAULT: "oklch(0.6 0.2 275)", foreground: "oklch(0.98 0 0)" },
      },
    };
    const config = native(oklchTheme).theme;
    // Chakra 3 writes tokens as CSS variables, so a modern color needs no conversion.
    expect(config.semanticTokens.colors.bg?.DEFAULT?.value).toBe("oklch(1 0 0)");
    expect(config.tokens.colors.brand["500"]?.value).toBe("oklch(0.6 0.2 275)");
    expect(config.tokens.colors.brand["100"]?.value).toMatch(/^#/);
    expect(config.tokens.colors.brand["950"]?.value).toMatch(/^#/);
  });

  test("emitNativeTheme emits a darkTheme alongside theme when colorsDark is set", async () => {
    const spec = (chakra as FrameworkAdapter).themeModule;
    if (!spec) throw new Error("chakra adapter must declare themeModule");
    const result = await emitNativeTheme(chakra.themeToNative?.(themed, false), {
      spec,
      outputDir: "/tmp/velloo-chakra-dark-test",
      darkThemeOptions: chakra.themeToNative?.(themed, true),
      apply: false,
    });
    const out = result.files[0]?.contents ?? "";
    expect(out).toContain("export const theme = createSystem(defaultConfig, {");
    expect(out).toContain("export const darkTheme = createSystem(defaultConfig, {");
    expect(out).toContain('DEFAULT: { value: "#0b0b0f" }');
  });

  test("a dark render pass SSRs real dark surfaces", async () => {
    const { html } = await renderScreen(screen, themed, {
      viewport: { w: 800, h: 600 },
      snapshotCss: "",
      registry: chakra.registry,
      renderPass: chakra.renderPass?.(themed, true),
    });
    // The dark bg reached the extracted globals, and the light value is gone.
    expect(html).toMatch(/--chakra-colors-bg:\s*#0b0b0f/i);
    expect(html).not.toMatch(/--chakra-colors-bg:\s*#ffffff/i);
    // The dark brand primary reached the sheet too, and chakra's own `_dark`
    // styling is switched on for the tree.
    expect(html).toContain("#a5b4fc");
    expect(html).toContain('class="dark"');
  });
});
