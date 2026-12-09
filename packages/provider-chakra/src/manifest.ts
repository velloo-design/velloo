import { helperDescriptors } from "@velloo/helpers";
import type { ComponentDescriptor, Manifest, PropDescriptor } from "@velloo/provider";

/**
 * Hand-authored chakra manifest for the shipped registry — curated to the
 * props an agent actually sets (colorPalette/variant/size, the `css` style
 * channel, children), which reads far better than a generated dump of chakra's
 * vast style-prop surface. Mirrors the MUI/antd adapters' curated-manifest
 * stance; this stays the source of truth. Variant and size lists are the ones
 * chakra's own recipes define.
 */

const css: PropDescriptor = {
  name: "css",
  type: "SystemStyleObject | undefined",
  optional: true,
  control: "string",
};
const children: PropDescriptor = {
  name: "children",
  type: "ReactNode",
  optional: true,
  control: "string",
};
const enumProp = (name: string, values: string[], defaultValue?: string): PropDescriptor => ({
  name,
  type: values.map((v) => `"${v}"`).join(" | "),
  optional: true,
  control: "enum",
  enumValues: values,
  defaultValue,
});
const str = (name: string, optional = true): PropDescriptor => ({
  name,
  type: "string",
  optional,
  control: "string",
});
const num = (name: string): PropDescriptor => ({
  name,
  type: "number",
  optional: true,
  control: "number",
});
const bool = (name: string): PropDescriptor => ({
  name,
  type: "boolean",
  optional: true,
  control: "boolean",
});
const node = (name: string): PropDescriptor => ({
  name,
  type: "ReactNode",
  optional: true,
  control: "string",
});
const json = (name: string, type: string): PropDescriptor => ({
  name,
  type,
  optional: true,
  control: "string",
});

const colorPalette = enumProp(
  "colorPalette",
  ["brand", "gray", "red", "orange", "yellow", "green", "teal", "blue", "cyan", "purple", "pink"],
  "gray",
);
const sizes = (values: string[], defaultValue = "md") => enumProp("size", values, defaultValue);
const XS_LG = ["xs", "sm", "md", "lg"];
const SM_LG = ["sm", "md", "lg"];

function ui(
  id: string,
  props: PropDescriptor[],
  notes?: string,
  example?: Record<string, unknown>,
): ComponentDescriptor {
  return {
    id,
    category: "ui",
    source: "chakra",
    props: [...props, css],
    designModeNotes: notes,
    example,
  };
}

/**
 * A part of a chakra compound component, whose real export is a dotted path.
 * Neither a manifest id nor a `$ref` can carry a dot, so it browses under the
 * flat id (`Card.Root` ⇒ `CardRoot`); compose reads `<Card.Root>` and emit
 * writes it back.
 */
function part(
  nativeExport: string,
  props: PropDescriptor[],
  notes?: string,
  example?: Record<string, unknown>,
): ComponentDescriptor {
  return { ...ui(nativeExport.replaceAll(".", ""), props, notes, example), nativeExport };
}

/** Reused helpers still honor the screen adapter's native style channel. */
function helper(
  id: string,
  props: PropDescriptor[],
  notes?: string,
  example?: Record<string, unknown>,
): ComponentDescriptor {
  return {
    id,
    category: "ui",
    source: "velloo",
    props: [...props, css],
    designModeNotes: notes,
    example,
  };
}

export const CHAKRA_MANIFEST: Manifest = [
  // --- layout ---
  ui(
    "Box",
    [children, str("as")],
    'Generic layout primitive; style via `css` or style props. `as` renders another HTML tag ("span", "section").',
  ),
  ui(
    "Flex",
    [children, json("gap", "number | string"), str("align"), str("justify"), str("direction")],
    "Flex row/column wrapper — `direction`/`align`/`justify`/`gap` are shortcuts; anything else via `css`.",
    { gap: 4, align: "center" },
  ),
  ui(
    "Stack",
    [
      children,
      json("gap", "number | string"),
      enumProp("direction", ["row", "column"], "column"),
      str("align"),
      node("separator"),
    ],
    "Spaced flex layout; `gap` is the chakra spacing scale (4 = 1rem).",
    { gap: 4 },
  ),
  ui("HStack", [children, json("gap", "number | string"), str("align")], "Horizontal Stack.", {
    gap: 3,
  }),
  ui("VStack", [children, json("gap", "number | string"), str("align")], "Vertical Stack.", {
    gap: 4,
    align: "stretch",
  }),
  ui(
    "Grid",
    [children, str("templateColumns"), json("gap", "number | string")],
    "CSS grid wrapper; pair with GridItem.",
    { templateColumns: "repeat(3, 1fr)", gap: 6 },
  ),
  ui("GridItem", [children, num("colSpan")], "One cell inside a Grid.", { colSpan: 1 }),
  ui(
    "Container",
    [children, str("maxW"), bool("centerContent"), bool("fluid")],
    'Centers + max-widths content. `maxW` takes a size token ("md", "3xl", "6xl").',
    { maxW: "3xl" },
  ),
  ui("Spacer", [], "Flexible gap inside a Flex/HStack — pushes siblings apart."),

  // --- surfaces + data display ---
  part(
    "Card.Root",
    [children, enumProp("variant", ["elevated", "outline", "subtle"], "outline"), sizes(SM_LG)],
    "Card surface — compose Card.Header (Card.Title, Card.Description) / Card.Body / Card.Footer.",
    { variant: "outline" },
  ),
  part("Card.Header", [children], "Card title area — put Card.Title and Card.Description inside."),
  part("Card.Title", [children], undefined, { children: "Team" }),
  part("Card.Description", [children], undefined, { children: "Who can edit this project." }),
  part("Card.Body", [children]),
  part("Card.Footer", [children], "Card action row."),
  part(
    "Alert.Root",
    [
      children,
      enumProp("status", ["info", "warning", "success", "error", "neutral"], "info"),
      enumProp("variant", ["subtle", "surface", "outline", "solid"], "subtle"),
      sizes(SM_LG),
    ],
    "Inline alert banner — compose Alert.Indicator + Alert.Content > Alert.Title + Alert.Description.",
    { status: "info" },
  ),
  part("Alert.Indicator", [], "The status icon."),
  part("Alert.Content", [children], "Wraps the title and description."),
  part("Alert.Title", [children], undefined, { children: "Workspace synced" }),
  part("Alert.Description", [children], undefined, { children: "All changes are saved." }),
  ui(
    "Badge",
    [
      children,
      colorPalette,
      enumProp("variant", ["solid", "subtle", "outline", "surface", "plain"], "subtle"),
      sizes(XS_LG, "sm"),
    ],
    "Small status label.",
    { colorPalette: "green", children: "Active" },
  ),
  part(
    "Tag.Root",
    [
      children,
      colorPalette,
      enumProp("variant", ["subtle", "solid", "outline", "surface"], "surface"),
      sizes(["sm", "md", "lg", "xl"]),
    ],
    "Label chip — larger than Badge. Put the text in a Tag.Label.",
    { colorPalette: "brand" },
  ),
  part("Tag.Label", [children], undefined, { children: "Design" }),
  part(
    "Avatar.Root",
    [
      children,
      sizes(["2xs", "xs", "sm", "md", "lg", "xl", "2xl", "full"]),
      enumProp("variant", ["solid", "subtle", "outline"], "subtle"),
      enumProp("shape", ["square", "rounded", "full"], "full"),
      colorPalette,
    ],
    "Avatar — compose Avatar.Fallback (initials from `name`) and, for a photo, Avatar.Image.",
  ),
  part("Avatar.Image", [str("src"), str("alt")]),
  part("Avatar.Fallback", [str("name"), children], undefined, { name: "Ada Lovelace" }),
  ui("Separator", [
    enumProp("orientation", ["horizontal", "vertical"], "horizontal"),
    enumProp("variant", ["solid", "dashed", "dotted"], "solid"),
  ]),
  ui(
    "Skeleton",
    [children, json("height", "number | string"), bool("loading")],
    "Loading placeholder block; `loading={false}` shows its children instead.",
    { height: "20px" },
  ),
  part(
    "Progress.Root",
    [
      children,
      num("value"),
      num("max"),
      colorPalette,
      sizes(["xs", "sm", "md", "lg", "xl"]),
      enumProp("variant", ["outline", "subtle"], "outline"),
      enumProp("shape", ["square", "rounded", "full"], "rounded"),
      bool("striped"),
    ],
    "Compose Progress.Track > Progress.Range (+ Progress.Label / Progress.ValueText).",
    { value: 62, colorPalette: "brand" },
  ),
  part("Progress.Track", [children], "The rail — put Progress.Range inside."),
  part("Progress.Range", [], "The filled part."),
  part("Progress.Label", [children], undefined, { children: "Storage" }),
  part("Progress.ValueText", [], "The value as text (62%)."),
  part(
    "Stat.Root",
    [children, sizes(SM_LG)],
    "A KPI block — compose Stat.Label + Stat.ValueText + Stat.HelpText.",
  ),
  part("Stat.Label", [children], undefined, { children: "Active users" }),
  part("Stat.ValueText", [children], undefined, { children: "112,893" }),
  part("Stat.HelpText", [children], "Secondary line — put a Stat.UpIndicator inside for a delta.", {
    children: "23% more than last week",
  }),
  part("Stat.UpIndicator", [], "Green up-arrow for a gain."),
  part("Stat.DownIndicator", [], "Red down-arrow for a loss."),

  // --- typography ---
  ui(
    "Heading",
    [
      children,
      enumProp(
        "size",
        ["xs", "sm", "md", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl"],
        "xl",
      ),
      str("as"),
    ],
    "A heading — pick `size` for the scale (`as` sets the tag, default h2).",
    { size: "lg", children: "Team analytics" },
  ),
  ui(
    "Text",
    [children, str("textStyle"), str("fontSize"), str("color"), num("lineClamp"), str("as")],
    'ALL body text. Tone via props or `css`: `color: "fg.muted"` for muted; theme tokens like "brand.600" work.',
    { textStyle: "sm", color: "fg.muted", children: "Updated 2 hours ago" },
  ),

  // --- controls ---
  ui(
    "Button",
    [
      children,
      enumProp("variant", ["solid", "subtle", "surface", "outline", "ghost", "plain"], "solid"),
      colorPalette,
      sizes(["2xs", "xs", "sm", "md", "lg", "xl", "2xl"]),
      bool("disabled"),
      bool("loading"),
    ],
    'Action button. `colorPalette="brand"` is the theme\'s primary. Icons go in as children.',
    { colorPalette: "brand", children: "Submit" },
  ),
  ui(
    "IconButton",
    [
      str("aria-label", false),
      children,
      enumProp("variant", ["solid", "subtle", "surface", "outline", "ghost", "plain"], "solid"),
      colorPalette,
      sizes(["2xs", "xs", "sm", "md", "lg", "xl", "2xl"]),
    ],
    "Icon-only button — give it a velloo `Icon` child + an aria-label.",
    { "aria-label": "Settings", variant: "ghost" },
  ),
  ui(
    "Input",
    [
      str("placeholder"),
      str("value"),
      sizes(["2xs", "xs", "sm", "md", "lg", "xl", "2xl"]),
      enumProp("variant", ["outline", "subtle", "flushed"], "outline"),
    ],
    "A text field. Wrap it in a Field.Root with a Field.Label for a labelled one.",
    { placeholder: "Email address" },
  ),
  ui(
    "Textarea",
    [str("placeholder"), str("value"), enumProp("variant", ["outline", "subtle", "flushed"])],
    undefined,
    { placeholder: "Tell us more…" },
  ),
  part(
    "Field.Root",
    [children, bool("invalid"), bool("required"), bool("disabled")],
    "A labelled form field — compose Field.Label + an Input/Textarea/NativeSelect + Field.HelperText or Field.ErrorText.",
  ),
  part("Field.Label", [children], undefined, { children: "Email" }),
  part("Field.HelperText", [children], undefined, { children: "We'll never share it." }),
  part("Field.ErrorText", [children], "Shows only when Field.Root is `invalid`."),
  part(
    "NativeSelect.Root",
    [
      children,
      sizes(["xs", "sm", "md", "lg", "xl"]),
      enumProp("variant", ["outline", "subtle", "plain", "ghost"]),
    ],
    "A closed select — compose NativeSelect.Field (option children or `placeholder`) + NativeSelect.Indicator.",
  ),
  part("NativeSelect.Field", [str("placeholder"), children], undefined, {
    placeholder: "Pick a role",
  }),
  part("NativeSelect.Indicator", [], "The chevron."),
  part(
    "Checkbox.Root",
    [
      children,
      json("checked", 'boolean | "indeterminate"'),
      bool("defaultChecked"),
      colorPalette,
      sizes(XS_LG),
      enumProp("variant", ["outline", "solid", "subtle"], "solid"),
    ],
    "Compose Checkbox.HiddenInput + Checkbox.Control > Checkbox.Indicator + Checkbox.Label.",
    { defaultChecked: true },
  ),
  part("Checkbox.HiddenInput", []),
  part("Checkbox.Control", [children], "The box — put Checkbox.Indicator inside."),
  part("Checkbox.Indicator", [], "The check mark."),
  part("Checkbox.Label", [children], undefined, { children: "Remember me" }),
  part(
    "RadioGroup.Root",
    [children, str("defaultValue"), colorPalette, sizes(XS_LG)],
    "Compose RadioGroup.Item (`value`) > RadioGroup.ItemHiddenInput + RadioGroup.ItemIndicator + RadioGroup.ItemText; `defaultValue` picks one.",
    { defaultValue: "monthly" },
  ),
  part("RadioGroup.Item", [children, str("value", false)], undefined, { value: "monthly" }),
  part("RadioGroup.ItemHiddenInput", []),
  part("RadioGroup.ItemIndicator", []),
  part("RadioGroup.ItemText", [children], undefined, { children: "Monthly" }),
  part(
    "Switch.Root",
    [
      children,
      bool("checked"),
      bool("defaultChecked"),
      colorPalette,
      sizes(XS_LG),
      enumProp("variant", ["solid", "raised"], "solid"),
    ],
    "Compose Switch.HiddenInput + Switch.Control > Switch.Thumb (+ Switch.Label).",
    { defaultChecked: true, colorPalette: "brand" },
  ),
  part("Switch.HiddenInput", []),
  part("Switch.Control", [children], "The track — put Switch.Thumb inside."),
  part("Switch.Thumb", []),
  part("Switch.Label", [children], undefined, { children: "Notifications" }),
  part(
    "Slider.Root",
    [
      children,
      json("defaultValue", "number[]"),
      num("min"),
      num("max"),
      colorPalette,
      sizes(SM_LG),
    ],
    "Compose Slider.Control > Slider.Track > Slider.Range, + Slider.Thumbs. `defaultValue` is an array ([30]).",
    { defaultValue: [30], colorPalette: "brand" },
  ),
  part("Slider.Control", [children]),
  part("Slider.Track", [children], "The rail — put Slider.Range inside."),
  part("Slider.Range", []),
  part("Slider.Thumbs", [], "One thumb per value."),

  // --- data ---
  part("Table.ScrollArea", [children], "Overflow wrapper — put the Table.Root inside."),
  part(
    "Table.Root",
    [
      children,
      enumProp("variant", ["line", "outline"], "line"),
      sizes(SM_LG),
      bool("striped"),
      bool("interactive"),
      bool("showColumnBorder"),
    ],
    "Data table — compose Table.Header > Table.Row > Table.ColumnHeader and Table.Body > Table.Row > Table.Cell (no data props).",
    { variant: "line" },
  ),
  part("Table.Header", [children]),
  part("Table.Body", [children]),
  part("Table.Row", [children]),
  part("Table.ColumnHeader", [children, str("textAlign")], undefined, { children: "Name" }),
  part("Table.Cell", [children, str("textAlign")], undefined, { children: "Ada Lovelace" }),
  part("Table.Caption", [children]),
  part(
    "Tabs.Root",
    [
      children,
      str("defaultValue"),
      enumProp("variant", ["line", "subtle", "enclosed", "outline", "plain"], "line"),
      colorPalette,
      sizes(SM_LG),
      bool("fitted"),
    ],
    "Compose Tabs.List (Tabs.Trigger children) + Tabs.Content panes; a trigger and its pane share a `value`, and `defaultValue` picks the visible one.",
    { defaultValue: "overview" },
  ),
  part("Tabs.List", [children]),
  part("Tabs.Trigger", [children, str("value", false)], undefined, {
    value: "overview",
    children: "Overview",
  }),
  part("Tabs.Content", [children, str("value", false)], undefined, { value: "overview" }),
  part(
    "Tabs.Indicator",
    [],
    "The moving highlight under the active trigger (subtle/enclosed variants).",
  ),
  part(
    "List.Root",
    [
      children,
      json("gap", "number | string"),
      enumProp("variant", ["marker", "plain"], "marker"),
      str("as"),
    ],
    'Compose with List.Item children; `as="ol"` for a numbered list.',
    { gap: 2 },
  ),
  part("List.Item", [children], undefined, { children: "Deploy finished" }),
  part(
    "Breadcrumb.Root",
    [children, sizes(["sm", "md", "lg"])],
    "Compose Breadcrumb.List > Breadcrumb.Item > Breadcrumb.Link, with Breadcrumb.Separator between items and Breadcrumb.CurrentLink for the last.",
  ),
  part("Breadcrumb.List", [children]),
  part("Breadcrumb.Item", [children]),
  part("Breadcrumb.Link", [children, str("href")], undefined, { href: "#", children: "Home" }),
  part("Breadcrumb.CurrentLink", [children], undefined, { children: "Reports" }),
  part("Breadcrumb.Separator", [children]),

  // --- overlay surface — canvas-safe: rendered OPEN + inline in design mode
  // (chakra's own overlays portal and SSR to nothing; their parts need the
  // Root's context), so build the content directly inside them. ---
  part(
    "Dialog.Root",
    [children, enumProp("size", ["xs", "sm", "md", "lg", "xl", "cover", "full"], "md")],
    "Modal dialog — renders open + inline in design mode. Compose Dialog.Root > Dialog.Backdrop + Dialog.Positioner > Dialog.Content > Dialog.Header (Dialog.Title) / Dialog.Body / Dialog.Footer (+ Dialog.CloseTrigger). Emitted code needs open/onOpenChange wiring and a Portal.",
    { size: "md" },
  ),
  part(
    "Dialog.Trigger",
    [children, bool("asChild")],
    "Wraps the element that opens the dialog — renders it as-is.",
  ),
  part(
    "Dialog.Backdrop",
    [],
    "Renders nothing in design mode (kept for chakra-idiomatic composition).",
  ),
  part("Dialog.Positioner", [children], "Renders its children as-is in design mode."),
  part("Dialog.Content", [children], "The dialog surface."),
  part("Dialog.Header", [children]),
  part("Dialog.Title", [children], undefined, { children: "Delete item?" }),
  part("Dialog.Body", [children]),
  part("Dialog.Footer", [children], "Right-aligned action row."),
  part("Dialog.CloseTrigger", [], "Pinned top-right close button."),
  part(
    "Drawer.Root",
    [children, enumProp("placement", ["start", "end", "top", "bottom"], "end")],
    "A side panel — renders inline as a fixed-width column in design mode. Compose like Dialog: Drawer.Backdrop + Drawer.Positioner > Drawer.Content > Drawer.Header/Drawer.Body/Drawer.Footer.",
  ),
  part("Drawer.Trigger", [children, bool("asChild")], "Wraps the element that opens the drawer."),
  part("Drawer.Backdrop", [], "Renders nothing in design mode."),
  part("Drawer.Positioner", [children]),
  part("Drawer.Content", [children], "The drawer surface column."),
  part("Drawer.Header", [children]),
  part("Drawer.Title", [children], undefined, { children: "Filters" }),
  part("Drawer.Body", [children]),
  part("Drawer.Footer", [children]),
  part("Drawer.CloseTrigger", []),
  part(
    "Popover.Root",
    [children],
    "The trigger renders inline with the surface pinned open below it. Compose Popover.Trigger (wrapping the trigger) + Popover.Positioner > Popover.Content > Popover.Header/Popover.Body.",
  ),
  part(
    "Popover.Trigger",
    [children, bool("asChild")],
    "Wraps the trigger element — renders it as-is.",
  ),
  part("Popover.Positioner", [children]),
  part("Popover.Content", [children], "The popover surface, pinned open."),
  part("Popover.Header", [children]),
  part("Popover.Title", [children], undefined, { children: "Details" }),
  part("Popover.Body", [children]),
  part("Popover.Footer", [children]),
  part("Popover.Arrow", [], "Renders nothing in design mode."),
  part(
    "Menu.Root",
    [children],
    "The trigger renders inline with the menu pinned open below it. Compose Menu.Trigger (wrapping a Button) + Menu.Positioner > Menu.Content > Menu.Item/Menu.Separator.",
  ),
  part(
    "Menu.Trigger",
    [children, bool("asChild")],
    "Wraps the trigger element — renders it as-is.",
  ),
  part("Menu.Positioner", [children]),
  part("Menu.Content", [children], "The menu surface, pinned open."),
  part("Menu.Item", [children, str("value", false)], undefined, {
    value: "edit",
    children: "Edit",
  }),
  part("Menu.Separator", []),
  part(
    "Tooltip.Root",
    [children],
    "Compose Tooltip.Trigger (wrapping the trigger) + Tooltip.Positioner > Tooltip.Content; the content shows beside the trigger as a dark pill in design mode.",
  ),
  part("Tooltip.Trigger", [children, bool("asChild")]),
  part("Tooltip.Positioner", [children]),
  part("Tooltip.Content", [children], undefined, { children: "Copy to clipboard" }),
  part("Tooltip.Arrow", [], "Renders nothing in design mode."),

  // Framework-neutral velloo helpers (chakra's @chakra-ui/icons isn't shipped).
  // source:"velloo" — sized/styled via props (NOT `css` or Tailwind: a chakra
  // folder has no JIT). `Icon` emits a lucide-react import in codegen.
  helper(
    "Icon",
    [
      { name: "name", type: "string", optional: false, control: "icon" },
      { name: "size", type: "number", optional: true, control: "number" },
    ],
    "A lucide icon — chakra's icon set isn't bundled. Set the pixel `size` prop (not `css`). `name` is a lucide id (PascalCase or kebab). Emits a `lucide-react` import.",
    { name: "ArrowRight", size: 20 },
  ),
  helper(
    "Image",
    [
      { name: "src", type: "string", optional: false, control: "string" },
      { name: "alt", type: "string", optional: false, control: "string" },
    ],
    "An image. Use velloo assets (`/assets/…`) or a URL.",
  ),
  helper(
    "Placeholder",
    [{ name: "label", type: "string", optional: true, control: "string" }],
    "A labeled placeholder box for imagery you haven't authored yet (avatars, hero shots).",
  ),
  helper(
    "SVG",
    [
      { name: "content", type: "string", optional: false, control: "string" },
      { name: "viewBox", type: "string", optional: false, control: "string" },
      { name: "preserveAspectRatio", type: "string", optional: true, control: "string" },
    ],
    "Raw inline SVG markup.",
  ),
  helper("Layer", [children], "An absolutely-positioned overlay layer for stacked composition."),
  helper(
    "Gradient",
    helperDescriptors(["Gradient"])[0]?.props ?? [],
    "A gradient fill block — `preset` picks the colors, `direction` the angle.",
  ),
  helper(
    "Prose",
    [
      children,
      { name: "preset", type: "string", optional: true, control: "string" },
      { name: "as", type: "string", optional: true, control: "string" },
    ],
    "A long-form content region. Everything inside — Text, Heading, lists, quotes, code, tables — picks up the theme typeset's proportions and vertical rhythm automatically. `preset` selects a named typeset (see set_typeset). Reach for this for articles, docs, and marketing copy instead of setting sizes block by block.",
    { as: "article" },
  ),
];
