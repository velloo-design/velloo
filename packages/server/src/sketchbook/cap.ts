import { MICROS_PER_CREDIT } from "@velloo/protocol";
import type { SketchbookFile } from "@velloo/schema";

/** What is left of the cap the person set on an agent that decides, in micros; never below zero. */
export const capLeft = (decides: NonNullable<SketchbookFile["agentDecides"]>): number =>
  Math.max(0, decides.maxCredits * MICROS_PER_CREDIT - decides.spentMicros);
