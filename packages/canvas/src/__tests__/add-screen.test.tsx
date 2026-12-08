import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { AgentContextCard } from "@velloo/protocol/agent";
import type { Board, Theme } from "@velloo/schema";
import { LookSchema } from "@velloo/schema";
import type { StartKind, StartRequest } from "../components/start-kinds.ts";
import { $, $$, domSuite, interact, mount, settle, text, typeInto } from "./dom.ts";
import { type FakeServer, serveFolder } from "./fake-server.ts";

/**
 * A screen comes onto a board three ways: a frame of a screen the design
 * already has, a new one an agent designs (described, or recreated from a
 * page of the app, in a Look, with the agent picked in the dialog), or a
 * sketchbook first.
 */

mock.module("../toast.ts", () => ({
  pushToast: () => "toast",
  toastError: () => "toast",
}));

const { EmptyBoard } = await import("../components/AddScreen/EmptyBoard.tsx");
const { useCanvas } = await import("../store.ts");
const { setApiConnected } = await import("../api/connection.ts");

let server: FakeServer;
const views: { unmount(): Promise<void> }[] = [];
let asked: { text: string; card: AgentContextCard }[];
let designed: { text: string; card: AgentContextCard; start: unknown }[];
let explored: (StartKind | StartRequest)[];

const IMAGE = "assets/sketchbook/sb1/poster/board-1.png";

beforeEach(() => {
  localStorage.clear();
  setApiConnected(true);
  server = serveFolder({ boards: { main: [] }, screens: ["home"] });
  server.themes.Poster = { ...(server.themes.default as Theme), name: "Poster" };
  server.looks.Poster = LookSchema.parse({
    description: "Screen-printed park posters",
    images: [{ path: IMAGE, kind: "moodboard" }],
  });
  asked = [];
  designed = [];
  explored = [];
  useCanvas.setState({
    view: "boards",
    design: server.design as never,
    boards: server.boards as Record<string, Board>,
    currentBoardId: "main",
    themeName: "default",
    looks: null,
    lookFocus: null,
    wsConnected: true,
    agentProviders: [{ id: "codex", label: "Codex", status: "ready" } as never],
    agentSessions: [],
    agentActiveSessionId: null,
    askAgentAbout: async (text: string, card: AgentContextCard) => {
      asked.push({ text, card });
    },
    askAgentWith: async (text: string, card: AgentContextCard, start: unknown) => {
      designed.push({ text, card, start });
    },
    startSketchbook: async (start: StartKind | StartRequest) => {
      explored.push(start);
    },
  });
});

afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
  server.restore();
});

async function emptyBoard() {
  const view = await mount(<EmptyBoard board={{ id: "main", name: "Main" }} />);
  views.push(view);
  await settle(10);
}

const button = (label: string) =>
  $$("button").find((b) => text(b).trim() === label) as HTMLElement | undefined;

const way = async (name: string) => {
  await interact(() => ($(`[data-add-screen-way="${name}"]`) as HTMLElement).click());
  await settle(10);
};
const pickCodex = async () => {
  await interact(() => ($('[data-agent-choice="codex"]') as HTMLElement).click());
  await settle(10);
};

domSuite("adding a screen to a board", () => {
  test("the empty board offers an existing screen, a new one, or a sketchbook", async () => {
    await emptyBoard();
    expect($$("[data-empty-board-starts] button").map((b) => text(b).trim())).toEqual([
      "Existing screen",
      "New screen",
      "Sketchbook",
    ]);
  });

  test("with no screens yet there is no existing one to offer", async () => {
    useCanvas.setState({ design: { ...(server.design as object), screens: [] } as never });
    await emptyBoard();
    expect(button("Existing screen")).toBeUndefined();
  });

  test("an existing screen is added as a frame, said plainly", async () => {
    await emptyBoard();
    await interact(() => button("Existing screen")?.click());
    await settle(10);
    expect(text($("[data-add-screen]"))).toContain("already has");
    await interact(() => button("Add frame")?.click());
    await settle(10);
    expect(server.mutations.map((m) => m.op)).toEqual(["add_frame"]);
  });

  test("a new screen waits for what it should be, then starts the agent picked on it", async () => {
    await emptyBoard();
    await interact(() => button("New screen")?.click());
    await settle(10);
    expect(text($("[data-sketchbook-blocked]"))).toContain("Say what it should be");
    // With no app there is nothing to recreate: no choice of where to start.
    expect($("#sketchbook-page")).toBeNull();
    await interact(() => typeInto($("#add-screen-what") as HTMLTextAreaElement, "A pricing page"));
    await pickCodex();
    expect(designed).toEqual([
      {
        text: "Design this screen in the “Default” look: A pricing page",
        card: {
          kind: "look",
          ref: { boardId: "main", theme: "default" },
          label: "Design in Default",
        },
        start: expect.objectContaining({ provider: "codex" }),
      },
    ]);
    // Already on that look: the board is left as it is.
    expect(server.mutations).toEqual([]);
  });

  test("a board not opened yet keeps its own look, read from the board", async () => {
    (server.boards as Record<string, Board>).main = {
      ...(server.boards as Record<string, Board>).main,
      theme: "Poster",
    } as Board;
    useCanvas.setState({ boards: {} });
    await emptyBoard();
    await interact(() => button("New screen")?.click());
    await settle(20);
    expect(text($("#add-screen-look"))).toContain("Poster");
    await interact(() => typeInto($("#add-screen-what") as HTMLTextAreaElement, "A pricing page"));
    await pickCodex();
    expect(designed[0]?.text).toBe("Design this screen in the “Poster” look: A pricing page");
    expect(server.mutations).toEqual([]);
  });

  test("with an app, a new screen can recreate one of its pages, with the page on a card", async () => {
    server.sketchbookPages = {
      hasApp: true,
      pages: [
        {
          kind: "route",
          page: { label: "/pricing", route: "/pricing", file: "app/pricing/page.tsx" },
          detail: "app/pricing/page.tsx",
        },
        { kind: "screen", page: { label: "home", screenId: "home" } },
      ],
    };
    await emptyBoard();
    await interact(() => button("New screen")?.click());
    await settle(10);
    const from = $$("[data-add-screen] label")
      .find((l) => text(l).includes("A page of your app"))
      ?.querySelector("input");
    await interact(() => from?.click());
    await settle(10);
    // Only the app's pages are offered, not the canvas's screens.
    const select = $("#sketchbook-page") as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).not.toContain("home");
    await interact(() => {
      select.value = "0";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await pickCodex();
    expect(designed).toEqual([
      {
        text: "Port /pricing from the app onto this board, in the “Default” look.",
        card: {
          kind: "port",
          ref: { boardId: "main", route: "/pricing", file: "app/pricing/page.tsx" },
          label: "Port · /pricing",
        },
        start: expect.objectContaining({ provider: "codex" }),
      },
    ]);
  });

  test("without an app, a board's own screen can still be redesigned in a sketchbook", async () => {
    useCanvas.setState({
      boards: {
        main: {
          ...(server.boards as Record<string, Board>).main,
          frames: [{ id: "f1", screen: "home", x: 0, y: 0, w: 1280, h: 800 }],
        } as Board,
      },
    });
    await emptyBoard();
    await interact(() => button("Sketchbook")?.click());
    await settle(20);
    expect(
      $$("[data-add-screen-sketchbook] [data-sketchbook-flow]").map((el) =>
        el.getAttribute("data-sketchbook-flow"),
      ),
    ).toEqual(["page", "new", "capture", "look"]);
    expect(text($('[data-sketchbook-flow="page"]'))).toContain("“home”");
  });

  test("the sketchbook way lists the starts, and a page start opens on the board's page", async () => {
    useCanvas.setState({
      boards: {
        main: {
          ...(server.boards as Record<string, Board>).main,
          frames: [{ id: "f1", screen: "home", x: 0, y: 0, w: 1280, h: 800 }],
        } as Board,
      },
    });
    server.sketchbookPages = { hasApp: true, pages: [] };
    await emptyBoard();
    await interact(() => button("Sketchbook")?.click());
    await settle(10);
    expect(
      $$("[data-add-screen-sketchbook] [data-sketchbook-flow]").map((el) =>
        el.getAttribute("data-sketchbook-flow"),
      ),
    ).toEqual(["page", "new", "component", "capture", "look"]);
    await way("existing");
    await way("sketchbook");
    await interact(() => ($('[data-sketchbook-flow="page"]') as HTMLElement).click());
    await settle(10);
    expect(explored).toEqual([
      { kind: "page", board: "main", page: { label: "home", screenId: "home" } },
    ]);
  });
});

domSuite("an empty board on a Look", () => {
  test("leads with a first screen in that Look, asked of the sketchbook it came from", async () => {
    server.looks.Poster = LookSchema.parse({
      description: "Screen-printed park posters",
      images: [{ path: IMAGE, kind: "moodboard" }],
      origin: { sketchbook: "sb1", direction: "poster" },
    });
    useCanvas.setState({
      boards: {
        main: { ...(server.boards as Record<string, Board>).main, theme: "Poster" } as Board,
      },
    });
    await emptyBoard();
    await settle(20);
    expect($$("[data-empty-board-starts] button").map((b) => text(b).trim())).toEqual([
      "Design a first screen in Poster",
      "Existing screen",
      "New screen",
      "Sketchbook",
    ]);
    const design = button("Design a first screen in Poster") as HTMLButtonElement;
    await interact(() => design.click());
    await interact(() => design.click());
    await settle(10);
    expect(asked).toEqual([
      {
        text: "Design a new screen in the “Poster” look.",
        card: {
          kind: "look",
          ref: { boardId: "main", theme: "Poster", sketchbook: "sb1" },
          label: "Design in Poster",
        },
      },
    ]);
  });

  test("while the sketchbook's session is at work, the step stays spent", async () => {
    server.looks.Poster = LookSchema.parse({
      images: [{ path: IMAGE, kind: "moodboard" }],
      origin: { sketchbook: "sb1", direction: "poster" },
    });
    useCanvas.setState({
      boards: {
        main: { ...(server.boards as Record<string, Board>).main, theme: "Poster" } as Board,
      },
      sketchbooks: [{ id: "sb1", agentSession: "s1" } as never],
      agentSessions: [{ id: "s1", provider: "claude-code", state: "running" } as never],
    });
    await emptyBoard();
    await settle(20);
    const design = $("[data-design-in-look]") as HTMLButtonElement;
    expect(text(design).trim()).toBe("Your agent is designing it…");
    expect(design.disabled).toBe(true);
    useCanvas.setState({ sketchbooks: null, agentSessions: [] });
  });

  test("once the session that took the job stops with the board still empty, the step is offered again", async () => {
    server.looks.Poster = LookSchema.parse({
      images: [{ path: IMAGE, kind: "moodboard" }],
      origin: { sketchbook: "sb1", direction: "poster" },
    });
    useCanvas.setState({
      boards: {
        main: { ...(server.boards as Record<string, Board>).main, theme: "Poster" } as Board,
      },
      agentActiveSessionId: "s9",
      agentSessions: [{ id: "s9", provider: "codex", state: "idle" } as never],
    });
    await emptyBoard();
    await settle(20);
    const design = $("[data-design-in-look]") as HTMLButtonElement;
    await interact(() => design.click());
    await settle(10);
    expect(text(design).trim()).toBe("Your agent is designing it…");
    await interact(() =>
      useCanvas.setState({
        agentSessions: [{ id: "s9", provider: "codex", state: "running" } as never],
      }),
    );
    await interact(() =>
      useCanvas.setState({
        agentSessions: [{ id: "s9", provider: "codex", state: "idle" } as never],
      }),
    );
    await settle(10);
    expect(text(design).trim()).toBe("Design a first screen in Poster");
    expect(design.disabled).toBe(false);
    useCanvas.setState({ agentActiveSessionId: null, agentSessions: [] });
  });

  test("a board on the default theme offers no such step", async () => {
    await emptyBoard();
    expect(button("Design a first screen in Default")).toBeUndefined();
  });
});
