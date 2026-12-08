import type { SketchbookSubject } from "@velloo/schema";
import { ChevronRight } from "lucide-react";
import { START_KINDS, type StartKind } from "../start-kinds.ts";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "../ui/item.tsx";

/** What a sketchbook is beside its name, when that isn't a page: a Look explored on its own. */
export const subjectNote = (subject: SketchbookSubject): string | null =>
  subject === "look" ? "Palettes & type" : null;

/** One start as a row to click: what it does, said plainly. */
export function StartRow({
  kind,
  onPick,
  className,
  compact = false,
  body,
}: {
  kind: StartKind;
  onPick: (kind: StartKind) => void;
  className?: string;
  /** The title alone, for a narrow panel. */
  compact?: boolean;
  /** Said in place of the start's own description, when the entry point knows more. */
  body?: string | undefined;
}) {
  const start = START_KINDS.find((s) => s.kind === kind);
  if (!start) return null;
  return (
    <Item
      asChild
      variant="outline"
      size="sm"
      className={`cursor-pointer bg-background text-left hover:bg-muted/50 ${className ?? ""}`}
    >
      <button type="button" onClick={() => onPick(kind)} data-sketchbook-flow={kind}>
        <ItemMedia variant="icon">
          <start.Icon className="size-[18px]" />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle>{start.title}</ItemTitle>
          {compact ? null : (
            <ItemDescription className="text-xs">{body ?? start.body}</ItemDescription>
          )}
        </ItemContent>
        <ItemActions>
          <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
        </ItemActions>
      </button>
    </Item>
  );
}
