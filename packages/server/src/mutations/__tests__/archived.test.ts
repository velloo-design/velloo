import { describe, expect, test } from "bun:test";
import type { Result } from "@velloo/result";
import { withActor } from "../../activity.ts";
import { designBoard, designScreen, testContext } from "../../testing/design-folder.ts";
import {
  addFrame,
  addNote,
  type MutationError,
  removeBoard,
  removeNode,
  updateBoard,
  updateFrames,
} from "../index.ts";

const ARCHIVED = "2026-11-01T00:00:00.000Z";
const asAgent = <T>(fn: () => Promise<T>) => withActor({ source: "mcp" }, fn);

async function folder() {
  return testContext({
    label: "archived-writes",
    screens: {
      filed: designScreen("filed"),
      shared: designScreen("shared"),
      spare: designScreen("spare"),
    },
    boards: {
      old: designBoard("old", ["filed", "shared"], { name: "Old ideas", archivedAt: ARCHIVED }),
      live: designBoard("live", ["shared"]),
    },
  });
}

describe("an agent and an archived board", () => {
  test("may not change the board, and is told how to bring it back", async () => {
    const { ctx } = await folder();
    const writes: (() => Promise<Result<unknown, MutationError>>)[] = [
      () => addFrame(ctx, { boardId: "old", screenId: "spare", w: 400, h: 300 }),
      () =>
        updateFrames(ctx, {
          boardId: "old",
          patches: [{ frameId: "frame-filed", patch: { w: 800 } }],
        }),
      () => addNote(ctx, { boardId: "old", body: "hi" }),
      () => updateBoard(ctx, { boardId: "old", patch: { name: "Renamed" } }),
      () => removeBoard(ctx, { boardId: "old" }),
    ];
    for (const write of writes) {
      const result = await asAgent(write);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatchObject({ kind: "BoardArchived", boardId: "old" });
        expect((result.error as { hint: string }).hint).toContain("archived: false");
      }
    }
    expect(ctx.folder.boards.get("old")?.name).toBe("Old ideas");
  });

  test("may not change a screen only archived boards show", async () => {
    const { ctx } = await folder();
    const refused = await asAgent(() => removeNode(ctx, { screenId: "filed", path: [0] }));
    expect(refused.ok ? null : refused.error.kind).toBe("BoardArchived");
    // A screen a live board also shows is still the agent's to change.
    const shared = await asAgent(() =>
      updateFrames(ctx, {
        boardId: "live",
        patches: [{ frameId: "frame-shared", patch: { w: 900 } }],
      }),
    );
    expect(shared.ok).toBe(true);
  });

  test("may bring the board back, and the person may still edit it", async () => {
    const { ctx } = await folder();
    const byPerson = await withActor({ source: "canvas" }, () =>
      updateBoard(ctx, { boardId: "old", patch: { name: "Kept" } }),
    );
    expect(byPerson.ok).toBe(true);
    const unarchived = await asAgent(() =>
      updateBoard(ctx, { boardId: "old", patch: { archived: false } }),
    );
    expect(unarchived.ok).toBe(true);
    const renamed = await asAgent(() =>
      updateBoard(ctx, { boardId: "old", patch: { name: "Back" } }),
    );
    expect(renamed.ok).toBe(true);
  });
});
