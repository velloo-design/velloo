import {
  activeDirections,
  designDirections,
  keepsLook,
  PAGE_IMAGE_KINDS,
  SKETCHBOOK_STAGES,
  type SketchbookDirection,
  type SketchbookStage,
  sketchbookName,
} from "@velloo/schema";
import {
  ChevronLeft,
  Compass,
  FileText,
  Frame,
  LayoutTemplate,
  type LucideIcon,
  Palette,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { sketchbookStepLabel, sketchbookSteps } from "../../sketchbook-steps.ts";
import { openBusy } from "../../store/sketchbook.ts";
import { useCanvas } from "../../store.ts";
import { toastError } from "../../toast.ts";
import { ConfirmDialog } from "../ConfirmDialog.tsx";
import { Button } from "../ui/button.tsx";
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "../ui/item.tsx";
import { Spinner } from "../ui/spinner.tsx";
import { AgentDeciding } from "./AgentDecides.tsx";
import { SketchbookMark } from "./SketchbookMark.tsx";

const ICONS: Record<SketchbookStage, LucideIcon> = {
  brief: FileText,
  directions: Compass,
  inspiration: Palette,
  mocks: LayoutTemplate,
  screens: Frame,
};

/**
 * The step the person is on: the one they picked, else the sketchbook's own
 * stage. One that keeps the look has no inspiration step: its layouts stand in.
 */
export function useSketchbookStep(): SketchbookStage {
  const picked = useCanvas((s) => s.sketchbookStep);
  const stage = useCanvas((s) => s.sketchbook?.sketchbook.stage);
  const keeps = useCanvas((s) => (s.sketchbook ? keepsLook(s.sketchbook.sketchbook) : false));
  const step = picked ?? stage ?? "brief";
  return keeps && step === "inspiration" ? "directions" : step;
}

/** The sketchbook's steps down the left, each with where it stands. */
export function SketchbookRail() {
  const state = useCanvas((s) => s.sketchbook);
  const setStep = useCanvas((s) => s.setSketchbookStep);
  const close = useCanvas((s) => s.closeSketchbook);
  const remove = useCanvas((s) => s.deleteSketchbook);
  const open = useCanvas((s) => s.openSketchbook);
  const id = useCanvas((s) => s.sketchbookId);
  const others = useCanvas((s) => s.sketchbooks?.length ?? 0);
  const [confirming, setConfirming] = useState(false);
  const wsConnected = useCanvas((s) => s.wsConnected);
  const step = useSketchbookStep();
  const sketchbook = state?.sketchbook;
  const keeps = sketchbook ? keepsLook(sketchbook) : false;
  const stages = sketchbookSteps(keeps);
  const reached = sketchbook ? Math.max(0, SKETCHBOOK_STAGES.indexOf(sketchbook.stage)) : 0;
  const active = sketchbook ? activeDirections(sketchbook) : [];
  const picked = active.filter((d) => d.picked);
  const passed = (stage: SketchbookStage) => reached > SKETCHBOOK_STAGES.indexOf(stage);
  const drawn = (of: SketchbookDirection[], keep: (kind: string) => boolean) =>
    of.reduce((n, d) => n + d.images.filter((i) => keep(i.kind)).length, 0);
  const inspiration = drawn(picked, (k) => !PAGE_IMAGE_KINDS.includes(k));
  const mocks = drawn(
    picked.filter((d) => d.toMocks),
    (k) => PAGE_IMAGE_KINDS.includes(k),
  );
  const pending = state?.pending ?? [];
  const local = useCanvas(openBusy);
  // Use the canvas's count until the server reports that direction's draw.
  const drawingFor = (pages: boolean) => {
    const ofStep = (kind: string) => PAGE_IMAGE_KINDS.includes(kind) === pages;
    const reported = pending.filter((p) => ofStep(p.kind));
    const waiting = local.filter(
      (b) =>
        ofStep(b.split(":")[0] as string) && !pending.some((p) => `${p.kind}:${p.direction}` === b),
    );
    return reported.reduce((n, p) => n + p.count, 0) + waiting.length;
  };
  const drawing: Partial<Record<SketchbookStage, number>> = {
    inspiration: drawingFor(false),
    mocks: drawingFor(true),
  };
  const proposed = active.filter((d) => d.proposal).length;
  const sketched = active.filter((d) => d.sketch).length;
  const boards = sketchbook ? Object.keys(sketchbook.buildBoards).length : 0;
  const built = sketchbook?.outputs.length ?? 0;
  const kept = sketchbook ? designDirections(sketchbook).length : 0;
  const summaries: Record<SketchbookStage, string> = {
    brief: sketchbook?.brief ? sketchbook.brief.page || "Written" : "Not written yet",
    directions:
      sketchbook && sketchbook.directions.length > 0
        ? keeps
          ? `${picked.length} kept, sketched ${sketched}/${active.length}`
          : `${picked.length} picked, tokens ${proposed}/${active.length}`
        : "None yet",
    inspiration:
      inspiration > 0 ? `${inspiration} drawn` : passed("inspiration") ? "Skipped" : "0 drawn",
    mocks: mocks > 0 ? `${mocks} drawn` : passed("mocks") ? "Skipped" : "0 drawn",
    screens:
      boards > 0
        ? `${built} ${built === 1 ? "screen" : "screens"} on ${boards} ${boards === 1 ? "board" : "boards"}`
        : kept > 0
          ? `${kept * (sketchbook?.screenCount ?? 1)} to design from ${kept} ${kept === 1 ? "direction" : "directions"}`
          : "No direction kept",
  };

  return (
    <aside
      data-sketchbook-rail
      className="w-[280px] shrink-0 border-r bg-card flex flex-col min-h-0"
      inert={!wsConnected}
    >
      <header className="flex items-start gap-2.5 border-b p-3">
        <SketchbookMark className="size-8 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">Sketchbook</div>
          <p
            className="truncate text-xs text-muted-foreground"
            title={sketchbook ? sketchbookName(sketchbook) : undefined}
          >
            {sketchbook && id
              ? sketchbookName(sketchbook)
              : "Directions in pictures, narrowed to what you build."}
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={close}>
          Close
        </Button>
      </header>
      {id && others > 0 ? (
        <div className="border-b p-2">
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start text-muted-foreground"
            onClick={() =>
              void open(null).catch((err) => toastError(err, "Could not open the sketchbooks"))
            }
          >
            <ChevronLeft />
            All sketchbooks
          </Button>
        </div>
      ) : null}
      <AgentDeciding />
      {id && !state?.problem ? (
        <nav aria-label="Sketchbook" className="flex flex-col gap-0.5 p-2">
          {stages.map((id) => {
            const label = sketchbookStepLabel(id, keeps);
            const Icon = ICONS[id];
            const busy = drawing[id] ?? 0;
            // A step drawing its images is open even before the first one lands.
            const locked = SKETCHBOOK_STAGES.indexOf(id) > reached && busy === 0;
            return (
              <Item
                key={id}
                asChild
                size="xs"
                variant={step === id ? "muted" : "default"}
                className="cursor-pointer text-left hover:bg-muted/50 disabled:cursor-default disabled:opacity-50"
              >
                <button
                  type="button"
                  disabled={locked}
                  aria-current={step === id ? "step" : undefined}
                  onClick={() => setStep(id)}
                >
                  <ItemMedia>
                    {busy > 0 ? (
                      <Spinner className="size-4 text-primary" />
                    ) : (
                      <Icon
                        className={
                          step === id ? "size-4 text-primary" : "size-4 text-muted-foreground"
                        }
                      />
                    )}
                  </ItemMedia>
                  <ItemContent className="gap-0">
                    <ItemTitle className="text-[13px]">{label}</ItemTitle>
                    <ItemDescription className="text-[11px]" data-drawing={busy || undefined}>
                      {busy > 0 ? `Drawing ${busy}…` : summaries[id]}
                    </ItemDescription>
                  </ItemContent>
                </button>
              </Item>
            );
          })}
        </nav>
      ) : null}
      <div className="flex-1" />
      {id && state ? (
        <footer className="border-t p-2">
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            onClick={() => setConfirming(true)}
          >
            <Trash2 />
            Delete this sketchbook
          </Button>
        </footer>
      ) : null}
      <ConfirmDialog
        open={confirming}
        title="Delete this sketchbook?"
        description="Its brief, its directions and every image drawn for them are deleted from the design folder. Your other sketchbooks, and the screens your agent designed, stay."
        confirmLabel="Delete"
        onConfirm={() => {
          setConfirming(false);
          void remove().catch((err) => toastError(err, "Could not delete the sketchbook"));
        }}
        onCancel={() => setConfirming(false)}
      />
    </aside>
  );
}
