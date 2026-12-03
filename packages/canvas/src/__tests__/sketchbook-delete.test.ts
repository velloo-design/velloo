import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { SketchbookFileSchema } from "@velloo/schema";

/**
 * Deleting the open sketchbook here: the daemon's change event can arrive
 * before its answer, and the refresh it starts finds the sketchbook gone.
 * That is this canvas's own delete, not news to announce.
 */

const toasts: string[] = [];
mock.module("../toast.ts", () => ({
  pushToast: (t: { message: string }) => {
    toasts.push(t.message);
    return "toast";
  },
  toastError: () => "toast",
  dismissToast: () => {},
}));

const { useCanvas } = await import("../store.ts");
const { setApiConnected } = await import("../api/connection.ts");

const realFetch = globalThis.fetch;
const sketchbook = SketchbookFileSchema.parse({ version: 1, stage: "brief" });
let gone = false;

beforeEach(() => {
  toasts.length = 0;
  gone = false;
  setApiConnected(true);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/sketchbook/state")) {
      if (gone) return new Response("{}", { status: 404 });
      return Response.json({ id: "sb1", sketchbook, pending: [], failures: [], promptChars: {} });
    }
    if (url.includes("/api/sketchbook/delete")) {
      gone = true;
      // The change event lands before the answer does.
      await useCanvas.getState().sketchbookChanged("sb1");
      return Response.json({ deleted: true });
    }
    if (url.includes("/api/sketchbook/models")) return Response.json({ models: null, kinds: [] });
    if (url.endsWith("/api/sketchbook")) return Response.json({ sketchbooks: [] });
    return Response.json({});
  }) as typeof fetch;
  useCanvas.setState({ view: "sketchbook", sketchbookId: "sb1", sketchbooks: null });
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("deleting the open sketchbook here goes home without saying it was deleted elsewhere", async () => {
  await useCanvas.getState().deleteSketchbook();
  expect(useCanvas.getState().sketchbookId).toBeNull();
  expect(toasts).toEqual([]);
});

test("one deleted by someone else still says so", async () => {
  gone = true;
  await useCanvas.getState().refreshSketchbook();
  expect(toasts).toEqual(["That sketchbook isn't there any more: it was deleted."]);
});
