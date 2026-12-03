import type { SketchbookStage } from "@velloo/schema";
import { useCanvas } from "../../store.ts";

/**
 * Open a sketchbook on one direction's card, on the step that shows the image
 * a screen or Look came from: the inspiration unless it was a mock.
 */
export async function openSketchbookAt(
  id: string,
  direction: string | undefined,
  step: SketchbookStage = "inspiration",
): Promise<void> {
  const { openSketchbook, setSketchbookStep } = useCanvas.getState();
  await openSketchbook(id);
  // Another open won while this one loaded, or the sketchbook is gone.
  if (!direction || useCanvas.getState().sketchbookId !== id) return;
  setSketchbookStep(step);
  // The step renders after the sketchbook arrives; wait for the direction's card.
  for (let i = 0; i < 20; i++) {
    const card = document.querySelector(`[data-direction="${CSS.escape(direction)}"]`);
    if (card) {
      const moving = window.matchMedia("(prefers-reduced-motion: no-preference)").matches;
      card.scrollIntoView({ block: "center", behavior: moving ? "smooth" : "instant" });
      return;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}
