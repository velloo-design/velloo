import type { SketchbookScope } from "@velloo/schema";
import { Box, Globe, LayoutTemplate, type LucideIcon, Palette, PenLine } from "lucide-react";
import { type Choice, Choices } from "./Choices.tsx";
import { SketchbookMark } from "./Sketchbook/SketchbookMark.tsx";
import { Field, FieldLabel, FieldLegend, FieldSet } from "./ui/field.tsx";
import { Textarea } from "./ui/textarea.tsx";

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
export const needsApp = (kind: StartKind): boolean => kind === "page" || kind === "component";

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

/** The way to do the start on a board instead: recreate what exists, or design what doesn't. */
export function boardChoice(thing: StartThing): Choice<"board"> {
  const icon = <LayoutTemplate />;
  if (!existingThing(thing))
    return {
      value: "board",
      label: "Design it on a board",
      hint: "Your agent designs it straight away, with alternatives beside it",
      icon,
    };
  return {
    value: "board",
    label: "Recreate it first",
    hint:
      thing.kind === "component"
        ? "Match the real one, then try variations beside it"
        : "Match the real page, then try alternatives beside it",
    icon,
  };
}

/** A sketchbook start with `custom` scope needs the person's words for what changes. */
export const changesSaid = (scope: SketchbookScope, changes: string): boolean =>
  scope !== "custom" || changes.trim().length > 0;

/** A sketchbook, or the board. */
export function HowChoice({
  thing,
  sketchbook,
  onSketchbook,
}: {
  thing: StartThing;
  sketchbook: boolean;
  onSketchbook(sketchbook: boolean): void;
}) {
  return (
    <FieldSet>
      <FieldLegend variant="label">How to explore it</FieldLegend>
      <Choices<"sketchbook" | "board">
        label="How to explore it"
        columns={2}
        value={sketchbook ? "sketchbook" : "board"}
        onChange={(how) => onSketchbook(how === "sketchbook")}
        choices={[
          {
            value: "sketchbook",
            label: "Design with a sketchbook",
            hint: "Your agent writes a brief, then you pick from directions, mood boards and mocks",
            icon: <SketchbookMark />,
          },
          boardChoice(thing),
        ]}
      />
    </FieldSet>
  );
}

/**
 * What the directions may change, for something the app already has:
 * everything, the layout alone, or what the person says.
 */
export function ScopeChoice({
  id,
  scope,
  onScope,
  changes,
  onChanges,
}: {
  /** Names the box for the person's words, unique on the page. */
  id: string;
  scope: SketchbookScope;
  onScope(scope: SketchbookScope): void;
  changes: string;
  onChanges(changes: string): void;
}) {
  return (
    <FieldSet data-start-scope>
      <FieldLegend variant="label">What can change</FieldLegend>
      <Choices<SketchbookScope>
        label="What can change"
        columns={2}
        value={scope}
        onChange={onScope}
        choices={[
          { value: "all", label: "Everything", hint: "Layout, palette and type — a fresh look" },
          {
            value: "layout",
            label: "Layout only",
            hint: "Keep your palette and type; rethink composition and hierarchy",
          },
          {
            value: "custom",
            label: "Something specific",
            hint: "Say what to change, and the rest stays",
          },
        ]}
      />
      {scope === "custom" ? (
        <Field>
          <FieldLabel htmlFor={id} className="sr-only">
            What to change
          </FieldLabel>
          <Textarea
            id={id}
            rows={2}
            autoFocus
            maxLength={2000}
            placeholder="e.g. a bolder hero and a clearer pricing table; keep the colours"
            value={changes}
            onChange={(e) => onChanges(e.target.value)}
          />
        </Field>
      ) : null}
    </FieldSet>
  );
}

/**
 * How to explore a start — a sketchbook first, or the board — and, for
 * something the app has, what the directions may change. How many directions
 * is never asked here: it is picked once the brief is written and read.
 */
export function ExploreOptions({
  thing,
  sketchbook,
  onSketchbook,
  scope,
  onScope,
  changes,
  onChanges,
  changesId,
}: {
  thing: StartThing;
  sketchbook: boolean;
  onSketchbook(sketchbook: boolean): void;
  scope: SketchbookScope;
  onScope(scope: SketchbookScope): void;
  changes: string;
  onChanges(changes: string): void;
  changesId: string;
}) {
  return (
    <>
      <HowChoice thing={thing} sketchbook={sketchbook} onSketchbook={onSketchbook} />
      {sketchbook && existingThing(thing) ? (
        <ScopeChoice
          id={changesId}
          scope={scope}
          onScope={onScope}
          changes={changes}
          onChanges={onChanges}
        />
      ) : null}
    </>
  );
}
