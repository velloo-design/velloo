import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { domSuite, interact, mount } from "../../../__tests__/dom.ts";
import { type FakeServer, serveFolder } from "../../../__tests__/fake-server.ts";

/**
 * A frame's Remove and Move to a new board open the board's one dialog: a
 * board of hundreds of frames used to mount two closed dialogs in each. What
 * matters is that the dialog still acts on the frame whose menu asked.
 */

mock.module("../../../toast.ts", () => ({
  pushToast: () => "toast",
  toastError: () => "toast",
}));

const { FrameDialogs, openFrameDialog } = await import("../FrameDialogs.tsx");

let server: FakeServer;
const views: { unmount(): Promise<void> }[] = [];

beforeEach(() => {
  server = serveFolder();
});

afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
  server.restore();
});

const button = (name: string) =>
  [...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);

domSuite("frame dialogs", () => {
  test("Remove acts on the frame that asked, once confirmed", async () => {
    views.push(await mount(<FrameDialogs />));
    await interact(() =>
      openFrameDialog({ kind: "remove", boardId: "main", frameId: "f2", label: "Pricing" }),
    );
    expect(document.body.textContent).toContain('Remove this placement of "Pricing"');
    await interact(() => button("Remove")?.click());
    expect(server.mutations).toEqual([
      { op: "remove_frame", args: { boardId: "main", frameId: "f2" } },
    ]);
    expect(document.body.textContent).not.toContain("Remove this placement");
  });

  test("moving to a new board starts from the frame's name and moves that frame", async () => {
    server.replies.add_board = { boardId: "launch" };
    views.push(await mount(<FrameDialogs />));
    await interact(() =>
      openFrameDialog({
        kind: "move-to-new-board",
        boardId: "main",
        frameId: "f3",
        label: "Launch page",
      }),
    );
    const input = document.body.querySelector<HTMLInputElement>('input[aria-label="Board name"]');
    expect(input?.value).toBe("Launch page");
    await interact(() => button("Create and move")?.click());
    expect(server.mutations.map((m) => m.op)).toEqual(["add_board", "move_frame"]);
    expect(server.mutations[1]?.args).toEqual({
      boardId: "main",
      frameId: "f3",
      toBoardId: "launch",
    });
  });

  test("a dialog left open when the board goes away does not come back with it", async () => {
    const first = await mount(<FrameDialogs />);
    await interact(() =>
      openFrameDialog({ kind: "remove", boardId: "main", frameId: "f2", label: "Pricing" }),
    );
    expect(document.body.textContent).toContain('Remove this placement of "Pricing"');
    await first.unmount();
    views.push(await mount(<FrameDialogs />));
    expect(document.body.textContent).not.toContain("Remove this placement");
  });
});
