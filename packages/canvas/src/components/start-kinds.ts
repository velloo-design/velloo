import type { SketchbookPage, SketchbookScope } from "@velloo/schema";
import { Box, Globe, LayoutTemplate, type LucideIcon, Palette, PenLine } from "lucide-react";

/**
 * What a design starts on, as `velloo init` and every start on the canvas
 * name it, in this order: a page of the app (or a new one), something new in
 * the person's words, one component, a page captured from the browser — and,
 * on the canvas, a Look on its own.
 */
export type StartKind = "page" | "new" | "component" | "capture" | "look";

export interface StartThing {
  kind: StartKind;
  /** For `page`: a page the app doesn't have yet. */
  newPage?: boolean | undefined;
}

/** Something the app has, whose look the person can keep or leave. */
export const existingThing = (thing: StartThing): boolean =>
  thing.kind === "component" ||
  thing.kind === "capture" ||
  (thing.kind === "page" && !thing.newPage);

/** The starts that need the app: there is no page or component to redesign without one. */
const needsApp = (kind: StartKind): boolean => kind === "page" || kind === "component";

/** The starts, as the canvas lists them. Init's own labels come from the setup server and read the same. */
export const START_KINDS: { kind: StartKind; title: string; body: string; Icon: LucideIcon }[] = [
  {
    kind: "page",
    title: "Redesign a page",
    body: "One of your pages, or a new one, explored as directions and mocks.",
    Icon: LayoutTemplate,
  },
  {
    kind: "new",
    title: "Design something new",
    body: "Say what you need; your agent writes the brief and you pick from directions.",
    Icon: PenLine,
  },
  {
    kind: "component",
    title: "Redesign a component",
    body: "One region or widget, tried several ways, the rest of the page kept.",
    Icon: Box,
  },
  {
    kind: "capture",
    title: "Capture a page",
    body: "A page from the browser, signed in if it needs it, then redesigned.",
    Icon: Globe,
  },
  {
    kind: "look",
    title: "Explore palettes & type",
    body: "Colours and fonts side by side, then keep one as a theme look.",
    Icon: Palette,
  },
];

export const startTitle = (kind: StartKind): string =>
  START_KINDS.find((s) => s.kind === kind)?.title ?? kind;

/** The starts a design can offer: those needing the app only when it has one. */
export const startKindsFor = (hasApp: boolean | null): typeof START_KINDS =>
  START_KINDS.filter((s) => hasApp !== false || !needsApp(s.kind));

/** A sketchbook start with `custom` scope needs the person's words for what changes. */
export const changesSaid = (scope: SketchbookScope, changes: string): boolean =>
  scope !== "custom" || changes.trim().length > 0;

/**
 * A start as an entry point opens it: the kind, and what the entry point
 * already knows — the page a frame shows, the component selected, what the
 * person typed — so the start page asks only for the rest.
 */
export interface StartRequest {
  kind: StartKind;
  page?: SketchbookPage | undefined;
  component?: string | undefined;
  request?: string | undefined;
  /** The board it was started from: the one whose look it follows by default. */
  board?: string | undefined;
}
