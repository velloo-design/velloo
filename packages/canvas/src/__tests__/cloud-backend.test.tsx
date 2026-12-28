import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setApiConnected } from "../api/connection.ts";
import { fetchDesign } from "../api/discovery.ts";
import { postMutate } from "../api/http.ts";
import { apiUrl, backend, setCanvasBackend } from "../backend.ts";
import { frameRenderSrc } from "../frame-render-src.ts";
import { onRenderOrigin, renderTargetOrigin, setRenderOrigin } from "../render-origin.ts";
import { useCanvas } from "../store.ts";
import { connectWs } from "../ws-client.ts";
import { domSuite, mount, settle, TEST_RENDER_ORIGIN, text } from "./dom.ts";

// The canvas runs against the local daemon unless a host (Velloo cloud) says
// otherwise. Against a fake cloud backend: requests carry its base and
// headers, frames load from its frame URLs, live updates arrive over
// server-sent events, and local-only surfaces are gone.

const realFetch = globalThis.fetch;
const RealEventSource = globalThis.EventSource;
let requests: { url: string; method: string; headers: Headers }[];

beforeEach(() => {
  requests = [];
  setRenderOrigin(TEST_RENDER_ORIGIN);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    requests.push({ url, method: init?.method ?? "GET", headers: new Headers(init?.headers) });
    if (url.endsWith("/api/design")) {
      return Response.json({
        snapshotVersion: "v",
        theme: { name: "default" },
        defaultScreen: null,
        defaultBoard: null,
        viewportPresets: [],
        screens: [],
        boards: [],
        archivedBoards: [],
        snippets: [],
      });
    }
    return Response.json({ ok: true });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  globalThis.EventSource = RealEventSource;
  setCanvasBackend(undefined);
});

const cloud = () =>
  setCanvasBackend({
    apiBase: "/v1/cloud-designs/d1/canvas",
    requestHeaders: () => ({ "x-velloo-base-version": "v41" }),
    frameUrl: (path) =>
      `https://share.example/s/_design/d1/v41/frame${path.replace("/api/render", "")}&ft=tok`,
    frameSandbox: "allow-scripts",
    events: { kind: "sse", url: "/v1/cloud-designs/d1/events" },
    capabilities: {
      publish: false,
      cloudSetup: false,
      accountSignIn: false,
      updates: false,
      export: false,
      feedback: false,
      sketchbook: false,
      images: false,
      localAgents: false,
    },
  });

describe("with no host configuration", () => {
  test("the canvas talks to the local daemon exactly as before", async () => {
    expect(apiUrl("/api/design")).toBe("/api/design");
    expect(onRenderOrigin("/api/render/home?w=1")).toBe(
      `${TEST_RENDER_ORIGIN}/api/render/home?w=1`,
    );
    expect(renderTargetOrigin()).toBe(TEST_RENDER_ORIGIN);
    expect(backend.frameSandbox).toBeUndefined();
    expect(Object.values(backend.capabilities).every(Boolean)).toBe(true);
    await fetchDesign();
    expect(requests[0]?.url).toBe("/api/design");
    expect(
      frameRenderSrc({
        frame: { screen: "home", w: 400, h: 300 },
        canvasDefault: "light",
        screenRevision: 1,
        themeVersion: 2,
      }),
    ).toStartWith(`${TEST_RENDER_ORIGIN}/api/render/home?w=400&h=300`);
  });
});

describe("against a cloud backend", () => {
  test("reads and edits go to the cloud's API with its headers", async () => {
    cloud();
    setApiConnected(true);
    await fetchDesign();
    await postMutate("update_props", { screenId: "home", patches: [] });
    expect(requests.map((r) => [r.method, r.url])).toEqual([
      ["GET", "/v1/cloud-designs/d1/canvas/api/design"],
      ["POST", "/v1/cloud-designs/d1/canvas/api/mutate/update_props"],
    ]);
    for (const r of requests) expect(r.headers.get("x-velloo-base-version")).toBe("v41");
    // The body's own content type survives the backend's headers.
    expect(requests[1]?.headers.get("content-type")).toBe("application/json");
  });

  test("frames load from the cloud's frame URLs", () => {
    cloud();
    expect(
      frameRenderSrc({
        frame: { screen: "home", w: 400, h: 300 },
        canvasDefault: "light",
        screenRevision: 1,
        themeVersion: 2,
      }),
    ).toBe(
      "https://share.example/s/_design/d1/v41/frame/home?w=400&h=300&mode=light&canvas=1&v=1.2&ft=tok",
    );
  });

  test("frames never wait on, or load from, the daemon's render origin", () => {
    cloud();
    setRenderOrigin(null);
    expect(onRenderOrigin("/api/render/home?w=1")).toStartWith("https://share.example/s/_design/");
    // A sandboxed frame's origin is opaque: it can't be named, only addressed as anyone.
    expect(renderTargetOrigin()).toBe("*");
  });

  test("live updates arrive over server-sent events", async () => {
    cloud();
    const opened: string[] = [];
    let source: { onopen?: () => void; onmessage?: (ev: { data: string }) => void } = {};
    globalThis.EventSource = class {
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(url: string) {
        opened.push(url);
        source = this as never;
      }
      close() {}
    } as unknown as typeof EventSource;
    const stop = connectWs();
    try {
      expect(opened).toEqual(["/v1/cloud-designs/d1/events"]);
      source.onopen?.();
      await settle();
      expect(useCanvas.getState().wsConnected).toBe(true);
      source.onmessage?.({ data: JSON.stringify({ type: "config-changed" }) });
      await settle();
      // A change event makes the canvas re-read the design, through the cloud.
      expect(requests.some((r) => r.url === "/v1/cloud-designs/d1/canvas/api/design")).toBe(true);
    } finally {
      stop();
    }
  });
});

domSuite("local-only surfaces", () => {
  test("a cloud build shows no Publish button; the daemon's canvas does", async () => {
    const { TopBar } = await import("../components/TopBar.tsx");
    const local = await mount(<TopBar />);
    try {
      expect(text(local.host)).toContain("Publish");
    } finally {
      await local.unmount();
    }
    cloud();
    const remote = await mount(<TopBar />);
    try {
      expect(text(remote.host)).not.toContain("Publish");
    } finally {
      await remote.unmount();
    }
  });

  test("a cloud build offers no image tools on an image; the daemon's canvas does", async () => {
    const { Inspector } = await import("../components/Inspector.tsx");
    const tree = { $ref: "Image", props: { src: "https://example.test/a.png" } };
    useCanvas.setState({
      screens: { home: { id: "home", name: "Home", tree } },
      selection: { screenId: "home", path: "" },
    } as never);
    const shown = async () => {
      const view = await mount(<Inspector />);
      const out = text(view.host);
      await view.unmount();
      return out;
    };
    expect(await shown()).toContain("assets/ store");
    cloud();
    expect(await shown()).not.toContain("assets/ store");
    useCanvas.setState({ selection: null } as never);
  });
});
