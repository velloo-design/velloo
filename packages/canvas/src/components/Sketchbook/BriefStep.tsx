import { keepsLook, type SketchbookBrief } from "@velloo/schema";
import { Sparkles } from "lucide-react";
import { useState } from "react";
import { useCanvas } from "../../store.ts";
import { toastError } from "../../toast.ts";
import { EmptyState } from "../EmptyState.tsx";
import { Button } from "../ui/button.tsx";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group.tsx";
import { DecideForMe } from "./AgentDecides.tsx";
import { BriefView } from "./BriefView.tsx";
import { proposeDirections } from "./prompts.ts";
import { SketchbookMark } from "./SketchbookMark.tsx";
import { StepFrame } from "./stage-parts.tsx";

/** How many directions a person can ask for at once; more come later with "Propose more". */
const DIRECTION_COUNTS = [1, 2, 3, 4, 5];

/**
 * The brief, the sketchbook's first step: the agent writes it and stops, the
 * person corrects it in place, then picks how many directions to see and
 * asks for them. Every image is drawn from these words, so this is the
 * cheapest place to get them right.
 */
export function BriefStep() {
  const sketchbook = useCanvas((s) => s.sketchbook?.sketchbook);
  const update = useCanvas((s) => s.updateSketchbook);
  const ask = useCanvas((s) => s.askSketchbookAgent);
  const setStep = useCanvas((s) => s.setSketchbookStep);
  const [count, setCount] = useState<number | null>(null);
  const [asking, setAsking] = useState(false);
  const brief = sketchbook?.brief;
  if (!sketchbook || !brief) {
    return (
      <div className="flex flex-1 min-h-0 flex-col overflow-y-auto">
        <EmptyState
          title="Your agent is writing the brief"
          hint={
            sketchbook?.subject === "look"
              ? "It reads what the product is, and asks you the mood you're after: answer it in the Agent tab. The brief shows here as soon as it's written, for you to correct."
              : "It reads the page from the code, or asks you what you're building: answer it in the Agent tab. The brief shows here as soon as it's written, for you to correct."
          }
          media={<SketchbookMark animated className="size-20" />}
        />
      </div>
    );
  }
  const n = count ?? sketchbook.directionCount;
  const proposed = sketchbook.directions.length > 0;
  const save = (field: keyof SketchbookBrief, value: string) =>
    update({ brief: { ...brief, [field]: value } });
  const propose = async () => {
    setAsking(true);
    const id = useCanvas.getState().sketchbookId ?? undefined;
    // Reaching the chat takes a moment, and they may open another sketchbook meanwhile.
    const goTo = (step: "brief" | "directions") => {
      if (useCanvas.getState().sketchbookId === id) setStep(step);
    };
    let undone = false;
    // The stage moves first, so the agent's next read says to propose rather than wait.
    let moved = false;
    try {
      await update({ directionCount: n, stage: "directions", agentDecides: null });
      moved = true;
      // Dismissed before any agent has it, nobody is proposing: back to the brief.
      await ask(proposeDirections(n), null, async () => {
        undone = true;
        goTo("brief");
        await update({ stage: "brief" }, id);
      });
      if (!undone) goTo("directions");
    } catch (err) {
      if (moved) await update({ stage: "brief" }, id).catch(() => undefined);
      toastError(err, "Could not ask for directions");
    } finally {
      setAsking(false);
    }
  };
  const keeps = keepsLook(sketchbook);
  return (
    <StepFrame
      title="The brief"
      ask={
        keeps
          ? "The words every layout is sketched from. Fix anything that's off, then ask for layouts."
          : "The words every image is drawn from. Fix anything that's off, then ask for directions."
      }
      footer={
        proposed ? (
          <>
            <div className="flex-1" />
            <Button size="sm" onClick={() => setStep("directions")}>
              Continue to the {keeps ? "layouts" : "directions"}
            </Button>
          </>
        ) : (
          <>
            <span id="sb-direction-count" className="text-xs text-muted-foreground">
              {keeps ? "Layouts" : "Directions"}
            </span>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={String(n)}
              onValueChange={(next) => (next ? setCount(Number(next)) : null)}
              aria-labelledby="sb-direction-count"
            >
              {DIRECTION_COUNTS.map((c) => (
                <ToggleGroupItem key={c} value={String(c)} className="min-w-8 tabular-nums">
                  {c}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <div className="flex-1" />
            {sketchbook.agentDecides ? null : <DecideForMe disabled={asking} />}
            <Button size="sm" onClick={() => void propose()} disabled={asking}>
              <Sparkles />
              Propose{" "}
              {keeps
                ? n === 1
                  ? "a layout"
                  : `${n} layouts`
                : n === 1
                  ? "a direction"
                  : `${n} directions`}
            </Button>
          </>
        )
      }
    >
      <BriefView brief={brief} look={sketchbook.subject === "look"} save={save} />
    </StepFrame>
  );
}
