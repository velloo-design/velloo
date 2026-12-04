import { expect, test } from "bun:test";
import { SketchbookFileSchema, sketchbookDrawPlan } from "../index.ts";

const image = (kind: string, path: string) => ({
  kind,
  path,
  model: "m",
  prompt: "p",
  createdAt: "2026-12-04T00:00:00.000Z",
});

const sketchbook = SketchbookFileSchema.parse({
  version: 1,
  stage: "mocks",
  mockCount: 3,
  brief: { origin: "new", product: "Trailhead", page: "the landing page" },
  directions: [
    {
      id: "a",
      title: "A",
      description: "a",
      picked: true,
      images: [image("moodboard", "assets/a/board-1.jpg"), image("mock", "assets/a/mock-1.jpg")],
    },
    { id: "b", title: "B", description: "b", picked: true, toMocks: false, images: [] },
    { id: "c", title: "C", description: "c", picked: false, images: [] },
    { id: "d", title: "D", description: "d", picked: true, dropped: true, images: [] },
  ],
});

const ids = (plan: { directions: { id: string }[] }) => plan.directions.map((d) => d.id);

test("a mock with no directions named covers the ones kept for mocks, mockCount each", () => {
  const plan = sketchbookDrawPlan(sketchbook, { kind: "mock" });
  expect(ids(plan)).toEqual(["a"]);
  expect(plan.count).toBe(3);
});

test("another kind with no directions named covers the picked ones still running, one each", () => {
  const plan = sketchbookDrawPlan(sketchbook, { kind: "moodboard" });
  expect(ids(plan)).toEqual(["a", "b"]);
  expect(plan.count).toBe(1);
});

test("named directions and an explicit count win", () => {
  const plan = sketchbookDrawPlan(sketchbook, { kind: "mock", directions: ["c"], count: 2 });
  expect(ids(plan)).toEqual(["c"]);
  expect(plan.count).toBe(2);
});

test("revising a page redraws it mockCount times in its own direction", () => {
  const plan = sketchbookDrawPlan(sketchbook, {
    kind: "mock",
    revise: { image: "assets/a/mock-1.jpg" },
  });
  expect(ids(plan)).toEqual(["a"]);
  expect(plan.count).toBe(3);
});

test("revising a mood board redraws it once", () => {
  const plan = sketchbookDrawPlan(sketchbook, {
    kind: "moodboard",
    revise: { image: "assets/a/board-1.jpg" },
  });
  expect(ids(plan)).toEqual(["a"]);
  expect(plan.count).toBe(1);
});

test("revising an image the sketchbook doesn't have covers no direction", () => {
  const plan = sketchbookDrawPlan(sketchbook, { kind: "mock", revise: { image: "assets/x.jpg" } });
  expect(ids(plan)).toEqual([]);
});
