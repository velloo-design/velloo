import { afterEach, beforeEach, expect, test } from "bun:test";
import type { IntentPrice } from "@velloo/protocol";
import { $, $$, domSuite, interact, mount, settle, text, typeInto, until } from "./dom.ts";

/**
 * Working from the image on the node: editing it with an instruction, the
 * one-click intents that take only a source image, and the references a run is
 * given — picked from the design or dropped from disk. Which actions exist,
 * what they're called and what they cost are all the cloud's.
 */

const { ImagePanel } = await import("../components/ImagePanel.tsx");
const { useCanvas } = await import("../store.ts");

const intent = (over: Partial<IntentPrice> & { intent: string }): IntentPrice => ({
  summary: "",
  priceMicros: 40_000,
  output: "image",
  aspects: ["1:1", "16:9"],
  defaultAspect: "1:1",
  reference: "optional",
  ...over,
});

const INTENTS: IntentPrice[] = [
  intent({ intent: "illustration", label: "Illustration", maxReferences: 2 }),
  intent({ intent: "icon", label: "Icon", reference: "forbidden" }),
  intent({
    intent: "edit",
    label: "Retouch",
    reference: "required",
    priceMicros: 42_000,
    maxReferences: 2,
  }),
  intent({
    intent: "cutout",
    label: "Lift out",
    summary: "Remove the background.",
    reference: "required",
    priceMicros: 15_000,
  }),
  intent({
    intent: "upscale",
    label: "Enlarge",
    reference: "required",
    priceMicros: 10_000,
    maxPromptChars: 5,
  }),
  intent({
    intent: "upscale-fine",
    label: "Enlarge · Fine",
    reference: "required",
    priceMicros: 88_000,
    tier: "pro",
    locked: true,
  }),
];

const realFetch = globalThis.fetch;
let calls: { url: string; body: unknown }[] = [];

const bodiesOf = (route: string) =>
  calls.filter((c) => c.url === route).map((c) => c.body as Record<string, unknown>);

domSuite("image pane: working from the image", () => {
  beforeEach(() => {
    calls = [];
    let uploads = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, body });
      if (url.startsWith("/api/assets/intents")) return Response.json({ intents: INTENTS });
      if (url === "/api/assets/files") {
        return Response.json({
          assets: [
            { url: "/assets/hero.png", bytes: 1, usedBy: [] },
            { url: "/assets/mood.jpg", bytes: 1, usedBy: [] },
            { url: "/assets/logo.svg", bytes: 1, usedBy: [] },
          ],
        });
      }
      if (url === "/api/assets/upload") {
        uploads += 1;
        return Response.json({
          assetPath: `assets/dropped-${uploads}.png`,
          url: `/assets/dropped-${uploads}.png`,
          bytes: 3,
        });
      }
      if (url === "/api/assets/generate") {
        return Response.json({
          assetPath: "assets/out.png",
          url: "/assets/out.png",
          intent: body.intent,
          cost: "15 credits",
          chargedMicros: 15_000,
          balanceMicros: 1_000_000,
        });
      }
      if (url.startsWith("/api/mutate/")) return Response.json({ paths: [[0]] });
      if (url.startsWith("/api/assets")) return Response.json({ generated: {} });
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const show = async (src: string, generated = true) => {
    useCanvas.setState({
      generatedAssets: generated
        ? {
            "assets/hero.png": {
              prompt: "a lighthouse at dusk",
              intent: "illustration",
              generatedAt: new Date().toISOString(),
            },
          }
        : {},
    } as never);
    const view = await mount(<ImagePanel screenId="home" path="0" src={src} />);
    await until(() => calls.some((c) => c.url.startsWith("/api/assets/intents")));
    await settle(10);
    return view;
  };

  const action = (id: string) => $(`[data-testid=image-panel-action][data-intent="${id}"]`);

  test("offers every intent that needs a source, under the cloud's label and price", async () => {
    const view = await show("/assets/hero.png");
    const actions = $$("[data-testid=image-panel-action]").map((b) => b.dataset.intent);
    expect(actions).toEqual(["edit", "cutout", "upscale", "upscale-fine"]);
    expect(text(action("cutout"))).toContain("Lift out");
    expect(text(action("cutout"))).toContain("15 credits");
    expect(text(action("edit"))).toContain("Retouch");
    expect(text(action("edit"))).toContain("42 credits");
    // Locked is said rather than hidden, as the intent picker says it.
    expect(text(action("upscale-fine"))).toContain("Pro: add credits");
    expect((action("upscale-fine") as HTMLButtonElement).disabled).toBe(true);
    await view.unmount();
  });

  test("one click cuts out the image on the node and puts the result in its place", async () => {
    const view = await show("/assets/hero.png");
    await interact(() => action("cutout")?.click());
    await until(() => bodiesOf("/api/mutate/update_props").length > 0);
    const [sent] = bodiesOf("/api/assets/generate");
    expect(sent).toEqual({
      // The image's own prompt keeps the new version saying what it shows.
      prompt: "a lighthouse at dusk",
      intent: "cutout",
      reference: ["assets/hero.png"],
      replaces: "assets/hero.png",
    });
    const [patch] = bodiesOf("/api/mutate/update_props");
    expect(patch?.patches).toEqual([{ path: [0], propPatch: { src: "/assets/out.png" } }]);
    await view.unmount();
  });

  test("an image velloo didn't make is upscaled too, under the intent's own summary", async () => {
    const view = await show("/assets/hero.png", false);
    await interact(() => action("cutout")?.click());
    await until(() => bodiesOf("/api/assets/generate").length > 0);
    expect(bodiesOf("/api/assets/generate")[0]?.prompt).toBe("Remove the background.");
    await view.unmount();
  });

  test("a one-click run keeps the image's prompt within that intent's own limit", async () => {
    const view = await show("/assets/hero.png");
    await interact(() => action("upscale")?.click());
    await until(() => bodiesOf("/api/assets/generate").length > 0);
    expect(bodiesOf("/api/assets/generate")[0]?.prompt).toBe("a lig");
    await view.unmount();
  });

  test("a cut-out with its source removed can't be re-rolled", async () => {
    useCanvas.setState({
      generatedAssets: {
        "assets/hero.png": {
          prompt: "a lighthouse",
          intent: "cutout",
          reference: ["assets/old.png"],
          generatedAt: new Date().toISOString(),
        },
      },
    } as never);
    const view = await mount(<ImagePanel screenId="home" path="0" src="/assets/hero.png" />);
    await until(() => calls.some((c) => c.url.startsWith("/api/assets/intents")));
    await settle(10);
    const generate = () => $("[data-testid=image-panel-generate]") as HTMLButtonElement;
    expect(generate().disabled).toBe(false);
    await interact(() =>
      ($("[data-testid=image-panel-reference] button") as HTMLButtonElement).click(),
    );
    expect(generate().disabled).toBe(true);
    await view.unmount();
  });

  test("an edit sends this image first, then a reference picked from the design", async () => {
    const view = await show("/assets/hero.png");
    await interact(() => action("edit")?.click());
    typeInto(
      $("[data-testid=image-panel-instruction]") as HTMLTextAreaElement,
      "make the sky stormy",
    );
    await interact(() => $("[data-testid=image-panel-edit-pick]")?.click());
    await until(() => $$("[data-testid=image-panel-edit-option]").length > 0);
    // Neither the image being edited nor a vector the daemon can't send.
    const options = $$("[data-testid=image-panel-edit-option]").map((o) => o.dataset.reference);
    expect(options).toEqual(["assets/mood.jpg"]);
    await interact(() => $("[data-testid=image-panel-edit-option]")?.click());
    // Edit takes two, and this image is one of them, so the extras are full.
    expect(text($("[data-testid=image-panel-edit-references]"))).toContain("1 of 1");
    expect(($("[data-testid=image-panel-edit-pick]") as HTMLButtonElement).disabled).toBe(true);

    await interact(() => $("[data-testid=image-panel-edit-run]")?.click());
    await until(() => bodiesOf("/api/assets/generate").length > 0);
    expect(bodiesOf("/api/assets/generate")[0]).toEqual({
      prompt: "make the sky stormy",
      intent: "edit",
      reference: ["assets/hero.png", "assets/mood.jpg"],
      replaces: "assets/hero.png",
    });
    await view.unmount();
  });

  test("a file dropped from disk is stored as an asset, then sent as a reference", async () => {
    const view = await show("/assets/hero.png");
    const input = $("[data-testid=image-panel-file]") as HTMLInputElement;
    const file = new window.File([new Uint8Array([1, 2, 3])], "sketch.png", {
      type: "image/png",
    });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await interact(() => {
      input.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    await until(() => $$("[data-testid=image-panel-reference]").length > 0);
    const [upload] = bodiesOf("/api/assets/upload");
    expect(upload?.filename).toBe("sketch.png");
    expect(typeof upload?.data).toBe("string");
    expect($$("[data-testid=image-panel-reference]").map((r) => r.dataset.reference)).toEqual([
      "assets/dropped-1.png",
    ]);

    await interact(() => $("[data-testid=image-panel-generate]")?.click());
    await until(() => bodiesOf("/api/assets/generate").length > 0);
    expect(bodiesOf("/api/assets/generate")[0]?.reference).toEqual(["assets/dropped-1.png"]);
    await view.unmount();
  });

  test("a file over the daemon's limit is refused before it's read or sent", async () => {
    const view = await show("/assets/hero.png");
    const input = $("[data-testid=image-panel-file]") as HTMLInputElement;
    const big = new window.File([new Uint8Array(5 * 1024 * 1024 + 1)], "photo.jpg", {
      type: "image/jpeg",
    });
    Object.defineProperty(input, "files", { value: [big], configurable: true });
    await interact(() => {
      input.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    await settle(10);
    expect(bodiesOf("/api/assets/upload")).toEqual([]);
    expect($$("[data-testid=image-panel-reference]")).toEqual([]);
    await view.unmount();
  });

  test("an intent that takes no reference asks for none", async () => {
    useCanvas.setState({
      generatedAssets: {
        "assets/hero.png": {
          prompt: "a gear",
          intent: "icon",
          generatedAt: new Date().toISOString(),
        },
      },
    } as never);
    const view = await mount(<ImagePanel screenId="home" path="0" src="/assets/hero.png" />);
    await until(() => calls.some((c) => c.url.startsWith("/api/assets/intents")));
    await settle(10);
    expect($("[data-testid=image-panel-references]")).toBeNull();
    await view.unmount();
  });

  test("a vector can't be sent as a source, so it offers nothing to do from it", async () => {
    const view = await show("/assets/logo.svg", false);
    expect($("[data-testid=image-panel-from-image]")).toBeNull();
    await view.unmount();
  });
});
