import { ChevronDown } from "lucide-react";
import { useCanvas } from "../../store.ts";
import { toastError } from "../../toast.ts";
import { type StartKind, startKindsFor } from "../start-kinds.ts";
import { Button } from "../ui/button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx";
import { useHasApp } from "./PagePicker.tsx";
import { SketchbookMark } from "./SketchbookMark.tsx";

/**
 * A sketchbook from wherever a design's look is edited or its screens begin
 * (the design language, the Looks rail, an empty board): the starts in
 * init's order, each opening its start page.
 */
export function SketchbookStartMenu({
  className,
  size = "xs",
  label = "Redesign in a sketchbook",
}: {
  className?: string;
  size?: "xs" | "sm" | "default";
  label?: string;
}) {
  const start = useCanvas((s) => s.startSketchbook);
  const hasApp = useHasApp();
  const pick = (kind: StartKind) =>
    void start(kind).catch((err) => toastError(err, "Could not start a sketchbook"));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size={size} className={className} data-sketchbook-start-menu>
          <SketchbookMark />
          {label}
          <ChevronDown className="opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {startKindsFor(hasApp).map((s) => (
          <DropdownMenuItem
            key={s.kind}
            onSelect={() => pick(s.kind)}
            data-sketchbook-flow={s.kind}
          >
            <s.Icon />
            {s.title}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
