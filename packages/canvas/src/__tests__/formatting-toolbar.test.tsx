import { expect, test } from "bun:test";
import { $, $$, domSuite, interact, mount, settle } from "./dom.ts";

/**
 * The formatting toolbar is one tab stop: the arrow keys walk its buttons,
 * Home and End jump to the ends, Escape hands focus back to the text, and
 * Alt+F10 — the usual key for an editor's toolbar — reaches it from the text,
 * since it is portalled out of the tab order.
 */

domSuite("formatting toolbar", () => {
  test("roving tabindex, arrows, Home/End, Escape and Alt+F10", async () => {
    const { RichMarkdownEditor } = await import("../components/RichMarkdownEditor.tsx");
    const mounted = await mount(
      <RichMarkdownEditor value="hello world" onChange={() => {}} ariaLabel="Note" />,
    );
    const editor = $("[data-rich-editor]") as HTMLElement;
    await interact(() => {
      editor.focus();
      const range = document.createRange();
      range.selectNodeContents(editor);
      const selection = document.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await settle();
    expect($('[role="toolbar"]')).not.toBeNull();
    const buttons = $$('[role="toolbar"] button');
    const tabStops = () => $$('[role="toolbar"] button').map((b) => b.tabIndex);
    expect(tabStops()).toEqual([0, -1, -1, -1, -1, -1]);

    const key = (target: Element | undefined, init: KeyboardEventInit) =>
      interact(() => {
        target?.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
      });

    await key(editor, { key: "F10", altKey: true });
    expect(document.activeElement).toBe(buttons[0] ?? null);

    await key(buttons[0], { key: "ArrowRight" });
    expect(document.activeElement).toBe(buttons[1] ?? null);
    expect(tabStops()).toEqual([-1, 0, -1, -1, -1, -1]);

    await key(buttons[1], { key: "ArrowLeft" });
    await key(buttons[0], { key: "ArrowLeft" });
    expect(document.activeElement).toBe(buttons[5] ?? null);

    await key(buttons[5], { key: "Home" });
    expect(document.activeElement).toBe(buttons[0] ?? null);
    await key(buttons[0], { key: "End" });
    expect(document.activeElement).toBe(buttons[5] ?? null);

    await key(buttons[5], { key: "Escape" });
    expect(document.activeElement).toBe(editor);
    await settle(20);
    await mounted.unmount();
  });

  test("tabbing out of the toolbar ends the edit, as leaving the text does", async () => {
    const { RichMarkdownEditor } = await import("../components/RichMarkdownEditor.tsx");
    let blurs = 0;
    const mounted = await mount(
      <div>
        <RichMarkdownEditor
          value="hello world"
          onChange={() => {}}
          onBlur={() => {
            blurs += 1;
          }}
          ariaLabel="Note"
        />
        <button type="button" data-after>
          after
        </button>
      </div>,
    );
    const editor = $("[data-rich-editor]") as HTMLElement;
    await interact(() => {
      editor.focus();
      const range = document.createRange();
      range.selectNodeContents(editor);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await settle();
    await interact(() => {
      editor.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "F10", altKey: true }),
      );
    });
    const bold = $$('[role="toolbar"] button')[0];
    expect(document.activeElement).toBe(bold ?? null);

    // Moving between the toolbar's own buttons is not leaving.
    await interact(() => {
      bold?.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" }));
    });
    await settle(40);
    expect(blurs).toBe(0);

    await interact(() => ($("[data-after]") as HTMLElement).focus());
    await settle(40);
    expect(blurs).toBe(1);
    expect($('[role="toolbar"]')).toBeNull();
    await mounted.unmount();
  });
});
