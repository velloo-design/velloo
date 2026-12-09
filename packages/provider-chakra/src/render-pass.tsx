import { ChakraProvider, createSystem, defaultConfig } from "@chakra-ui/react";
import createCache from "@emotion/cache";
import { CacheProvider } from "@emotion/react";
import createEmotionServer from "@emotion/server/create-instance";
import type { RenderPass } from "@velloo/provider";
import type { Theme as VellooTheme } from "@velloo/schema";
import { chakraThemeOptions } from "./theme.ts";

/**
 * A fresh emotion + chakra render pass for one SSR. `wrap` nests the tree
 * under a per-render emotion CacheProvider + a ChakraProvider carrying a
 * `createSystem` over the projected velloo tokens; `css(html)` extracts the
 * emotion rules the render registered — including chakra's global sheet (the
 * `--chakra-*` token variables, the reset and its cascade layers), which
 * `extractCriticalToChunks` keeps because globals are never in
 * `cache.registered`. The renderer injects that CSS into a
 * `data-velloo-adapter` <style>.
 *
 * The system keeps chakra's reset (`preflight`): without it emotion
 * serializes the empty `@layer reset` block as a bare `@layer reset`, and the
 * extracted text then swallows the `base` layer that follows it.
 *
 * SSR works in-process because @chakra-ui/react is a velloo dependency, so it
 * links the shared monorepo React — no dual-React hazard.
 */
export function makeRenderPass(theme: VellooTheme, dark = false): RenderPass {
  const cache = createCache({ key: "vchakra", prepend: true });
  const server = createEmotionServer(cache);
  const system = createSystem(defaultConfig, chakraThemeOptions(theme, dark));
  return {
    // The projected config already carries real dark values, but the class
    // also switches chakra's own `_dark` styling (the gray palette, shadows) —
    // next-themes would set it on <html> in a real app; SSR has no client pass.
    wrap: (element) => (
      <CacheProvider value={cache}>
        <ChakraProvider value={system}>
          <div className={dark ? "dark" : "light"}>{element}</div>
        </ChakraProvider>
      </CacheProvider>
    ),
    css: (html) =>
      server
        .extractCriticalToChunks(html)
        .styles.map((s) => s.css)
        .join(""),
  };
}
