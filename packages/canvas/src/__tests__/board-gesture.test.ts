import { describe, expect, test } from "bun:test";
import { boardGesturing, noteBoardGesture, onBoardGesture } from "../board-gesture.ts";
import { frameHighlight } from "../components/Frame/useChannelSync.ts";

const settle = () => new Promise((resolve) => setTimeout(resolve, 220));

describe("board gesture", () => {
  test("a run of wheel ticks is one gesture: told once when it starts, once when it settles", async () => {
    const seen: boolean[] = [];
    const off = onBoardGesture((active) => seen.push(active));
    try {
      for (let i = 0; i < 10; i++) noteBoardGesture();
      expect(boardGesturing()).toBe(true);
      expect(seen).toEqual([true]);
      await settle();
      expect(boardGesturing()).toBe(false);
      expect(seen).toEqual([true, false]);
    } finally {
      off();
    }
  });

  test("a tick inside the quiet window keeps the gesture going", async () => {
    const seen: boolean[] = [];
    const off = onBoardGesture((active) => seen.push(active));
    try {
      // Gaps far inside the quiet window, so a busy test run can't stretch one past it.
      for (let i = 0; i < 4; i++) {
        noteBoardGesture();
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(boardGesturing()).toBe(true);
      expect(seen).toEqual([true]);
      await settle();
      expect(seen).toEqual([true, false]);
    } finally {
      off();
    }
  });
});

describe("frameHighlight", () => {
  test("a frame marks a node on its own screen, and nothing for another screen", () => {
    expect(frameHighlight({ screenId: "home", path: "0.1" }, null, "home")).toBe("screen:0.1");
    expect(frameHighlight({ screenId: "about", path: "0.1" }, null, "home")).toBeNull();
    expect(frameHighlight(null, null, "home")).toBeNull();
  });

  test("a definition path in the focused snippet marks its instances in every frame", () => {
    const target = { screenId: "snippet:card", path: "0" };
    expect(frameHighlight(target, "card", "home")).toBe("snippet:0");
    expect(frameHighlight(target, null, "home")).toBeNull();
  });

  test("equal targets give equal answers, so a frame not involved never re-renders", () => {
    const a = frameHighlight({ screenId: "about", path: "0" }, null, "home");
    const b = frameHighlight({ screenId: "pricing", path: "3" }, null, "home");
    expect(a).toBe(b);
  });
});
