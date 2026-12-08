import { SKETCHBOOK_STAGES, type SketchbookStage } from "@velloo/schema";

/** Each sketchbook step as the rail and the Agent tab name it. */
export const SKETCHBOOK_STEP_LABELS: Record<SketchbookStage, string> = {
  brief: "Brief",
  directions: "Directions",
  inspiration: "Inspiration",
  mocks: "Mocks",
  screens: "Screens",
};

/**
 * The steps a sketchbook goes through. One that keeps the look has no
 * inspiration step: mood boards, palettes and type posters show a look, and
 * its look is settled. Its directions are layouts.
 */
export function sketchbookSteps(keeps: boolean): readonly SketchbookStage[] {
  return keeps ? SKETCHBOOK_STAGES.filter((s) => s !== "inspiration") : SKETCHBOOK_STAGES;
}

export function sketchbookStepLabel(stage: SketchbookStage, keeps: boolean): string {
  return keeps && stage === "directions" ? "Layouts" : SKETCHBOOK_STEP_LABELS[stage];
}
