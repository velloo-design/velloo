import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  onRenderOrigin,
  refreshRenderOrigin,
  renderTargetOrigin,
  setRenderOrigin,
} from "../render-origin.ts";

/**
 * Frames load only from the render origin the daemon names. Not knowing it is
 * never a reason to load a render on the canvas's own origin; and since the
 * daemon moves to a new port on every start, asking again must move frames.
 */

const realFetch = globalThis.fetch;
const realSetTimeout = globalThis.setTimeout;
let answers: Array<Response | Error> = [];
let timers: { fn: () => void; ms: number }[] = [];

beforeEach(() => {
  setRenderOrigin(null);
  answers = [];
  timers = [];
  globalThis.fetch = (async () => {
    const next = answers.shift();
    if (!next || next instanceof Error) throw next ?? new Error("down");
    return next;
  }) as unknown as typeof fetch;
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    timers.push({ fn, ms: ms ?? 0 });
    return 0;
  }) as unknown as typeof setTimeout;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  globalThis.setTimeout = realSetTimeout;
});

test("while unknown, a render URL loads nothing and the channel goes nowhere", () => {
  expect(onRenderOrigin("/api/render/home")).toBe("about:blank");
  expect(renderTargetOrigin()).toBeNull();
});

test("a daemon that doesn't answer is asked again, backing off, until it does", async () => {
  answers = [new Error("refused"), new Response("nope", { status: 502 })];
  expect(await refreshRenderOrigin()).toBe(false);
  expect(timers.map((t) => t.ms)).toEqual([250]);
  timers.shift()?.fn();
  await Bun.sleep(0);
  expect(timers.map((t) => t.ms)).toEqual([500]);
  expect(onRenderOrigin("/x")).toBe("about:blank");

  answers = [Response.json({ origin: "http://127.0.0.1:51000" })];
  timers.shift()?.fn();
  await Bun.sleep(0);
  expect(onRenderOrigin("/api/render/home")).toBe("http://127.0.0.1:51000/api/render/home");
  expect(timers).toEqual([]);
});

test("a restarted daemon's new port replaces the old one", async () => {
  answers = [Response.json({ origin: "http://127.0.0.1:51000" })];
  await refreshRenderOrigin();
  answers = [Response.json({ origin: "http://127.0.0.1:52000" })];
  await refreshRenderOrigin();
  expect(renderTargetOrigin()).toBe("http://127.0.0.1:52000");
});

test("an answer that isn't an http origin is not taken", async () => {
  answers = [Response.json({ origin: "javascript:alert(1)" })];
  expect(await refreshRenderOrigin()).toBe(false);
  expect(renderTargetOrigin()).toBeNull();
});
