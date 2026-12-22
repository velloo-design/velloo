import { expect, mock, test } from "bun:test";
import { $$, domSuite, interact, mount, text } from "./dom.ts";

const { SketchbookChatDialog } = await import("../components/Sketchbook/SketchbookChatDialog.tsx");

domSuite("Continue in chat", () => {
  test("offers a user-initiated draft and reveals local agent choices only on request", async () => {
    const request = mock(() => ({ accepted: true }));
    Object.defineProperty(document, "oai", {
      configurable: true,
      value: { annotation: { request } },
    });
    const prompt = "Propose two directions. Velloo sketchbook abc.";
    const start = mock(() => {});
    const view = await mount(
      <SketchbookChatDialog
        prompt={prompt}
        unconfirmed={false}
        waiting={false}
        cancel={() => {}}
        finish={async () => {}}
        agentChoices={
          <button type="button" onClick={start}>
            Start Codex
          </button>
        }
      />,
    );
    const button = (label: string) => $$("button").find((item) => text(item) === label);
    try {
      expect(button("Copy request")).toBeDefined();
      expect(button("Start Codex")).toBeUndefined();
      expect(request).not.toHaveBeenCalled();
      await interact(() => button("Open chat draft")?.click());
      expect(request).toHaveBeenCalledWith(expect.any(HTMLElement), {
        initialComment: prompt,
        omitScreenshot: true,
      });
      expect(start).not.toHaveBeenCalled();
      await interact(() => button("Use Agent tab")?.click());
      expect(button("Start Codex")).toBeDefined();
      expect(start).not.toHaveBeenCalled();
      await interact(() => button("Start Codex")?.click());
      expect(start).toHaveBeenCalledTimes(1);
    } finally {
      Reflect.deleteProperty(document, "oai");
      await view.unmount();
    }
  });

  test("closing after manually copying the selected fallback completes the handoff", async () => {
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: mock(async () => {
          throw new Error("Clipboard permission denied");
        }),
      },
    });
    const cancel = mock(() => {});
    const finish = mock(async () => {});
    const prompt = "You decide from here. Velloo sketchbook abc.";
    const view = await mount(
      <SketchbookChatDialog
        prompt={prompt}
        unconfirmed={false}
        waiting={false}
        cancel={cancel}
        finish={finish}
        agentChoices={null}
      />,
    );
    try {
      await interact(() =>
        $$("button")
          .find((item) => text(item) === "Copy request")
          ?.click(),
      );
      const field = document.querySelector('textarea[aria-label="Sketchbook request"]');
      expect(field).toBeInstanceOf(HTMLTextAreaElement);
      if (!(field instanceof HTMLTextAreaElement)) throw new Error("No request field");
      expect(field.selectionStart).toBe(0);
      expect(field.selectionEnd).toBe(prompt.length);
      await interact(() => {
        field.dispatchEvent(new Event("copy", { bubbles: true }));
      });
      await interact(() =>
        $$("button")
          .find((item) => text(item) === "Close")
          ?.click(),
      );
      expect(finish).toHaveBeenCalledTimes(1);
      expect(cancel).not.toHaveBeenCalled();
    } finally {
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
      await view.unmount();
    }
  });
});
