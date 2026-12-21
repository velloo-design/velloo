import { expect, test } from "bun:test";
import { createBoardLoads, createLoadQueue, type LoadView } from "../load-queue.ts";

/**
 * Zooming into a board puts a screenful of frames near the view at once. They
 * load a few at a time, nearest the pointer first, so the frame a person zoomed
 * into is the first to draw; at an overview only the nearest few load at all.
 */

const settle = () => new Promise<void>((resolve) => queueMicrotask(resolve));

function board(view: LoadView, atOnce = 2, warm = 1) {
  const q = createLoadQueue(() => view, atOnce, warm);
  const at = (id: string, x: number, near = true) =>
    q.update(id, { x, y: 0, w: 100, h: 100 }, near);
  const allowed = (...ids: string[]) => ids.filter((id) => q.mayLoad(id));
  return { q, at, allowed };
}

test("a few load at once, nearest the pointer first", async () => {
  const { q, at, allowed } = board({ focus: { x: 950, y: 50 }, overview: false });
  for (const [id, x] of [
    ["a", 0],
    ["b", 300],
    ["c", 600],
    ["d", 900],
  ] as const)
    at(id, x);
  await settle();
  expect(allowed("a", "b", "c", "d")).toEqual(["c", "d"]);

  // One drawing frees its turn for the next nearest.
  q.setLoaded("d", true);
  await settle();
  expect(allowed("a", "b", "c", "d")).toEqual(["b", "c", "d"]);
});

test("a frame that leaves the view mid-load gives its turn back", async () => {
  const { at, allowed } = board({ focus: { x: 0, y: 0 }, overview: false }, 1);
  at("a", 0);
  at("b", 300);
  await settle();
  expect(allowed("a", "b")).toEqual(["a"]);
  at("a", 0, false);
  await settle();
  expect(allowed("a", "b")).toEqual(["b"]);
});

test("a page already loading finishes when the pointer moves on", async () => {
  const view: LoadView = { focus: { x: 0, y: 0 }, overview: false };
  const { q, at, allowed } = board(view, 1);
  at("a", 0);
  at("b", 900);
  await settle();
  view.focus = { x: 950, y: 0 };
  q.refocus();
  await settle();
  expect(allowed("a", "b")).toEqual(["a"]);
});

test("at an overview only the frames nearest the pointer may hold a page", async () => {
  const view: LoadView = { focus: { x: 950, y: 50 }, overview: true };
  const { q, at, allowed } = board(view, 4, 1);
  at("a", 0);
  at("d", 900);
  await settle();
  expect(allowed("a", "d")).toEqual(["d"]);
  q.setLoaded("d", true);

  // The pointer moving on warms the next; the one it left keeps its page as
  // recently seen, which is the live-frame budget's call, not this queue's.
  view.focus = { x: 0, y: 0 };
  q.refocus();
  await settle();
  expect(allowed("a", "d")).toEqual(["a"]);

  // Zooming back in lets every near frame hold its page again.
  view.overview = false;
  q.refocus();
  await settle();
  expect(allowed("a", "d")).toEqual(["a", "d"]);
});

test("a board loads nearest its pointer, else the middle of its view", async () => {
  const loads = createBoardLoads(() => false, 1);
  for (const [id, x] of [
    ["left", 0],
    ["middle", 500],
    ["right", 1000],
  ] as const)
    loads.queue.update(id, { x, y: 0, w: 100, h: 100 }, true);
  const allowed = () => ["left", "middle", "right"].filter((id) => loads.queue.mayLoad(id));

  loads.setCenter(() => ({ x: 550, y: 50 }));
  loads.refocus();
  await settle();
  expect(allowed()).toEqual(["middle"]);

  loads.queue.setLoaded("middle", true);
  loads.setPointer({ x: 1050, y: 50 });
  await settle();
  expect(allowed()).toEqual(["middle", "right"]);
});
