import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  catalogFromManifest,
  type FrameworkAdapter,
  type Manifest,
  type StyleChannel,
  SX_PROP,
} from "@velloo/provider";
import { resolveProviderSrcDir } from "@velloo/provider/src-dir";
import { CHAKRA_INTRO, CHAKRA_NOTES } from "./intro.ts";
import { CHAKRA_MANIFEST } from "./manifest.ts";
import { registry } from "./registry.ts";
import { makeRenderPass } from "./render-pass.tsx";
import { chakraThemeOptions } from "./theme.ts";

/**
 * Chakra UI v3 provider — a first-class FrameworkAdapter. Chakra ships as a
 * velloo dependency (pre-bundled), so its components SSR in-process against
 * the shared monorepo React; the adapter's emotion `renderPass` extracts the
 * critical CSS (chakra rides the same emotion machinery as MUI). Styling is
 * the native `css` prop, and the theme projects velloo tokens onto a
 * `createSystem` config (brand palette, semantic surfaces, radii, fonts).
 * Canvas-safe overlays (Dialog/Drawer/Popover/Menu/Tooltip compositions),
 * `"@chakra-ui/react"` codegen, a `createSystem` theme emit,
 * `velloo init --library=chakra`, and the catalog are all wired.
 */

export { CHAKRA_VERSION } from "./version.ts";

import { CHAKRA_VERSION } from "./version.ts";

/** Chakra 3's style object: the same system-props object as MUI's `sx`, under `css`. */
const CSS_PROP: StyleChannel = { ...SX_PROP, prop: "css", editorLabel: "css props" };

const here = dirname(fileURLToPath(import.meta.url));

/** Resolve the provider src (Tailwind entry + sources), from dev + the bundled CLI. */
const srcDir = resolveProviderSrcDir(here, "provider-chakra", process.env.VELLOO_CHAKRA_SRC);

export function createProvider(): FrameworkAdapter {
  return {
    id: "chakra",
    version: CHAKRA_VERSION,
    label: `Chakra UI v${CHAKRA_VERSION}`,
    componentsDir: srcDir,
    styleEntryPath: join(srcDir, "tailwind-entry.css"),
    registry,
    loadManifest: async (): Promise<Manifest> => CHAKRA_MANIFEST,
    // The catalog is the chakra *library* surface — every curated chakra
    // component, all installed (bundled). The reused velloo helpers (source
    // "velloo", e.g. Icon→lucide) are always-available built-ins, not library
    // components to install, so they're excluded.
    catalog: async () =>
      catalogFromManifest(
        CHAKRA_MANIFEST.filter((c) => c.source === "chakra"),
        { importPath: "@chakra-ui/react" },
      ),
    styleChannel: CSS_PROP,
    styleChannels: ["sx"],
    mcpIntro: () => CHAKRA_INTRO,
    mcpNotes: () => [...CHAKRA_NOTES],
    renderPass: (theme, dark) => makeRenderPass(theme, dark ?? false),
    codegenModule: "@chakra-ui/react",
    themeToNative: (theme, dark) => chakraThemeOptions(theme, dark),
    themeModule: {
      importLines: ['import { createSystem, defaultConfig } from "@chakra-ui/react";'],
      factory: "createSystem",
      leadingArgs: ["defaultConfig"],
      defaultPath: "chakra-theme.ts",
    },
    ownedModules: { packages: ["@chakra-ui/react"] },
    // canvasBundleSpec is deliberately absent in v1: the server's bundle-entry
    // builder implements only the MUI-shaped emotion style runtime (its entry
    // template expects `ThemeProvider` + `createTheme` from `stylesModule`);
    // chakra needs `ChakraProvider` + `createSystem`, so chakra folders render
    // via the in-process emotion SSR path. Extending it means teaching the
    // emotion `CanvasStyleRuntime` a provider/factory shape (or a new union
    // member) in packages/provider/src/adapter.ts plus a branch in
    // packages/server/src/live/canvas-bundle.ts.
  };
}

/** The id used in `Library.id` to select this provider. */
export const CHAKRA_PROVIDER_ID = "chakra" as const;

export { brandScale, type ChakraSystemConfig, chakraThemeOptions } from "./theme.ts";
