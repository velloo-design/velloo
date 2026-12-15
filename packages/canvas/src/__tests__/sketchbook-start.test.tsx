import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { CreateSketchbookBody, ReferencePatch, SketchbookSummary } from "@velloo/protocol";
import { EMPTY_SKETCHBOOK } from "@velloo/schema";
import type { StartKind, StartRequest } from "../components/start-kinds.ts";
import { $, $$, domSuite, interact, mount, settle, text, typeInto } from "./dom.ts";

/**
 * The ways into a sketchbook: the home (no sketchbook open), each start's
 * start page, and the Agent tab's one Sketchbook entry.
 */

mock.module("../toast.ts", () => ({
  pushToast: () => "toast",
  toastError: () => "toast",
}));
let hasApp = true;
mock.module("../api/sketchbook.ts", () => ({
  sketchbook: { pages: async () => ({ pages: [], hasApp }) },
  proposalSpecimenSrc: () => "",
}));

const { SketchbookView } = await import("../components/Sketchbook/SketchbookView.tsx");
const { SketchbookNudge } = await import("../components/Sketchbook/SketchbookNudge.tsx");
const { useCanvas } = await import("../store.ts");

const book = (over: Partial<SketchbookSummary>): SketchbookSummary => ({
  id: "sb",
  name: "Sketchbook",
  subject: "page",
  stage: "brief",
  agentSession: null,
  buildBoards: {},
  directions: 0,
  images: 0,
  ...over,
});

const views: { unmount(): Promise<void> }[] = [];
let opened: (string | null)[];
let started: StartRequest[];
let begun: {
  body: CreateSketchbookBody;
  text: string;
  references: ReferencePatch[] | undefined;
}[];

beforeEach(() => {
  hasApp = true;
  useCanvas.setState({ design: null, boards: {}, currentBoardId: null });
  opened = [];
  started = [];
  begun = [];
  useCanvas.setState({
    view: "sketchbook",
    sketchbookId: null,
    sketchbook: null,
    sketchbookStart: null,
    sketchbooks: [
      book({ id: "old", name: "Pricing calm", stage: "mocks", updatedAt: "2026-11-01T10:00:00Z" }),
      book({
        id: "new",
        name: "Night market",
        subject: "look",
        stage: "directions",
        agentSession: "s1",
        updatedAt: "2026-11-14T10:00:00Z",
      }),
    ],
    agentProviders: [{ id: "codex", label: "Codex", status: "ready" } as never],
    agentSessions: [{ id: "s1", provider: "codex", state: "idle" } as never],
    agentActiveSessionId: null,
    looks: [],
    wsConnected: true,
    openSketchbook: async (id?: string | null) => {
      opened.push(id ?? null);
    },
    startSketchbook: async (start: StartKind | StartRequest) => {
      const request = typeof start === "string" ? { kind: start } : start;
      started.push(request);
      useCanvas.setState({ sketchbookStart: request });
    },
    beginSketchbook: async (body, text, _start, references) => {
      begun.push({ body, text, references });
    },
  });
});

afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
});

const startAt = (start: StartRequest) => useCanvas.setState({ sketchbookStart: start });
const pickAgent = async () => {
  await interact(() => ($('[data-agent-choice="codex"]') as HTMLElement).click());
  await settle(10);
};
const scopeCard = (label: string) =>
  $$("[data-start-scope] label")
    .find((l) => text(l).includes(label))
    ?.querySelector("input") as HTMLElement | undefined;

domSuite("sketchbook entry points", () => {
  test("the home lists init's starts in its order, then the sketchbooks newest first", async () => {
    views.push(await mount(<SketchbookView />));
    await settle(10);
    expect(
      $$("[data-sketchbook-flow]").map((el) => el.getAttribute("data-sketchbook-flow")),
    ).toEqual(["page", "new", "component", "capture", "look"]);
    const rows = $$("[data-sketchbook-item]");
    expect(rows.map((r) => r.getAttribute("data-sketchbook-item"))).toEqual(["new", "old"]);
    expect(text(rows[0] ?? null)).toContain("Palettes & type · Directions");
    expect(text(rows[1] ?? null)).toContain("Mocks");
    expect(text(rows[1] ?? null)).not.toContain("Palettes");
    // Only the one whose Agent-tab session is up says so.
    expect(rows[0]?.querySelector("[data-sketchbook-running]")).not.toBeNull();
    expect(rows[1]?.querySelector("[data-sketchbook-running]")).toBeNull();
    await interact(() => rows[1]?.click());
    expect(opened).toEqual(["old"]);
    await interact(() => ($('[data-sketchbook-flow="component"]') as HTMLElement).click());
    expect(started).toEqual([{ kind: "component" }]);
  });

  test("a look's start page takes the goal and references, and starts only once an agent is picked", async () => {
    startAt({ kind: "look" });
    views.push(await mount(<SketchbookView />));
    await settle(10);
    expect($('[data-sketchbook-start="look"]')).not.toBeNull();
    // A look has no page to pick, and nothing of the app's to keep.
    expect($("#sketchbook-page")).toBeNull();
    expect($("[data-start-scope]")).toBeNull();
    expect($$("[data-sketchbook-goal]").map((g) => text(g))).toEqual([
      "Calmer and more refined",
      "Warmer and more human",
      "Bolder and more distinctive",
      "Something else…",
    ]);
    expect($("#sketchbook-goal")).toBeNull();
    await interact(() => ($('[data-sketchbook-goal="other"]') as HTMLElement).click());
    await interact(() =>
      typeInto($("#sketchbook-goal") as HTMLTextAreaElement, "Warm and editorial"),
    );
    const address = $('input[aria-label="A page\'s address"]') as HTMLInputElement;
    await interact(() => typeInto(address, "linear.app"));
    await interact(() =>
      ($$("button").find((b) => text(b).trim() === "Add page") as HTMLElement).click(),
    );
    await settle(10);
    expect(begun).toEqual([]);
    await pickAgent();
    expect(begun).toEqual([
      {
        body: { subject: "look", origin: "existing", page: null },
        text: "Start a Velloo sketchbook exploring palettes and type for this app. What I want: Warm and editorial",
        references: [{ url: "https://linear.app" }],
      },
    ]);
  });

  test("a page asks what can change, and Something specific waits for the person's words", async () => {
    startAt({ kind: "page" });
    views.push(await mount(<SketchbookView />));
    await settle(10);
    expect($("#sketchbook-page")).not.toBeNull();
    expect($("[data-start-scope]")).not.toBeNull();
    expect($("#sketchbook-changes")).toBeNull();
    await interact(() => scopeCard("Something specific")?.click());
    expect($("#sketchbook-changes")).not.toBeNull();
    expect(text($("[data-sketchbook-blocked]"))).toBe("Say what should change first.");
    await pickAgent();
    expect(begun).toEqual([]);
    await interact(() =>
      typeInto($("#sketchbook-changes") as HTMLTextAreaElement, "a bolder hero"),
    );
    expect($("[data-sketchbook-blocked]")).toBeNull();
    await interact(() => typeInto($("#sketchbook-page") as HTMLInputElement, "/pricing"));
    await pickAgent();
    expect(begun[0]?.body).toEqual({
      subject: "page",
      origin: "existing",
      page: { label: "/pricing" },
      scope: "custom",
      changes: "a bolder hero",
    });
    expect(begun[0]?.text).toBe("Start a Velloo sketchbook for this app.");
  });

  test("a new page has nothing to keep, so it isn't asked what can change", async () => {
    startAt({ kind: "page" });
    views.push(await mount(<SketchbookView />));
    await settle(10);
    await interact(() =>
      ($$("button").find((b) => text(b).trim() === "New page") as HTMLElement).click(),
    );
    expect($("[data-start-scope]")).toBeNull();
    await interact(() => typeInto($("#sketchbook-page") as HTMLInputElement, "Changelog"));
    await pickAgent();
    expect(begun[0]?.body).toEqual({
      subject: "page",
      origin: "existing",
      page: { label: "Changelog", new: true },
    });
  });

  test("something new needs its request, and writes it", async () => {
    startAt({ kind: "new", request: "a pricing page" });
    views.push(await mount(<SketchbookView />));
    await settle(10);
    expect(($("#sketchbook-request") as HTMLTextAreaElement).value).toBe("a pricing page");
    expect($("[data-start-scope]")).toBeNull();
    await interact(() => typeInto($("#sketchbook-request") as HTMLTextAreaElement, ""));
    expect(text($("[data-sketchbook-blocked]"))).toBe("Say what it should design first.");
    await interact(() =>
      typeInto($("#sketchbook-request") as HTMLTextAreaElement, "a changelog page"),
    );
    await pickAgent();
    expect(begun[0]?.body).toEqual({
      subject: "page",
      origin: "existing",
      page: null,
      request: "a changelog page",
    });
  });

  test("a component needs its name, and asks what can change", async () => {
    startAt({ kind: "component" });
    views.push(await mount(<SketchbookView />));
    await settle(10);
    expect(text($("[data-sketchbook-blocked]"))).toBe("Name the component first.");
    expect($("[data-start-scope]")).not.toBeNull();
    await interact(() => typeInto($("#sketchbook-component") as HTMLInputElement, "the sidebar"));
    await interact(() => scopeCard("Layout only")?.click());
    await pickAgent();
    expect(begun[0]?.body).toEqual({
      subject: "page",
      origin: "existing",
      page: null,
      scope: "layout",
      component: "the sidebar",
    });
  });

  /** A design with two boards, the first on the "night" Look and on screen. */
  const withBoards = () =>
    useCanvas.setState({
      design: {
        boards: [
          { id: "pricing-b", name: "Pricing", frameCount: 1 },
          { id: "home-b", name: "Home", frameCount: 1 },
        ],
        screens: [],
      } as never,
      boards: {
        "pricing-b": { id: "pricing-b", name: "Pricing", frames: [], theme: "night" },
        "home-b": { id: "home-b", name: "Home", frames: [] },
      } as never,
      currentBoardId: "pricing-b",
    });

  test("with a board to follow, a page keeps its look unless the person says otherwise", async () => {
    withBoards();
    startAt({ kind: "page", page: { label: "Pricing", screenId: "pricing" } });
    views.push(await mount(<SketchbookView />));
    await settle(10);
    const follow = scopeCard("Follow “Pricing”") as HTMLInputElement | undefined;
    expect(follow?.checked).toBe(true);
    expect(text($("[data-start-scope]"))).toContain("Keep its look (night)");
    await pickAgent();
    expect(begun[0]?.body).toEqual({
      subject: "page",
      origin: "existing",
      page: { label: "Pricing", screenId: "pricing" },
      scope: "layout",
      board: "pricing-b",
      look: "night",
    });
  });

  test("another board can be followed, and Everything follows none", async () => {
    withBoards();
    startAt({ kind: "page", page: { label: "Pricing", screenId: "pricing" }, board: "pricing-b" });
    views.push(await mount(<SketchbookView />));
    await settle(10);
    const select = $("[data-start-follow]") as HTMLSelectElement;
    await interact(() => {
      select.value = "home-b";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle(10);
    expect(scopeCard("Follow “Home”")).toBeDefined();
    expect(text($("[data-start-scope]"))).toContain("Keep its look (Default)");
    await pickAgent();
    expect(begun[0]?.body).toMatchObject({ scope: "layout", board: "home-b", look: "default" });
    await interact(() => scopeCard("Everything")?.click());
    await pickAgent();
    expect(begun[1]?.body.scope).toBe("all");
    expect(begun[1]?.body.board).toBeUndefined();
    // Changing something specific keeps the rest of the followed board's look.
    await interact(() => scopeCard("Something specific")?.click());
    const changes = $("[data-start-scope] textarea") as HTMLTextAreaElement | null;
    if (changes) {
      await interact(() => {
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
        set?.call(changes, "a denser header");
        changes.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await pickAgent();
    expect(begun[2]?.body).toMatchObject({ scope: "custom", board: "home-b", look: "default" });
  });

  test("a sketchbook's layouts board is never one to follow, and the intro says layouts", async () => {
    withBoards();
    useCanvas.setState({
      sketchbooks: [
        {
          id: "sb1",
          name: "Pricing",
          subject: "page",
          stage: "directions",
          agentSession: null,
          buildBoards: {},
          sketchBoard: "home-b",
          directions: 2,
          images: 0,
        },
      ],
      currentBoardId: "home-b",
    });
    startAt({ kind: "new", request: "a changelog page" });
    views.push(await mount(<SketchbookView />));
    await settle(10);
    // The board on screen holds sketches, so the start follows the next one.
    expect(scopeCard("Follow “Pricing”")).toBeDefined();
    // With it left out, one board is left: nothing to pick between.
    expect($("[data-start-follow]")).toBeNull();
    expect(text(document.body)).toContain("the layouts you ask for");
    useCanvas.setState({ sketchbooks: null });
  });

  test("something new follows the board too, or takes a new look", async () => {
    withBoards();
    startAt({ kind: "new", request: "a changelog page" });
    views.push(await mount(<SketchbookView />));
    await settle(10);
    expect(text($("[data-start-scope] legend"))).toBe("Its look");
    // Something new has nothing of its own to change in part.
    expect(scopeCard("Something specific")).toBeUndefined();
    await pickAgent();
    expect(begun[0]?.body).toMatchObject({
      request: "a changelog page",
      scope: "layout",
      board: "pricing-b",
      look: "night",
    });
    await interact(() => scopeCard("A new look")?.click());
    await pickAgent();
    expect(begun[1]?.body).toMatchObject({ scope: "all" });
    expect(begun[1]?.body.board).toBeUndefined();
  });

  test("a capture takes a URL to capture, which becomes the page", async () => {
    startAt({ kind: "capture" });
    views.push(await mount(<SketchbookView />));
    await settle(10);
    expect(text($("[data-sketchbook-blocked]"))).toBe(
      "Pick a captured page or enter its URL first.",
    );
    await interact(() => typeInto($("#sketchbook-page") as HTMLInputElement, "not a url"));
    expect($("[data-sketchbook-blocked]")).not.toBeNull();
    await interact(() =>
      typeInto($("#sketchbook-page") as HTMLInputElement, "http://localhost:3000/pricing"),
    );
    await pickAgent();
    expect(begun[0]?.body).toEqual({
      subject: "page",
      origin: "existing",
      page: { label: "http://localhost:3000/pricing", captureUrl: "http://localhost:3000/pricing" },
      scope: "all",
    });
  });

  test("a page an entry point knows is shown as picked, and can be swapped for another", async () => {
    startAt({ kind: "page", page: { label: "Pricing", screenId: "pricing", route: "/pricing" } });
    views.push(await mount(<SketchbookView />));
    await settle(10);
    expect(text($("[data-start-known-page]"))).toContain("Pricing");
    expect($("#sketchbook-page")).toBeNull();
    await pickAgent();
    expect(begun[0]?.body.page).toEqual({
      label: "Pricing",
      screenId: "pricing",
      route: "/pricing",
    });
    await interact(() =>
      ($$("button").find((b) => text(b).includes("Pick another")) as HTMLElement).click(),
    );
    expect($("#sketchbook-page")).not.toBeNull();
  });

  test("switching starts keeps what the entry point knew, and the back button goes home", async () => {
    startAt({ kind: "page", page: { label: "Pricing" } });
    views.push(await mount(<SketchbookView />));
    await settle(10);
    await interact(() => ($('[data-start-kind="component"]') as HTMLElement).click());
    expect(started).toEqual([{ kind: "component", page: { label: "Pricing" } }]);
    await interact(() =>
      ($$("button").find((b) => text(b).trim() === "Sketchbook") as HTMLElement).click(),
    );
    expect(opened).toEqual([null]);
  });

  test("a known page is not shown where the start can't use it", async () => {
    const page = { label: "Pricing", screenId: "pricing" };
    startAt({ kind: "new", page });
    views.push(await mount(<SketchbookView />));
    await settle(10);
    expect($("[data-start-known-page]")).toBeNull();
    // A capture start needs a captured page, not a screen.
    startAt({ kind: "capture", page });
    await settle(10);
    expect($("[data-start-known-page]")).toBeNull();
    expect(text($("[data-sketchbook-blocked]"))).toContain("captured page");
  });

  test("switching starts carries what the person typed", async () => {
    startAt({ kind: "component" });
    views.push(await mount(<SketchbookView />));
    await settle(10);
    await interact(() => typeInto($("#sketchbook-component") as HTMLInputElement, "the sidebar"));
    await interact(() => ($('[data-start-kind="new"]') as HTMLElement).click());
    expect(started).toEqual([{ kind: "new", component: "the sidebar" }]);
  });

  test("the start an entry point opened stays in the toggle, even where it needs an app", async () => {
    hasApp = false;
    startAt({ kind: "component", component: "Card" });
    views.push(await mount(<SketchbookView />));
    await settle(10);
    expect($('[data-start-kind="component"]')).not.toBeNull();
    expect($('[data-start-kind="page"]')).toBeNull();
  });

  test("the Agent tab offers the Sketchbook with two starts, and its name and More lead home", async () => {
    useCanvas.setState({ view: "boards" });
    views.push(await mount(<SketchbookNudge />));
    await settle(10);
    const entry = $('[data-sketchbook-nudge="sketchbook"]') as HTMLElement;
    expect(text(entry)).toContain("Sketchbook");
    expect([...entry.querySelectorAll("[data-sketchbook-flow]")].map((el) => text(el))).toEqual([
      "Redesign a page",
      "Design something new",
    ]);
    await interact(() =>
      (entry.querySelector('[data-sketchbook-flow="page"]') as HTMLElement).click(),
    );
    expect(started).toEqual([{ kind: "page" }]);
    await interact(() =>
      (entry.querySelector('[data-sketchbook-nudge="home"]') as HTMLElement).click(),
    );
    await interact(() =>
      (entry.querySelector('[data-sketchbook-nudge="more"]') as HTMLElement).click(),
    );
    expect(opened).toEqual([null, null]);
  });
});

domSuite("a broken sketchbook file", () => {
  test("shows the problem in place of the steps", async () => {
    useCanvas.setState({
      sketchbookId: "sb",
      sketchbook: {
        id: "sb",
        sketchbook: EMPTY_SKETCHBOOK,
        pending: [],
        failures: [],
        promptChars: {},
        problem: "sketchbooks/sb.json isn't valid JSON; fix or delete the file.",
      },
    });
    const view = await mount(<SketchbookView />);
    views.push(view);
    expect(text($("[role=alert]"))).toContain("isn't valid JSON; fix or delete the file.");
  });
});
