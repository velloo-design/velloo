import { expect, test } from "bun:test";
import { overTarget, UpdateSketchbookBodySchema } from "../sketchbook.ts";

test("a brief's copy past its target is kept; only past the storage cap is it refused", () => {
  const brief = (n: number) => ({
    brief: {
      origin: "existing",
      product: "Trailhead",
      page: "the landing page",
      content: "x".repeat(n),
    },
  });
  expect(UpdateSketchbookBodySchema.safeParse(brief(2801)).success).toBe(true);
  expect(overTarget({ content: "x".repeat(2801) })).toEqual([
    { field: "content", length: 2801, limit: 1450 },
  ]);
  const r = UpdateSketchbookBodySchema.safeParse(brief(6000));
  expect(r.success).toBe(false);
  expect(r.error?.issues[0]?.message).toContain("aim for 1450");
  expect(r.error?.issues[0]?.message).toContain("keep every heading, button and label");
});

test("the brief's notes are a target too: a person's own change past it is kept", () => {
  const body = (n: number) => ({
    brief: {
      origin: "existing",
      product: "Trailhead",
      page: "landing",
      content: "x",
      notes: "n".repeat(n),
    },
  });
  expect(UpdateSketchbookBodySchema.safeParse(body(210)).success).toBe(true);
  expect(overTarget({ notes: "n".repeat(210) })).toEqual([
    { field: "notes", length: 210, limit: 150 },
  ]);
  expect(UpdateSketchbookBodySchema.safeParse(body(601)).success).toBe(false);
});
