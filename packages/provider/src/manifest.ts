/**
 * Prop and component metadata shared by every Velloo component provider.
 * The shadcn snapshot ships one of these (generated from its TSX via
 * ts-morph at build time); future providers (MUI, no-lib, host-scan)
 * generate their own at provider-load time.
 */

export type ControlType = "boolean" | "number" | "string" | "color" | "enum" | "icon";

/**
 * The shelf a component sits on, for browsing a library too large to read
 * linearly. Deliberately coarse and framework-neutral: the same nine shelves
 * have to hold shadcn's ~55 families, MUI's, and six bare primitives, so they
 * name *what a component is for* rather than any library's own file layout.
 *
 * Distinct from `category`, which is the two-value ui/typography split the
 * inspector and the on-disk extension schema already speak.
 */
export const COMPONENT_GROUPS = [
  { id: "actions", label: "Actions" },
  { id: "forms", label: "Forms & Inputs" },
  { id: "display", label: "Display" },
  { id: "feedback", label: "Feedback" },
  { id: "navigation", label: "Navigation" },
  { id: "overlays", label: "Overlays" },
  { id: "layout", label: "Layout" },
  { id: "typography", label: "Typography" },
  { id: "visuals", label: "Visuals" },
  { id: "chat", label: "Chat & AI" },
] as const;

export type ComponentGroup = (typeof COMPONENT_GROUPS)[number]["id"];

/** Where a descriptor with no `group` lands, so no component is unreachable. */
export const UNGROUPED_LABEL = "Components";

export function groupLabel(group: ComponentGroup | undefined): string {
  return COMPONENT_GROUPS.find((g) => g.id === group)?.label ?? UNGROUPED_LABEL;
}

export interface PropDescriptor {
  name: string;
  /** Raw TS type string from ts-morph (e.g. "boolean | undefined"). */
  type: string;
  optional: boolean;
  defaultValue?: string | undefined;
  /** Inferred control type for the inspector. */
  control: ControlType;
  /** Allowed values when `control === "enum"`. */
  enumValues?: (string | number)[] | undefined;
  /**
   * The framework's own name for this prop, when designs use velloo's uniform
   * one — compose lowers `<span>` to `as="span"` on every library's element
   * component, but MUI's `Box` documents and types that as `component`. Emitted
   * code uses this name. Absent ⇒ the prop emits under `name`.
   */
  nativeName?: string | undefined;
}

export interface ComponentDescriptor {
  id: string;
  category: "ui" | "typography";
  /**
   * Provenance tag — "shadcn" for vendored upstream primitives, "velloo" for
   * Velloo's own helpers (Heading, Text, Icon, Placeholder, SVG, Image,
   * Layer, Gradient, Divider). Other providers may use their own tags
   * (e.g. "mui", "host") at runtime; the type stays a free-form string
   * so providers can add their own values without churning this schema.
   */
  source: "shadcn" | "velloo" | (string & {});
  /** Browsing shelf; absent means the catch-all bucket. */
  group?: ComponentGroup | undefined;
  /**
   * The compound root this component belongs to — `"Field"` for `FieldLabel`,
   * and for `Field` itself. Most of a modern library is sub-pieces (211 of the
   * snapshot's 292 entries take only `className`/`children`), which are
   * meaningless alone and misleading as peers of their root: what an agent
   * needs is that `Field` is *composed of* `FieldLabel` + `FieldDescription` +
   * `FieldError`. Grouping by this turns a flat 292-name list into ~55
   * families that state their own shape.
   */
  family?: string | undefined;
  /**
   * The library's own name for the unit this component ships in — for shadcn,
   * the registry item and so the filename (`ButtonGroupSeparator` →
   * `button-group`). Set by whatever generated the manifest, which is the only
   * thing that knows it; inferring it from the id means guessing where a
   * component lives, and a wrong guess resolves to some *other* component's
   * file rather than failing. Absent for libraries that install as one package.
   */
  registryName?: string | undefined;
  /**
   * The native export this id maps to, when the two differ — antd's
   * `Typography.Title` is browsable only as the flat id `TypographyTitle`
   * (a manifest id and a JSX `$ref` cannot carry a dot), so the dotted path
   * lives here and emitted code uses it verbatim. Absent ⇒ the id *is* the
   * export name.
   */
  nativeExport?: string | undefined;
  props: PropDescriptor[];
  /** Native wrappers such as Html accept arbitrary element-specific attributes
   * in addition to the props listed for browsing and inspector controls. */
  allowUnknownProps?: boolean | undefined;
  /**
   * Prop names the component takes beyond `props`, which aren't listed for
   * browsing or the inspector — props no design sets by value (`component`,
   * callbacks) and the DOM attributes a component forwards (`href` on Link).
   * Compose doesn't warn on them.
   */
  accepts?: readonly string[] | undefined;
  /**
   * Renders one HTML element and nothing of its own — no default classes,
   * styles or chrome — so how it looks is exactly the props it is given.
   * Another library's component of the same name that is also a bare element
   * (Mantine's `Box`) renders identically, so swapping one for the other can't
   * change a pixel, and a clash between them is not worth reporting.
   */
  plainElement?: boolean | undefined;
  designModeNotes?: string | undefined;
  /**
   * Canonical props for one working instance — the fastest way for an
   * agent to use an unfamiliar component correctly (prop names tell
   * you *what* exists; the example shows *shapes*, e.g. Chart's
   * `data: [{ x, y }]`).
   */
  example?: Record<string, unknown> | undefined;
}

export type Manifest = ComponentDescriptor[];
