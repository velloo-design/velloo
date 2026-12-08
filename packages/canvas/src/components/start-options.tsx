import type { SketchbookScope } from "@velloo/schema";
import { LayoutTemplate } from "lucide-react";
import { type Choice, Choices } from "./Choices.tsx";
import { SketchbookMark } from "./Sketchbook/SketchbookMark.tsx";
import { existingThing, type StartThing } from "./start-kinds.ts";
import { themeLabel } from "./theme-label.ts";
import { Field, FieldLabel, FieldLegend, FieldSet } from "./ui/field.tsx";
import { NativeSelect, NativeSelectOption } from "./ui/native-select.tsx";
import { Textarea } from "./ui/textarea.tsx";

/** The way to do the start on a board instead: recreate what exists, or design what doesn't. */
function boardChoice(thing: StartThing): Choice<"board"> {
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
function HowChoice({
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

/** The board a sketchbook can follow, and the others it could follow instead. */
export interface FollowOption {
  board: { id: string; name: string; look: string };
  boards: { id: string; name: string }[];
  onBoard(id: string): void;
}

/**
 * What the directions may change: everything, the layout alone, or what the
 * person says. With a board to follow, the layout alone reads as following
 * that board's look, and the board can be swapped. Something new (`fresh`)
 * has nothing of its own to change in part: it follows a board or doesn't.
 */
export function ScopeChoice({
  id,
  scope,
  onScope,
  changes,
  onChanges,
  follow,
  fresh = false,
}: {
  /** Names the box for the person's words, unique on the page. */
  id: string;
  scope: SketchbookScope;
  onScope(scope: SketchbookScope): void;
  changes: string;
  onChanges(changes: string): void;
  follow?: FollowOption | undefined;
  fresh?: boolean;
}) {
  const choices: Choice<SketchbookScope>[] = [
    follow
      ? {
          value: "layout",
          label: `Follow “${follow.board.name}”`,
          hint: `Keep its look (${themeLabel(follow.board.look)}): palette, type and shape stay; directions are layouts`,
          icon: <LayoutTemplate />,
        }
      : {
          value: "layout",
          label: "Layout only",
          hint: "Keep your palette and type; rethink composition and hierarchy",
        },
    fresh
      ? { value: "all", label: "A new look", hint: "Directions propose their own palette and type" }
      : { value: "all", label: "Everything", hint: "Layout, palette and type — a fresh look" },
    ...(fresh
      ? []
      : [
          {
            value: "custom" as const,
            label: "Something specific",
            hint: "Say what to change, and the rest stays",
          },
        ]),
  ];
  return (
    <FieldSet data-start-scope>
      <FieldLegend variant="label">{fresh ? "Its look" : "What can change"}</FieldLegend>
      <Choices<SketchbookScope>
        label={fresh ? "Its look" : "What can change"}
        columns={2}
        value={scope}
        onChange={onScope}
        choices={choices}
      />
      {follow && scope === "layout" && follow.boards.length > 1 ? (
        <Field orientation="horizontal" className="w-auto">
          <FieldLabel htmlFor={`${id}-board`} className="text-xs font-normal text-muted-foreground">
            Board to follow
          </FieldLabel>
          <NativeSelect
            id={`${id}-board`}
            size="sm"
            value={follow.board.id}
            onChange={(e) => follow.onBoard(e.target.value)}
            data-start-follow
          >
            {follow.boards.map((b) => (
              <NativeSelectOption key={b.id} value={b.id}>
                {b.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
      ) : null}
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
