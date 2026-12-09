# @velloo/provider-chakra

Chakra UI v3 provider for Velloo — a first-class `FrameworkAdapter`.

- **Real Chakra v3 components**, SSR'd in-process via a per-render emotion
  cache (`renderPass`, the same machinery as provider-mui); no client bundle
  needed. Compound parts register under their flattened export (`Card.Root` ⇒
  `CardRoot`) and record the dotted name as `nativeExport`, so compose reads
  `<Card.Root>` and emitted code writes it back.
- **`css` channel** — chakra's style object, the `sx` channel kind under the
  prop v3 reads, so it rides the existing style editor + `update_props`
  style-channel semantics; values take chakra theme tokens (`brand.500`, `bg`,
  `fg.muted`, spacing-scale numbers).
- **Canvas-safe overlays**: chakra's Dialog/Drawer/Popover/Menu/Tooltip portal
  and SSR to nothing, and every part throws outside its Root's context — so
  `overlays.ts` shims the whole composition, rendered open + inline with
  chakra's part ids intact so emitted code stays idiomatic.
- **Theme projection**: velloo tokens → a `createSystem` config
  (`chakraThemeOptions`) — a `brand` 50–950 palette derived from
  `colors.primary` in OKLCH (the primary lands verbatim at `brand.500`) with
  the semantic keys `colorPalette="brand"` reads, real light/dark values on
  chakra's semantic tokens (`bg`, `fg`, `border`), radii and fonts;
  `emit_theme` writes a `chakra-theme.ts` `createSystem(defaultConfig, …)`
  module.
- **Codegen**: components emit as imports from `"@chakra-ui/react"`; the `css`
  channel serializes verbatim.

`canvasBundleSpec` is deliberately absent — the server's emotion bundle entry
is MUI-styles-API-shaped (`ThemeProvider` + `createTheme`); chakra needs
`ChakraProvider` + `createSystem` (see `src/index.ts`).
