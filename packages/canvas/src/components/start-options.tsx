import type { SketchbookScope } from "@velloo/schema";
import { LayoutTemplate } from "lucide-react";
import { type Choice, Choices } from "./Choices.tsx";
import { SketchbookMark } from "./Sketchbook/SketchbookMark.tsx";
import { existingThing, type StartThing } from "./start-kinds.ts";
import { Field, FieldLabel, FieldLegend, FieldSet } from "./ui/field.tsx";
import { Textarea } from "./ui/textarea.tsx";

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
