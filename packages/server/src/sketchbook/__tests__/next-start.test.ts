import { describe, expect, test } from "bun:test";
import { type SketchbookFile, SketchbookFileSchema } from "@velloo/schema";
import { briefStep, nextStep } from "../next.ts";

const book = (more: Partial<SketchbookFile> = {}): SketchbookFile =>
  SketchbookFileSchema.parse({ version: 1, origin: "existing", ...more });

/** The start init and the canvas pick (how many directions, what may change) reach the agent. */
describe("a sketchbook's start settings in the agent's next step", () => {
  test("three directions unless the person asked for another number", () => {
    expect(briefStep(book())).toContain("propose three directions that differ from each other");
    expect(briefStep(book({ directionCount: 5 }))).toContain("propose five directions");
    expect(briefStep(book({ directionCount: 1 }))).toContain("propose one direction,");
  });

  test("the directions step after the brief asks for the same number", () => {
    const sketchbook = book({
      directionCount: 4,
      brief: { origin: "existing", product: "A CRM", page: "/pricing", content: "", notes: "" },
    });
    expect(nextStep({ id: "sb1", sketchbook } as Parameters<typeof nextStep>[0])).toStartWith(
      "Propose four directions",
    );
  });

  test("a layout-only redesign keeps the app's palette and type in every proposal", () => {
    const step = briefStep(book({ scope: "layout", page: { label: "/pricing" } }));
    expect(step).toContain("differ from each other in layout");
    expect(step).toContain("keep the app's palette and type");
    expect(briefStep(book())).not.toContain("keep the app's palette");
  });

  test("a new page is designed to fit the app rather than read from it", () => {
    const step = briefStep(book({ page: { label: "Changelog", new: true } }));
    expect(step).toContain("a new page for the app, which it doesn't have yet: Changelog");
    expect(step).not.toContain("Read it from the codebase");
  });
});
