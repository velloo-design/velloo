import { describe, expect, test } from "bun:test";
import { type SketchbookBrief, type SketchbookFile, SketchbookFileSchema } from "@velloo/schema";
import { briefStep, nextStep } from "../next.ts";

const book = (more: Partial<SketchbookFile> = {}): SketchbookFile =>
  SketchbookFileSchema.parse({ version: 1, origin: "existing", ...more });

const BRIEF: SketchbookBrief = {
  origin: "existing",
  product: "A CRM",
  page: "/pricing",
  content: "",
  notes: "",
};

const next = (sketchbook: SketchbookFile) =>
  nextStep({ id: "sb1", sketchbook } as Parameters<typeof nextStep>[0]);

/** The brief comes first and the person reads it; then they pick how many directions. */
describe("a sketchbook's start in the agent's next step", () => {
  test("writing the brief ends in a stop, with no directions proposed", () => {
    const step = briefStep(book({ page: { label: "/pricing" } }));
    expect(step).toContain("then write the brief");
    expect(step).toContain("Don't propose directions until they ask");
    expect(step).not.toMatch(/propose (two|three)/i);
  });

  test("a written brief waits for the person while the sketchbook is still at the brief", () => {
    expect(next(book({ brief: BRIEF }))).toContain("pick how many directions to see, and wait");
  });

  test("once they ask, as many directions as they picked: two by default", () => {
    expect(next(book({ brief: BRIEF, stage: "directions" }))).toStartWith("Propose two directions");
    expect(next(book({ brief: BRIEF, stage: "directions", directionCount: 4 }))).toStartWith(
      "Propose four directions",
    );
    expect(next(book({ brief: BRIEF, stage: "directions", directionCount: 1 }))).toStartWith(
      "Propose one direction (",
    );
  });

  test("layout only keeps the board's Look: directions are layouts, each sketched as a screen", () => {
    const sketchbook = book({
      scope: "layout",
      look: "night",
      sketchBoard: "b-layouts",
      page: { label: "/pricing", screenId: "pricing" },
    });
    expect(briefStep(sketchbook)).toContain('Start `notes` with "Look stays: night."');
    const step = next({ ...sketchbook, brief: BRIEF, stage: "directions" });
    expect(step).toContain("differ from each other in structure");
    expect(step).toContain('Every direction keeps the Look "night" (get_theme { theme: "night" })');
    expect(step).toContain("give no direction a proposal");
    expect(step).toContain('boardId: "b-layouts"');
    expect(step).toContain("screen pricing");
    expect(step).not.toContain("A proposal is the direction's look as tokens");
  });

  test("a layout direction waits for its sketch, not for tokens", () => {
    const direction = { id: "split", title: "Split", description: "Plans lead" };
    const base = book({ scope: "layout", brief: BRIEF, stage: "directions" });
    const unsketched = next(
      SketchbookFileSchema.parse({ ...base, directions: [direction] }) as SketchbookFile,
    );
    expect(unsketched).toStartWith("Sketch split.");
    expect(unsketched).not.toContain("Propose tokens");
    const sketched = next(
      SketchbookFileSchema.parse({
        ...base,
        directions: [{ ...direction, sketch: "sketch-split" }],
      }) as SketchbookFile,
    );
    expect(sketched).toStartWith("Every direction has its layout sketch");
  });

  test("something specific to change is said in the brief and the directions", () => {
    const sketchbook = book({ scope: "custom", changes: "a bolder hero", page: { label: "/" } });
    expect(briefStep(sketchbook)).toContain('"a bolder hero"');
    expect(
      next({
        ...sketchbook,
        brief: BRIEF,
        stage: "directions",
      }),
    ).toContain('The person said what to change: "a bolder hero"');
  });

  test("a page still to capture is captured before the brief, and once captured is read from it", () => {
    const pending = book({
      page: { label: "http://localhost:3000/", captureUrl: "http://localhost:3000/" },
    });
    expect(briefStep(pending)).toContain(
      "the page at http://localhost:3000/, not captured yet: capture it first",
    );
    const captured = book({ page: { label: "Home", captureId: "cap1" } });
    expect(briefStep(captured)).toContain("captured as cap1 (get_capture)");
    expect(briefStep(captured)).toContain("from the capture");
  });

  test("a new page, something new and a component each start their own way", () => {
    expect(briefStep(book({ page: { label: "Changelog", new: true } }))).toContain(
      "a new page for the app, which it doesn't have yet: Changelog",
    );
    expect(briefStep(book({ request: "A referral page" }))).toContain(
      'something new for the app: "A referral page"',
    );
    const part = book({ component: "the sidebar", page: { label: "/" } });
    expect(briefStep(part)).toContain("one part of a page: the sidebar");
    expect(next({ ...part, brief: BRIEF, stage: "directions" })).toContain(
      "Each redesigns only the part of the page the brief names",
    );
  });
});
