import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  onRenderOrigin,
  refreshRenderOrigin,
  renderTargetOrigin,
  setRenderOrigin,
} from "../render-origin.ts";
import * as toast from "../toast.ts";

/**
 * Frames load only from the render origin the daemon names. Not knowing it is
 * never a reason to load a render on the canvas's own origin; and since the
 * daemon moves to a new port on every start, asking again must move frames.
 */

const realFetch = globalThis.fetch;
const realSetTimeout = globalThis.setTimeout;
let answers: Array<Response | Error> = [];
let timers: { fn: () => void; ms: number }[] = [];
let sent: Array<HeadersInit | undefined> = [];
const toasts = spyOn(toast, "pushToast").mockImplementation(() => "");
const dismissed = spyOn(toast, "dismissToast").mockImplementation(() => {});

beforeEach(() => {
  setRenderOrigin(null);
  answers = [];
  timers = [];
  sent = [];
  toasts.mockClear();
  dismissed.mockClear();
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    sent.push(init?.headers);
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

test("the ask carries the canvas's own header, which every browser sends", async () => {
  answers = [Response.json({ origin: "http://127.0.0.1:51000" })];
  await refreshRenderOrigin();
  expect(sent[0]).toEqual({ "x-velloo-canvas": "1" });
});

test("a daemon that keeps refusing is said so, not left as frames that never load", async () => {
  answers = [403, 403, 403].map((status) => new Response("", { status }));
  await refreshRenderOrigin();
  for (let i = 0; i < 2; i++) {
    timers.shift()?.fn();
    await Bun.sleep(0);
  }
  expect(toasts).toHaveBeenCalledTimes(1);
  expect(toasts.mock.calls[0]?.[0]).toMatchObject({ kind: "error", title: "Frames can't load" });

  // …and once it answers, the message goes.
  answers = [Response.json({ origin: "http://127.0.0.1:51000" })];
  timers.shift()?.fn();
  await Bun.sleep(0);
  expect(dismissed).toHaveBeenCalledWith("render-origin");
});

test("a daemon that is down isn't reported here: the canvas shows itself disconnected", async () => {
  answers = [
    new Error("refused"),
    new Error("refused"),
    new Error("refused"),
    new Error("refused"),
  ];
  await refreshRenderOrigin();
  for (let i = 0; i < 3; i++) {
    timers.shift()?.fn();
    await Bun.sleep(0);
  }
  expect(toasts).not.toHaveBeenCalled();
});
