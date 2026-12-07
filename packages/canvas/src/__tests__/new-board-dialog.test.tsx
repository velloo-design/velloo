import { afterEach, expect, mock, test } from "bun:test";
import { $, $$, domSuite, interact, mount, settle, text, typeInto } from "./dom.ts";

/** A new board asks how it starts once: empty, named, or a sketchbook start that makes no board. */

mock.module("../api/sketchbook.ts", () => ({
  sketchbook: { pages: async () => ({ pages: [], hasApp: true }) },
  proposalSpecimenSrc: () => "",
}));

const { NewBoardDialog } = await import("../components/NewBoardDialog.tsx");

const views: { unmount(): Promise<void> }[] = [];
afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
});

const button = (label: string) =>
  $$("button").find((b) => text(b).trim() === label) as HTMLElement | undefined;
const card = (label: string) =>
  $$("[data-new-board] label")
    .find((l) => text(l).includes(label))
    ?.querySelector("input") as HTMLElement | undefined;

async function open() {
  const created: string[] = [];
  const started: string[] = [];
  views.push(
    await mount(
      <NewBoardDialog
        open
        maxLength={80}
        onCreate={(name) => created.push(name)}
        onSketchbook={(kind) => started.push(kind)}
        onCancel={() => {}}
      />,
    ),
  );
  await settle(10);
  return { created, started };
}

domSuite("the new-board dialog", () => {
  test("an empty board is the default, and is created by its name", async () => {
    const { created, started } = await open();
    expect($$("[data-new-board] fieldset label").map((l) => text(l))).toEqual([
      expect.stringContaining("An empty board"),
      expect.stringContaining("Redesign a page"),
      expect.stringContaining("Design something new"),
      expect.stringContaining("Redesign a component"),
      expect.stringContaining("Capture a page"),
      expect.stringContaining("Explore palettes & type"),
    ]);
    await interact(() => typeInto($("#new-board-name") as HTMLInputElement, "Checkout"));
    await interact(() => button("Create")?.click());
    expect(created).toEqual(["Checkout"]);
    expect(started).toEqual([]);
  });

  test("a sketchbook start asks no name and creates no board", async () => {
    const { created, started } = await open();
    await interact(() => card("Redesign a component")?.click());
    expect($("#new-board-name")).toBeNull();
    expect(text($("[data-new-board]"))).toContain("The sketchbook makes its boards");
    await interact(() => button("Continue in the sketchbook")?.click());
    expect(started).toEqual(["component"]);
    expect(created).toEqual([]);
  });
});
