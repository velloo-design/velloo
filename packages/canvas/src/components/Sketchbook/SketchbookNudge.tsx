import { ArrowRight, ChevronDown, ChevronRight, Ellipsis } from "lucide-react";
import { useEffect } from "react";
import { useCanvas } from "../../store.ts";
import { toastError } from "../../toast.ts";
import { type StartKind, startKindsFor } from "../start-kinds.ts";
import { Button } from "../ui/button.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible.tsx";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemHeader,
  ItemMedia,
  ItemTitle,
} from "../ui/item.tsx";
import { StartRow } from "./flows.tsx";
import { useHasApp } from "./PagePicker.tsx";
import { SketchbookMark } from "./SketchbookMark.tsx";

/** The starts offered here; the rest are a click away on the sketchbook home. */
const OFFERED: StartKind[] = ["page", "new"];

/**
 * The way into the sketchbook from the Agent tab: its name, which opens the
 * sketchbook home, the two commonest starts, and More for the rest, on the
 * home too. Gone while the sketchbook itself is open. `collapsed`, it is one
 * quiet button that opens to the same card, for a place where the
 * conversation comes first.
 */
export function SketchbookNudge({ collapsed = false }: { collapsed?: boolean } = {}) {
  const view = useCanvas((s) => s.view);
  const open = useCanvas((s) => s.openSketchbook);
  const start = useCanvas((s) => s.startSketchbook);
  const hasApp = useHasApp();
  if (view === "sketchbook") return null;
  const home = () => void open(null).catch((err) => toastError(err, "Could not open sketchbook"));
  const card = (
    <Item
      variant="outline"
      size="sm"
      className="gap-2 bg-background"
      data-sketchbook-nudge="sketchbook"
    >
      <ItemHeader className="justify-start">
        <button
          type="button"
          className="-m-1 flex min-w-0 items-center gap-2.5 rounded-md p-1 text-left outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
          onClick={home}
          data-sketchbook-nudge="home"
        >
          <SketchbookMark className="size-[18px] shrink-0" />
          <ItemContent className="min-w-0 gap-0">
            <ItemTitle>Sketchbook</ItemTitle>
            <ItemDescription className="text-xs">
              Directions in pictures, before your agent designs.
            </ItemDescription>
          </ItemContent>
        </button>
      </ItemHeader>
      {startKindsFor(hasApp)
        .filter((s) => OFFERED.includes(s.kind))
        .map((s) => (
          <StartRow
            key={s.kind}
            kind={s.kind}
            compact
            className="basis-full"
            onPick={(kind) =>
              void start(kind).catch((err) => toastError(err, "Could not start a sketchbook"))
            }
          />
        ))}
      <Item
        asChild
        variant="outline"
        size="sm"
        className="basis-full cursor-pointer bg-background text-left hover:bg-muted/50"
      >
        <button type="button" onClick={home} data-sketchbook-nudge="more">
          <ItemMedia variant="icon">
            <Ellipsis className="size-[18px]" />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle>More</ItemTitle>
          </ItemContent>
          <ItemActions>
            <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
          </ItemActions>
        </button>
      </Item>
    </Item>
  );
  if (!collapsed) return card;
  return (
    <Collapsible className="flex flex-col items-center gap-2" data-sketchbook-nudge="collapsed">
      <CollapsibleTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="group gap-1.5 text-xs font-normal text-muted-foreground"
        >
          <SketchbookMark className="size-4 shrink-0" />
          Explore directions first
          <ChevronDown
            className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none"
            aria-hidden
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="w-full">{card}</CollapsibleContent>
    </Collapsible>
  );
}

/**
 * Above a conversation that runs a sketchbook, while the person is
 * elsewhere on the canvas (on the board it built, say): the way back to it.
 */
export function SketchbookLink({ sessionId }: { sessionId: string }) {
  const view = useCanvas((s) => s.view);
  const all = useCanvas((s) => s.sketchbooks);
  const open = useCanvas((s) => s.openSketchbook);
  useEffect(() => {
    if (useCanvas.getState().sketchbooks === null) {
      void useCanvas
        .getState()
        .loadSketchbooks()
        .catch(() => {});
    }
  }, []);
  const linked = all?.find((a) => a.agentSession === sessionId);
  if (!linked || view === "sketchbook") return null;
  return (
    <div
      data-sketchbook-link
      className="flex items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5 text-xs"
    >
      <SketchbookMark className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        Sketchbook · <span className="text-foreground">{linked.name}</span>
      </span>
      <Button
        variant="ghost"
        size="xs"
        onClick={() =>
          void open(linked.id).catch((err) => toastError(err, "Could not open sketchbook"))
        }
      >
        Open
        <ArrowRight />
      </Button>
    </div>
  );
}
