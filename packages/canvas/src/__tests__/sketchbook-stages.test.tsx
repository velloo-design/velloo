import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type {
  ContrastPair,
  GenerateSketchbookBody,
  ImageModels,
  IntentPrice,
  SketchbookState,
  UpdateSketchbookBody,
} from "@velloo/protocol";
import { type SketchbookFile, SketchbookFileSchema } from "@velloo/schema";
import { $, $$, domSuite, interact, mount, press, settle, text, typeInto } from "./dom.ts";

/**
 * The sketchbook's stages after the brief: directions with their tokens and
 * the inspiration picker, the inspiration drawn, the screens chosen per
 * direction, and the rail's account of each.
 */

const pair = (label: string, mode: "light" | "dark", tier: ContrastPair["tier"]): ContrastPair => ({
  label,
  mode,
  fg: "#111111",
  bg: "#ffffff",
  ratio: tier === "Fail" ? 2.1 : tier === "AAlarge" ? 3.4 : 7.2,
  tier,
});

mock.module("../toast.ts", () => ({
  pushToast: () => "toast",
  toastError: () => "toast",
}));
mock.module("../api/sketchbook.ts", () => ({
  sketchbook: {
    pages: async () => ({ pages: [], hasApp: false }),
    proposal: async () => ({
      contrast: [
        pair("foreground on background", "light", "AA"),
        pair("muted-foreground on muted", "light", "AAlarge"),
        pair("foreground on background", "dark", "Fail"),
        pair("muted-foreground on muted", "dark", "Fail"),
      ],
    }),
  },
  proposalSpecimenSrc: () => "about:blank",
}));

const { SketchbookView } = await import("../components/Sketchbook/SketchbookView.tsx");
const { SketchbookRail } = await import("../components/Sketchbook/SketchbookRail.tsx");
const { useCanvas } = await import("../store.ts");

const DIR = "assets/sketchbook/sb1";
const image = (kind: string, name: string) => ({
  kind,
  path: `${DIR}/${name}`,
  model: "m",
  prompt: "p",
  createdAt: "2026-11-15T00:00:00Z",
});

const file = (over: Record<string, unknown> = {}): SketchbookFile =>
  SketchbookFileSchema.parse({
    version: 1,
    stage: "directions",
    brief: { origin: "new", product: "Trailhead", page: "the landing page" },
    directions: [
      {
        id: "poster",
        title: "Park poster",
        description: "Screen-printed, #2f4a3a and cream",
        images: [image("moodboard", "poster/board-1.png")],
        proposal: { tokens: { "colors.primary.DEFAULT": "#2f4a3a" }, fonts: [] },
      },
      { id: "instrument", title: "Field instrument", description: "Swiss grid" },
      { id: "quiet", title: "Quiet", description: "Muted", picked: false },
    ],
    ...over,
  });

const kind = (intent: string, label: string): IntentPrice => ({
  intent,
  group: "sketchbook",
  label,
  summary: label,
  priceMicros: 20_000,
  output: "image",
  aspects: ["3:2"],
  defaultAspect: "3:2",
  reference: "optional",
});

const KINDS = [
  kind("moodboard", "Mood board"),
  kind("mock", "Page mock"),
  kind("palette", "Palette in context"),
  kind("typeposter", "Type poster"),
  kind("uikit", "UI kit sheet"),
  kind("imagery", "Imagery style"),
  kind("icons", "Icons and motifs"),
  kind("mobile", "Mobile mock"),
];

const MODELS: ImageModels = {
  models: [
    {
      id: "velloo-sketch",
      label: "Velloo Sketch",
      summary: "",
      tier: "starter",
      intents: KINDS.map((k) => k.intent),
      priceMicros: 30_000,
      locked: false,
    },
  ],
  defaults: Object.fromEntries(KINDS.map((k) => [k.intent, "velloo-sketch"])),
  unlocked: false,
};

const views: { unmount(): Promise<void> }[] = [];
let updates: UpdateSketchbookBody[];
let draws: GenerateSketchbookBody[];

function open(sketchbook: SketchbookFile) {
  const state: SketchbookState = {
    id: "sb1",
    sketchbook,
    pending: [],
    failures: [],
    promptChars: {},
  };
  useCanvas.setState({ sketchbook: state, sketchbookStep: sketchbook.stage });
}

beforeEach(() => {
  updates = [];
  draws = [];
  useCanvas.setState({
    view: "sketchbook",
    sketchbookId: "sb1",
    sketchbookModels: MODELS,
    sketchbookKinds: KINDS,
    sketchbookBusy: {},
    sketchbooks: [],
    wsConnected: true,
    updateSketchbook: async (body: UpdateSketchbookBody) => {
      updates.push(body);
    },
    generateSketchbook: async (body: GenerateSketchbookBody) => {
      draws.push(body);
      return { made: [], failed: [] };
    },
  });
  open(file());
});

afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
});

const button = (label: RegExp, within: ParentNode = document) => {
  const found = [...within.querySelectorAll("button")].find((b) => label.test(text(b).trim()));
  if (!found) throw new Error(`no button ${label}`);
  return found as HTMLElement;
};

const openMenu = (trigger: HTMLElement) =>
  interact(() => {
    trigger.dispatchEvent(
      new window.PointerEvent("pointerdown", { bubbles: true, button: 0, ctrlKey: false }),
    );
  });

domSuite("sketchbook directions with their tokens", () => {
  test("a card shows its words beside its specimen, or that the agent is proposing tokens", async () => {
    views.push(await mount(<SketchbookView />));
    await settle(10);
    const poster = $('[data-direction="poster"]') as HTMLElement;
    expect(text(poster)).toContain("Screen-printed");
    expect(poster.querySelector('[data-proposal="poster"]')).not.toBeNull();
    const instrument = $('[data-direction="instrument"]') as HTMLElement;
    expect(instrument.querySelector("[data-proposal]")).toBeNull();
    expect(text(instrument.querySelector("[data-tokens-pending]"))).toContain(
      "Your agent is proposing tokens",
    );
  });

  test("a direction's specimen opens full screen", async () => {
    views.push(await mount(<SketchbookView />));
    await settle(10);
    const panel = $('[data-proposal="poster"]') as HTMLElement;
    await interact(() =>
      (panel.querySelector("[data-open-full-screen]") as HTMLButtonElement).click(),
    );
    await settle(5);
    const dialog = document.querySelector("[role='dialog']") as HTMLElement;
    expect(text(dialog)).toContain("specimen, light");
    expect(dialog.querySelector("iframe")).not.toBeNull();
  });

  test("Keep and Drop set whether the direction goes on", async () => {
    views.push(await mount(<SketchbookView />));
    await settle(10);
    const poster = $('[data-direction="poster"]') as HTMLElement;
    // The choice sits with the card's other actions, at its foot.
    expect(poster.querySelector("[data-slot='card-header'] [role='group']")).toBeNull();
    const footer = poster.querySelector("[data-slot='card-footer']") as HTMLElement;
    expect(button(/^Keep$/, footer).getAttribute("data-state")).toBe("on");
    await interact(() => button(/^Drop$/, footer).click());
    expect(updates).toContainEqual({ directions: [{ id: "poster", picked: false }] });
    const quiet = $('[data-direction="quiet"]') as HTMLElement;
    expect(quiet.getAttribute("data-kept")).toBe("false");
    await interact(() => button(/^Keep$/, quiet).click());
    expect(updates).toContainEqual({ directions: [{ id: "quiet", picked: true }] });
  });

  test("the contrast section folds under a header that explains itself and counts the scheme shown", async () => {
    views.push(await mount(<SketchbookView />));
    await settle(20);
    const poster = $('[data-direction="poster"]') as HTMLElement;
    const contrast = () => poster.querySelector("[data-contrast]") as HTMLElement;
    expect(text(contrast())).toContain("Contrast");
    expect(
      contrast().querySelector('[aria-label="What the contrast check covers"]'),
    ).not.toBeNull();
    expect(text(contrast().querySelector("[data-slot='badge']"))).toBe("1 pair under AA in light");
    // Folded until opened.
    expect(contrast().querySelectorAll("li")).toHaveLength(0);
    await interact(() => button(/^Contrast$/, contrast()).click());
    expect(contrast().querySelectorAll("li")).toHaveLength(2);
    await interact(() => button(/^Dark$/, poster).click());
    await settle(10);
    expect(text(contrast())).toContain("2 pairs under AA in dark");
    expect(contrast().querySelectorAll("li[data-tier='Fail']")).toHaveLength(2);
  });

  test("a scheme with every pair at AA says so quietly", async () => {
    const { sketchbook: api } = await import("../api/sketchbook.ts");
    const proposal = api.proposal;
    api.proposal = async () => ({ contrast: [pair("foreground on background", "light", "AA")] });
    try {
      views.push(await mount(<SketchbookView />));
      await settle(20);
      const contrast = $('[data-direction="poster"] [data-contrast]') as HTMLElement;
      expect(contrast.querySelector("[data-slot='badge']")).toBeNull();
      expect(text(contrast)).toContain("passes AA");
    } finally {
      api.proposal = proposal;
    }
  });

  test("the picker offers the subject's top kinds, the rest under More, and draws them with a custom image", async () => {
    views.push(await mount(<SketchbookView />));
    await settle(10);
    const picker = $("[data-inspiration-picker]") as HTMLElement;
    const toggles = [...picker.querySelectorAll("[data-slot='toggle-group-item']")];
    expect(toggles.map((t) => text(t))).toEqual(["Mood board", "UI kit sheet", "Imagery style"]);
    // The mood board is picked until the person picks.
    expect(toggles[0]?.getAttribute("data-state")).toBe("on");
    await interact(() => (toggles[1] as HTMLElement).click());

    await openMenu(button(/^More/, picker));
    await settle(10);
    expect($$("[data-slot='dropdown-menu-checkbox-item']").map((i) => text(i))).toEqual([
      expect.stringContaining("Palette in context"),
      expect.stringContaining("Type poster"),
      expect.stringContaining("Icons and motifs"),
      // Velloo knows it; this cloud doesn't list it.
      expect.stringContaining("Not on your cloud yet"),
    ]);
    expect(text($("[data-slot='dropdown-menu-checkbox-item'][data-unavailable]"))).toContain(
      "Detail close-up",
    );
    await interact(() => press(document.activeElement ?? document.body, "Escape"));

    const custom = picker.querySelector('input[aria-label="A custom image"]') as HTMLInputElement;
    await interact(() => typeInto(custom, "the product on a desk at night"));
    // Mood board for the one without it, UI kits and the custom image for both kept.
    const draw = button(/^Draw inspiration/, picker);
    expect(text(draw)).toContain("5 images");
    await interact(() => draw.click());
    await settle(10);
    expect(updates).toContainEqual({
      inspiration: { kinds: ["moodboard", "uikit"], custom: "the product on a desk at night" },
    });
    expect(draws).toEqual([
      { kind: "moodboard", directions: ["instrument"] },
      { kind: "uikit", directions: ["poster", "instrument"] },
      {
        kind: "custom",
        directions: ["poster", "instrument"],
        ask: "the product on a desk at night",
      },
    ]);
    expect(updates).toContainEqual({ stage: "inspiration" });
    expect(useCanvas.getState().sketchbookStep).toBe("inspiration");
  });

  test("a Look's picker starts from palettes and type, and the stages can be skipped", async () => {
    open(file({ subject: "look" }));
    views.push(await mount(<SketchbookView />));
    await settle(10);
    const picker = $("[data-inspiration-picker]") as HTMLElement;
    expect(
      [...picker.querySelectorAll("[data-slot='toggle-group-item']")].map((t) => text(t)),
    ).toEqual(["Palette in context", "Type poster", "Mood board"]);
    await interact(() => button(/^Skip to mocks$/, picker).click());
    expect(updates).toContainEqual({ stage: "mocks" });
    expect(useCanvas.getState().sketchbookStep).toBe("mocks");
  });

  test("kinds a cloud doesn't draw yet are shown, unavailable, and left out of the draw and its price", async () => {
    const older = KINDS.filter((k) => k.intent === "moodboard" || k.intent === "mock");
    useCanvas.setState({ sketchbookKinds: older });
    views.push(await mount(<SketchbookView />));
    await settle(10);
    const picker = $("[data-inspiration-picker]") as HTMLElement;
    const toggles = [...picker.querySelectorAll("[aria-label='Inspiration to draw'] button")];
    expect(toggles.map((t) => text(t))).toEqual(["Mood board", "UI kit sheet", "Imagery style"]);
    expect(toggles.map((t) => t.getAttribute("data-unavailable"))).toEqual([
      null,
      "Your Velloo cloud doesn't draw this yet",
      "Your Velloo cloud doesn't draw this yet",
    ]);
    // Picking one does nothing.
    await interact(() => (toggles[1] as HTMLElement).click());
    expect(toggles[1]?.getAttribute("aria-pressed")).toBe("false");
    const custom = picker.querySelector('input[aria-label="A custom image"]') as HTMLInputElement;
    expect(custom.disabled).toBe(true);

    await openMenu(button(/^More/, picker));
    await settle(10);
    const more = $$("[data-slot='dropdown-menu-checkbox-item']");
    expect(more.map((i) => text(i))).toEqual([
      "Palette in contextNot on your cloud yet",
      "Type posterNot on your cloud yet",
      "Icons and motifsNot on your cloud yet",
      "Detail close-upNot on your cloud yet",
    ]);
    expect(more.every((i) => i.hasAttribute("data-disabled"))).toBe(true);
    await interact(() => press(document.activeElement ?? document.body, "Escape"));

    // One mood board, for the direction without one; 0.03 credits a piece.
    const draw = button(/^Draw inspiration/, picker);
    expect(text(draw)).toContain("1 image");
    await interact(() => draw.click());
    await settle(10);
    expect(draws).toEqual([{ kind: "moodboard", directions: ["instrument"] }]);
  });
});

domSuite("sketchbook inspiration and screens", () => {
  test("the Draw menu lists every kind Velloo knows, the ones the cloud doesn't draw unavailable", async () => {
    useCanvas.setState({
      sketchbookKinds: KINDS.filter((k) => k.intent === "moodboard" || k.intent === "mock"),
    });
    open(file({ stage: "inspiration" }));
    views.push(await mount(<SketchbookView />));
    await settle(10);
    const card = $('[data-direction="poster"]') as HTMLElement;
    await openMenu(button(/^Draw$/, card));
    await settle(10);
    const items = $$("[data-slot='dropdown-menu-item']");
    expect(items.filter((i) => !i.hasAttribute("data-unavailable")).map((i) => text(i))).toEqual([
      expect.stringContaining("Mood board"),
      expect.stringContaining("Page mock"),
    ]);
    const off = items.filter((i) => i.hasAttribute("data-unavailable"));
    expect(off.length).toBeGreaterThan(3);
    expect(off.every((i) => i.hasAttribute("data-disabled"))).toBe(true);
    // A custom image takes its words in the directions step.
    expect(items.some((i) => text(i).includes("Custom image"))).toBe(false);
    await interact(() => press(document.activeElement ?? document.body, "Escape"));
  });

  test("the inspiration step shows the kept directions' images and goes on to mocks or screens", async () => {
    open(
      file({
        stage: "inspiration",
        directions: [
          {
            id: "poster",
            title: "Park poster",
            description: "Screen-printed",
            images: [
              image("moodboard", "poster/board-1.png"),
              { ...image("custom", "poster/custom-1.png"), ask: "the product on a desk" },
            ],
          },
          { id: "quiet", title: "Quiet", description: "Muted", picked: false },
        ],
      }),
    );
    views.push(await mount(<SketchbookView />));
    await settle(10);
    expect($('[data-direction="quiet"]')).toBeNull();
    const card = $('[data-direction="poster"]') as HTMLElement;
    expect(
      [...card.querySelectorAll("[data-kind]")].map((g) => g.getAttribute("data-kind")),
    ).toEqual(["moodboard", "custom"]);
    const again = card.querySelector(
      '[data-kind="custom"] [aria-label="Draw another custom image"]',
    );
    await interact(() => (again as HTMLElement).click());
    expect(draws).toContainEqual({
      kind: "custom",
      directions: ["poster"],
      count: 1,
      ask: "the product on a desk",
    });
    expect(text(button(/^Draw \d+ mocks?/))).toContain("Draw 2 mocks");
    await interact(() => button(/^Skip to screens$/).click());
    expect(updates).toContainEqual({ stage: "screens" });
  });

  test("the screens step keeps or drops each direction, sends all its images, and opens its board", async () => {
    open(
      file({
        stage: "screens",
        buildBoards: { poster: "b1" },
        directions: [
          {
            id: "poster",
            title: "Park poster",
            description: "Screen-printed",
            images: [image("moodboard", "poster/board-1.png"), image("palette", "poster/pal.png")],
            proposal: { tokens: { "colors.primary.DEFAULT": "#2f4a3a" }, fonts: [] },
          },
        ],
      }),
    );
    const shown: (string | undefined)[] = [];
    useCanvas.setState({
      boards: { b1: { id: "b1", name: "Trailhead · Park poster" } } as unknown as ReturnType<
        typeof useCanvas.getState
      >["boards"],
      showSketchbookBuild: async (board?: string) => {
        shown.push(board);
      },
    });
    views.push(await mount(<SketchbookView />));
    await settle(10);
    const row = $('[data-direction="poster"]') as HTMLElement;
    // The mood board, then the other inspiration: everything goes with the screens.
    expect([...row.querySelectorAll("img")].map((i) => i.getAttribute("src"))).toEqual([
      expect.stringContaining("board-1.png"),
      expect.stringContaining("pal.png"),
    ]);
    expect(text(button(/^Design /))).toBe("Design the screen again");
    await interact(() => button(/^Drop$/, row).click());
    expect(updates).toContainEqual({ directions: [{ id: "poster", toDesign: false }] });
    await interact(() => button(/^Open the board/, row).click());
    expect(shown).toEqual(["b1"]);
  });

  test("the rail lists the five stages with where each stands", async () => {
    open(file({ stage: "screens" }));
    views.push(await mount(<SketchbookRail />));
    await settle(10);
    const steps = $$("nav[aria-label='Sketchbook'] button").map((b) => text(b));
    expect(steps).toEqual([
      expect.stringContaining("Brief"),
      "Directions2 picked, tokens 1/3",
      "Inspiration1 drawn",
      "MocksSkipped",
      "Screens2 to design from 2 directions",
    ]);
  });
});

/** A sketchbook that keeps the board's look: its directions are layouts, sketched as screens. */
const layouts = (over: Record<string, unknown> = {}): SketchbookFile =>
  file({
    scope: "layout",
    look: "night",
    page: { label: "Pricing", screenId: "pricing" },
    directions: [
      {
        id: "split",
        title: "Plans first",
        description: "The plans lead",
        layout: "Hero; plans; FAQ",
        sketch: "sketch-split",
      },
      { id: "stack", title: "Story first", description: "A story, then plans" },
    ],
    ...over,
  });

domSuite("a sketchbook that keeps the look", () => {
  beforeEach(() => {
    useCanvas.setState({
      design: {
        boards: [],
        screens: [
          { id: "pricing", name: "Pricing" },
          { id: "sketch-split", name: "Sketch split" },
        ],
      } as never,
    });
  });

  test("a layout shows its sketch beside the page as it is, not a specimen", async () => {
    open(layouts());
    views.push(await mount(<SketchbookView />));
    await settle(10);
    expect(text($("h1, h2"))).toContain("Layouts");
    const split = $('[data-direction="split"]') as HTMLElement;
    expect(split.querySelector("[data-proposal]")).toBeNull();
    expect(split.querySelector('[data-screen-preview="pricing"]')).not.toBeNull();
    expect(split.querySelector('[data-screen-preview="sketch-split"]')).not.toBeNull();
    expect(text(split)).toContain("Hero; plans; FAQ");
    const stack = $('[data-direction="stack"]') as HTMLElement;
    expect(text(stack.querySelector("[data-sketch-pending]"))).toContain(
      "Your agent is sketching this layout",
    );
    // No inspiration to pick: the look is settled.
    expect($("[data-inspiration-picker]")).toBeNull();
    await interact(() => button(/Design screens/).click());
    expect(updates).toContainEqual({ stage: "screens" });
  });

  test("the rail has no inspiration step and counts sketches", async () => {
    open(layouts({ stage: "mocks" }));
    views.push(await mount(<SketchbookRail />));
    await settle(10);
    const steps = $$("nav[aria-label='Sketchbook'] button").map((b) => text(b));
    expect(steps).toEqual([
      expect.stringContaining("Brief"),
      "Layouts2 kept, sketched 1/2",
      "Mocks0 drawn",
      expect.stringContaining("Screens"),
    ]);
  });

  test("the screens step makes no theme look and finishes each layout from its sketch", async () => {
    open(layouts({ stage: "screens" }));
    views.push(await mount(<SketchbookView />));
    await settle(10);
    const split = $('[data-direction="split"]') as HTMLElement;
    expect(split.querySelector('[data-screen-preview="sketch-split"]')).not.toBeNull();
    expect(text(split)).toContain("finished from this sketch");
    expect(text(split)).not.toContain("Make a theme look");
  });

  test("a layout opens full screen, in the look it keeps", async () => {
    open(layouts());
    views.push(await mount(<SketchbookView />));
    await settle(10);
    const sketch = $('[data-screen-preview="sketch-split"]') as HTMLElement;
    await interact(() =>
      (sketch.querySelector("[data-open-full-screen]") as HTMLButtonElement).click(),
    );
    expect(useCanvas.getState().previewTarget).toMatchObject({
      screenId: "sketch-split",
      name: expect.stringContaining("this layout"),
      w: 1120,
    });
    useCanvas.setState({ previewTarget: null });
  });
});

domSuite("sketchbook paid actions", () => {
  test("a double-click on Draw inspiration draws it once", async () => {
    let release = () => {};
    const saved = new Promise<void>((r) => {
      release = r;
    });
    useCanvas.setState({
      updateSketchbook: async (body: UpdateSketchbookBody) => {
        updates.push(body);
        if ("inspiration" in body) await saved;
      },
    });
    views.push(await mount(<SketchbookView />));
    await settle(10);
    const picker = $("[data-inspiration-picker]") as HTMLElement;
    const draw = button(/^Draw inspiration/, picker);
    await interact(() => {
      draw.click();
      draw.click();
    });
    expect((draw as HTMLButtonElement).disabled).toBe(true);
    release();
    await settle(10);
    expect(updates.filter((u) => "inspiration" in u)).toHaveLength(1);
    expect(draws).toEqual([{ kind: "moodboard", directions: ["instrument"] }]);
  });

  test("a failed image's Retry is spent once pressed", async () => {
    let retries = 0;
    let finish = () => {};
    useCanvas.setState({
      retrySketchbookFailure: async () => {
        retries++;
        await new Promise<void>((r) => {
          finish = r;
        });
        return { made: [], failed: [] };
      },
    });
    const sketchbook = file({ stage: "inspiration" });
    useCanvas.setState({
      sketchbook: {
        id: "sb1",
        sketchbook,
        pending: [],
        failures: [
          {
            id: "f1",
            direction: "poster",
            kind: "moodboard",
            message: "the model refused",
            retry: { kind: "moodboard", count: 1, directions: ["poster"] },
          },
        ],
        promptChars: {},
      },
      sketchbookStep: "inspiration",
    });
    views.push(await mount(<SketchbookView />));
    await settle(10);
    const retry = button(/^Retry$/, $('[data-failed="f1"]') as HTMLElement);
    await interact(() => retry.click());
    await interact(() => retry.click());
    expect(retries).toBe(1);
    expect((retry as HTMLButtonElement).disabled).toBe(true);
    finish();
    await settle(10);
  });

  test("deleting a drawn image asks first, and each image is named for a screen reader", async () => {
    open(file({ stage: "inspiration" }));
    views.push(await mount(<SketchbookView />));
    await settle(10);
    const card = $('[data-direction="poster"]') as HTMLElement;
    expect(
      card.querySelector('button[aria-label="Open the mood board at full size"]'),
    ).not.toBeNull();
    const trash = card.querySelector('button[aria-label="Delete this image"]') as HTMLElement;
    await interact(() => trash.click());
    await settle(10);
    expect(text($("[role='alertdialog'], [role='dialog']"))).toContain("Delete this mood board?");
  });
});

domSuite("handing the choices to the agent", () => {
  test("Decide for me sets the cap before it asks, and takes it back if the ask fails", async () => {
    const asked: string[] = [];
    useCanvas.setState({
      askSketchbookAgent: async (said: string) => {
        asked.push(said);
        if (asked.length > 1) throw new Error("no agent");
      },
    } as never);
    open(file({ stage: "brief", directions: [] }));
    views.push(await mount(<SketchbookView />));
    await interact(() => button(/^Decide for me$/).click());
    await settle(5);
    const cap = document.querySelector("#sb-decide-cap") as HTMLInputElement;
    await typeInto(cap, "lots");
    expect((button(/^Let it decide$/) as HTMLButtonElement).disabled).toBe(true);
    await typeInto(cap, "120");
    await interact(() => button(/^Let it decide$/).click());
    await settle(5);
    expect(updates).toEqual([{ agentDecides: { maxCredits: 120 } }]);
    expect(asked[0]).toContain("Spend at most 120 credits");
    await interact(() => button(/^Decide for me$/).click());
    await settle(5);
    await interact(() => button(/^Let it decide$/).click());
    await settle(5);
    expect(updates.at(-1)).toEqual({ agentDecides: null });
  });

  test("cancelling the agent picker takes the choices back, and Propose always does", async () => {
    const { askSketchbookAgent } = useCanvas.getState();
    let dismissed: (() => Promise<void>) | undefined;
    useCanvas.setState({
      askSketchbookAgent: async (_: string, __: unknown, undo?: () => Promise<void>) => {
        dismissed = undo;
      },
    } as never);
    open(file({ stage: "brief", directions: [] }));
    const view = await mount(<SketchbookView />);
    await interact(() => button(/^Decide for me$/).click());
    await settle(5);
    await interact(() => button(/^Let it decide$/).click());
    await settle(5);
    expect(updates).toHaveLength(1);
    await dismissed?.();
    expect(updates.at(-1)).toEqual({ agentDecides: null });
    await view.unmount();
    // Another ask cancelled while an agent decides leaves it deciding.
    useCanvas.setState({ askSketchbookAgent });
    useCanvas.setState({ sketchbookAsk: "Propose 1 more direction." });
    useCanvas.getState().cancelSketchbookAsk();
    await settle(5);
    expect(updates).toHaveLength(2);
    useCanvas.setState({ askSketchbookAgent: async () => {} } as never);
    views.push(await mount(<SketchbookView />));
    await interact(() => button(/^Propose/).click());
    await settle(5);
    expect(updates.at(-1)).toMatchObject({ stage: "directions", agentDecides: null });
  });

  test("the rail says what was spent of the cap, and Take over ends it", async () => {
    open(file({ agentDecides: { maxCredits: 300, spentMicros: 90_000 } }));
    views.push(await mount(<SketchbookRail />));
    const notice = $("[data-agent-deciding]") as HTMLElement;
    expect(text(notice)).toContain("90 of 300 credits used");
    await interact(() => button(/^Take over$/, notice).click());
    expect(updates).toEqual([{ agentDecides: null }]);
  });
});
