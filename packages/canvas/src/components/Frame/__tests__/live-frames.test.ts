import { expect, test } from "bun:test";
import { createLiveFrames } from "../live-frames.ts";

/**
 * A board of hundreds of frames once kept every document it had ever shown:
 * the load-ahead only ever turned on. Which ones stay is now a budget, and the
 * cases that matter are the ones a person feels — the frame on screen is never
 * evicted, and the one just panned past is the last to go.
 */

test("a frame never near holds no document", () => {
  const live = createLiveFrames(2);
  live.set("a", false);
  expect(live.isLive("a")).toBe(false);
});

test("frames that left stay live until the budget is spent, oldest out first", () => {
  const live = createLiveFrames(2);
  for (const id of ["a", "b", "c"]) {
    live.set(id, true);
    live.set(id, false);
  }
  expect(["a", "b", "c"].filter(live.isLive)).toEqual(["b", "c"]);
});

test("every near frame is live, whatever the budget", () => {
  const live = createLiveFrames(1);
  live.set("a", true);
  live.set("b", true);
  live.set("c", true);
  expect(["a", "b", "c"].every(live.isLive)).toBe(true);
  live.set("b", false);
  expect(live.isLive("b")).toBe(false);
});

test("a frame that comes back near is kept over one that left before it", () => {
  const live = createLiveFrames(1);
  live.set("a", true);
  live.set("b", true);
  live.set("a", false);
  live.set("b", false);
  expect(live.isLive("b")).toBe(true);
  live.set("a", true);
  live.set("a", false);
  expect(live.isLive("a")).toBe(true);
  expect(live.isLive("b")).toBe(false);
});

test("listeners hear only a change in who is live, and a removed frame frees its place", () => {
  const live = createLiveFrames(1);
  let calls = 0;
  live.subscribe(() => calls++);
  live.set("a", true);
  live.set("a", false);
  expect(calls).toBe(1);
  live.set("b", true);
  live.set("b", false);
  expect(live.isLive("a")).toBe(false);
  expect(calls).toBe(2);
  live.remove("b");
  expect(live.isLive("b")).toBe(false);
  expect(live.isLive("a")).toBe(true);
  expect(calls).toBe(3);
});
