/**
 * MCP framing for a chakra folder: `CHAKRA_INTRO` is the brief's paragraph
 * (`FrameworkAdapter.mcpIntro`), `CHAKRA_NOTES` what `list_components` hands
 * over with its index (`mcpNotes`).
 */
export const CHAKRA_INTRO =
  '**This folder targets Chakra UI v3**: real Chakra, `Heading`/`Text` for ALL text. **Style through `css`** (Chakra style props, tokens like `"brand.500"`); prefer props like `colorPalette`.';

export const CHAKRA_NOTES: readonly string[] = [
  'Components are real Chakra v3. Compound parts compose under their dotted names (`<Card.Root>`, `<Dialog.Content>`), which `list_components` lists flattened (`CardRoot`). Layout: `Box`/`Flex`/`Stack`/`HStack`/`VStack`/`Grid`+`GridItem`/`Container`/`Spacer`; `Card.*`, `Heading`/`Text` (`size` picks the heading scale), `Button`/`IconButton`, `Field.*` around `Input`/`Textarea`/`NativeSelect.*`, `Checkbox.*`/`RadioGroup.*`/`Switch.*`/`Slider.*`, `Badge`/`Tag.*`/`Avatar.*`/`Alert.*`/`Stat.*`/`Progress.*`/`Skeleton`/`Separator`, `Table.*`, `Tabs.*`, `List.*`, `Breadcrumb.*`, and the overlays `Dialog`/`Drawer`/`Popover`/`Menu`/`Tooltip` (their parts render open and inline in design mode). `mode: "full"` gives per-component `example` props.',
  '`css` is an object: it merges shallowly, an inner `null` drops a key, `style: null` clears. `"brand.500"` is the theme\'s primary scale, `"bg"`/`"bg.panel"`/`"fg"`/`"fg.muted"`/`"border"` the semantic surfaces, and `"gray.600"` etc. work too; `colorPalette="brand"` is the primary-colored variant. Booleans are plain (`disabled`, `loading`, `checked`), not `is*`.',
  '`emit_code` emits `<Component css={{…}} />` importing from `"@chakra-ui/react"`; `emit_theme` emits a `createSystem(defaultConfig, …)` module (default `chakra-theme.ts`) — wire it with `<ChakraProvider value={theme}>`. Overlays are emitted as real chakra compositions (`Dialog.Root > Dialog.Positioner > Dialog.Content > …`), but add `open`/`onOpenChange` wiring and a `Portal` when implementing. Tailwind utility diagnostics do not apply.',
];
