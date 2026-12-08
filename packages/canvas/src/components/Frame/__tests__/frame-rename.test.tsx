import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { Frame as FrameT } from "@velloo/schema";
import {
  $,
  $$,
  domSuite,
  interact,
  mount,
  press,
  settle,
  text,
  typeInto,
} from "../../../__tests__/dom.ts";
import { type FakeServer, screenFixture, serveFolder } from "../../../__tests__/fake-server.ts";

/**
 * Rename changes what the frame's header shows: the frame's own label when it
 * has one, else its screen's name — and, when the screen's file is gone and
 * the header falls back to its id, a label of the frame's own.
 */

mock.module("../../../toast.ts", () => ({
  pushToast: () => "toast",
  toastError: () => "toast",
}));

const { Frame } = await import("../../Frame.tsx");
const { useCanvas } = await import("../../../store.ts");
const { setApiConnected } = await import("../../../api/connection.ts");

let server: FakeServer;
const views: { unmount(): Promise<void> }[] = [];

async function place(over: Partial<FrameT>): Promise<void> {
  const frame = { id: "f1", screen: "home", x: 0, y: 0, w: 1440, h: 900, ...over } as FrameT;
  useCanvas.setState({
    boards: { main: { id: "main", name: "main", frames: [frame] } } as never,
  });
  views.push(
    await mount(
      <Frame boardId="main" frame={frame} frames={[frame]} presets={[]} sharedCount={0} />,
    ),
  );
}

const nameInput = () => $('input[aria-label="frame name"]') as HTMLInputElement | null;

/** Open the frame's menu, choose Rename, type a name and press Enter. */
async function renameFromMenu(name: string): Promise<void> {
  await interact(() => {
    const trigger = $('button[title="Frame actions"]') as HTMLElement;
    trigger.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    trigger.click();
  });
  await settle();
  const item = $$('[role="menuitem"]').find((el) => text(el) === "Rename");
  if (!item) throw new Error(`no Rename in the frame menu: ${$$('[role="menuitem"]').map(text)}`);
  await interact(() => item.click());
  await settle(50);
  const input = nameInput();
  expect(input).not.toBeNull();
  // The closing menu hands focus to the input, or Enter and Esc go nowhere.
  expect(document.activeElement).toBe(input);
  await interact(() => {
    typeInto(input as HTMLInputElement, name);
    press(input as HTMLInputElement, "Enter");
  });
  await settle();
}

beforeEach(() => {
  setApiConnected(true);
  server = serveFolder();
  useCanvas.setState({
    screens: { home: screenFixture("home") },
    design: null,
    currentBoardId: "main",
    currentScreenId: "home",
    screenVersion: 0,
    screenVersions: { home: 0 },
    themeVersion: 0,
    canvasZoom: 1,
    wsConnected: true,
    selection: null,
    hover: null,
    reveal: null,
    commentThreads: [],
    notes: [],
    annotations: [],
    frameInsets: {},
    nodeRects: {},
  });
});

afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
  server.restore();
});

domSuite("renaming a frame from its menu", () => {
  test("a frame without a label of its own renames its screen", async () => {
    await place({});
    await renameFromMenu("Checkout");
    expect(server.mutations).toEqual([
      { op: "update_screen", args: { screenId: "home", patch: { name: "Checkout" } } },
    ]);
    // Shown at once, not after the round trip.
    expect(text($("span.font-medium"))).toBe("Checkout");
  });

  test("a frame with a label renames the label, not the screen it shares", async () => {
    await place({ label: "Desktop" });
    await renameFromMenu("Wide");
    expect(server.mutations).toEqual([
      {
        op: "update_frame",
        args: { boardId: "main", patches: [{ frameId: "f1", patch: { label: "Wide" } }] },
      },
    ]);
  });

  test("a frame whose screen is gone gets a label instead", async () => {
    useCanvas.setState({ screens: {} });
    await place({ screen: "deleted" });
    await renameFromMenu("Old page");
    expect(server.mutations.map(({ op }) => op)).toEqual(["update_frame"]);
  });
});
