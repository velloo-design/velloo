import type { ComponentDescriptor, PropDescriptor } from "@velloo/provider";
import { children, num, str } from "@velloo/provider/prop-builders";
import { helperDescriptors } from "./descriptors.ts";

export interface AdapterHelperOptions {
  /** The prop these helpers take their styling on in this adapter. */
  styleProp: PropDescriptor;
  /** Why the framework's own icons aren't there: "MUI has no bundled icon set". */
  iconSet: string;
  /** What an agent might reach for to size an icon, and shouldn't. */
  notSizedBy: string;
  /** The framework's text components, as `Prose`'s note names them. */
  textComponents: string;
}

/**
 * The velloo helpers a component-library adapter (MUI, antd, Chakra) offers
 * beside the library, described for a folder with no Tailwind JIT: sized and
 * styled through props, never classes. A subpath, not part of the index: a
 * browser bundle of the helpers has no use for it.
 */
export function adapterHelperDescriptors(opts: AdapterHelperOptions): ComponentDescriptor[] {
  const helper = (
    id: string,
    props: PropDescriptor[],
    notes: string,
    example?: Record<string, unknown>,
  ): ComponentDescriptor => ({
    id,
    category: "ui",
    source: "velloo",
    props: [...props, opts.styleProp],
    designModeNotes: notes,
    example,
  });
  return [
    helper(
      "Icon",
      [{ name: "name", type: "string", optional: false, control: "icon" }, num("size")],
      `A lucide icon — ${opts.iconSet}. Set the pixel \`size\` prop (not ${opts.notSizedBy}). \`name\` is a lucide id (PascalCase or kebab). Emits a \`lucide-react\` import.`,
      { name: "ArrowRight", size: 20 },
    ),
    helper(
      "Image",
      [str("src", false), str("alt", false)],
      "An image. Use velloo assets (`/assets/…`) or a URL.",
    ),
    helper(
      "Placeholder",
      [str("label")],
      "A labeled placeholder box for imagery you haven't authored yet (avatars, hero shots).",
    ),
    helper(
      "SVG",
      [str("content", false), str("viewBox", false), str("preserveAspectRatio")],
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
      [children, str("preset"), str("as")],
      `A long-form content region. Everything inside — ${opts.textComponents}, lists, quotes, code, tables — picks up the theme typeset's proportions and vertical rhythm automatically. \`preset\` selects a named typeset (see set_typeset). Reach for this for articles, docs, and marketing copy instead of setting sizes block by block.`,
      { as: "article" },
    ),
  ];
}
