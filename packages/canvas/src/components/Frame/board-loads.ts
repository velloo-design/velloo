import { useCanvas } from "../../store.ts";
import { createBoardLoads, OVERVIEW_ZOOM } from "./load-queue.ts";

/** The canvas board's loads: at an overview, the daemon's pictures stand in for pages. */
export const boardLoads = createBoardLoads(() => useCanvas.getState().canvasZoom < OVERVIEW_ZOOM);
