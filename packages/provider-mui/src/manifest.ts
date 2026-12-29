import { adapterHelperDescriptors } from "@velloo/helpers/adapter-descriptors";
import type { ComponentDescriptor, Manifest, PropDescriptor } from "@velloo/provider";
import generated from "./manifest.generated.json" with { type: "json" };

/**
 * The MUI manifest: each component's props are read from @mui/material's own
 * type declarations (`scripts/build-manifest.ts` → `manifest.generated.json`),
 * so they are exactly what MUI takes. Written here by hand is only what types
 * can't say: how a component behaves on the canvas, and an example.
 */

const sx: PropDescriptor = {
  name: "sx",
  type: "SxProps | undefined",
  optional: true,
  control: "string",
};

type Generated = {
  components: Record<string, { props: PropDescriptor[]; accepts: string[] }>;
  sets: Record<string, string[]>;
};
const GENERATED = generated as unknown as Generated;

/** Overlays render open and inline on the canvas, so whether one is open isn't a design's to set. */
const OVERLAYS = new Set(["Dialog", "Menu", "Popover", "Drawer", "Snackbar"]);

const NOTES: Record<string, { notes: string; example?: Record<string, unknown> }> = {
  Box: {
    notes:
      'Generic layout primitive; style via sx. `as` renders another HTML tag ("span", "section") and emits as MUI\'s `component`.',
  },
  Stack: { notes: "Flex layout; set spacing via sx or the spacing prop." },
  Container: { notes: "Centers + max-widths content." },
  Button: {
    notes: "Action button.",
    example: { variant: "contained", color: "primary", children: "Submit" },
  },
  Typography: {
    notes: "All text. Pick variant for the type scale; this is MUI's Heading + Text.",
    example: { variant: "h4", children: "Team analytics" },
  },
  Dialog: {
    notes:
      "Modal dialog surface — renders open + inline in design mode. Fill it with DialogTitle / DialogContent / DialogActions.",
    example: { maxWidth: "sm" },
  },
  DialogTitle: { notes: "The dialog's heading row." },
  DialogContent: { notes: "The dialog's body." },
  DialogContentText: { notes: "Secondary text inside DialogContent." },
  DialogActions: { notes: "The dialog's button row (right-aligned)." },
  Menu: { notes: "A menu surface holding MenuItems — renders open + inline in design mode." },
  Popover: { notes: "A popover surface — renders open + inline in design mode." },
  Drawer: { notes: "A side panel — renders inline as a fixed-width column in design mode." },
  Snackbar: {
    notes: "A toast — renders inline as a dark pill in design mode. Use `message` or children.",
    example: { message: "Saved" },
  },
};

/**
 * Compose writes `<span>` as `as="span"` on every library's element; MUI types
 * and documents the override as `component`, so it emits as that.
 */
const EXTRA: Record<string, PropDescriptor[]> = {
  Box: [{ name: "as", type: "string", optional: true, control: "string", nativeName: "component" }],
};

function ui(id: string): ComponentDescriptor {
  const entry = GENERATED.components[id];
  if (!entry) throw new Error(`manifest.generated.json has no ${id}: run \`bun run manifest\``);
  const props = entry.props.filter((p) => !(OVERLAYS.has(id) && p.name === "open"));
  const note = NOTES[id];
  return {
    id,
    category: "ui",
    source: "mui",
    props: [...props, ...(EXTRA[id] ?? []), sx],
    accepts: entry.accepts.flatMap((key) => GENERATED.sets[key] ?? []),
    designModeNotes: note?.notes,
    example: note?.example,
  };
}

const className: PropDescriptor = {
  name: "className",
  type: "string | undefined",
  optional: true,
  control: "string",
};

export const MUI_MANIFEST: Manifest = [
  ...Object.keys(GENERATED.components).map(ui),

  // Framework-neutral velloo helpers (MUI bundles no icon set; @mui/icons-material
  // isn't shipped). source:"velloo" — sized/styled via props (NOT sx/Tailwind: a
  // MUI folder has no JIT). `Icon` emits a lucide-react import in codegen.
  ...adapterHelperDescriptors({
    styleProp: className,
    iconSet: "MUI has no bundled icon set",
    notSizedBy: "Tailwind",
    textComponents: "Typography, headings",
  }),
];
