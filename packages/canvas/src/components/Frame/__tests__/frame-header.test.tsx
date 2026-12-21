import { expect, mock, test } from "bun:test";
import type { FrameScheme } from "@velloo/schema";
import { domSuite, interact, mount, press, typeInto } from "../../../__tests__/dom.ts";

/**
 * The header counter-scales against the board zoom, so its layout box is
 * `frame width × zoom` — a 390px mobile frame gets 39px of chrome at 10%. The
 * fixed parts (grip, two size inputs, badges, menu) don't shrink, so below a
 * couple of hundred pixels the row used to spill sideways across whatever
 * frame sat to the right of it: at low zoom a board read as a row of giant
 * "390 × 2000" numbers with the frames buried underneath.
 */

mock.module("../../../toast.ts", () => ({
  pushToast: () => "toast",
  toastError: () => "toast",
}));

const { FrameHeader, isCompactChrome } = await import("../FrameHeader.tsx");
const { FrameViewportPresets } = await import("../FrameViewportPresets.tsx");

const noop = () => {};

function header(
  chromeWidth: number,
  scheme?: FrameScheme,
  fit?: boolean,
  sketchbook?: React.ComponentProps<typeof FrameHeader>["sketchbook"],
  onRename: (name: string) => Promise<boolean> = async () => true,
) {
  return (
    <FrameHeader
      label="Baseline — today"
      w={390}
      h={2000}
      sharedCount={3}
      library="mui"
      presets={[]}
      canvasDefault="light"
      scheme={scheme}
      fit={fit}
      compact={isCompactChrome(chromeWidth, 1)}
      onPointerDownGrip={noop}
      onRemove={noop}
      onExport={noop}
      onResize={noop}
      onPreview={noop}
      onAddSibling={noop}
      onSchemeChange={noop}
      onFitChange={noop}
      onRename={onRename}
      moveTargets={[]}
      onMoveToBoard={noop}
      onMoveToNewBoard={noop}
      sketchbook={sketchbook}
    />
  );
}

const sizeInput = (host: HTMLElement) => host.querySelector('input[aria-label="frame width"]');
const badges = (host: HTMLElement) =>
  host.querySelectorAll('[title*="renders against library"], [title*="share this screen"]');
const schemeBadge = (host: HTMLElement) => host.querySelector('[title^="Pinned to"]');
const fitBadge = (host: HTMLElement) => host.querySelector('[aria-label="height fits content"]');

domSuite("the frame header", () => {
  test("shows the size inputs and badges when the frame is wide on screen", async () => {
    const { host, unmount } = await mount(header(390));

    expect(sizeInput(host)).not.toBeNull();
    expect(badges(host).length).toBe(2);
    await unmount();
  });

  test("sheds everything but the name and the actions menu when zoomed out", async () => {
    const { host, unmount } = await mount(header(64));

    expect(sizeInput(host)).toBeNull();
    expect(badges(host).length).toBe(0);
    expect(host.textContent).toContain("Baseline — today");
    expect(host.querySelector('button[title="Frame actions"]')).not.toBeNull();
    await unmount();
  });

  /**
   * A pinned frame is otherwise indistinguishable from one following the
   * canvas — you'd have to open its menu, or notice it didn't move when the
   * canvas default flipped.
   */
  test("badges the pinned colour scheme, and only when one is pinned", async () => {
    const view = await mount(header(390));
    expect(schemeBadge(view.host)).toBeNull();

    await view.render(header(390, "dark"));
    expect(schemeBadge(view.host)?.getAttribute("aria-label")).toBe("pinned to dark");

    await view.render(header(390, "light"));
    expect(schemeBadge(view.host)?.getAttribute("aria-label")).toBe("pinned to light");
    await view.unmount();
  });

  test("drops the scheme badge with the rest when zoomed out", async () => {
    const { host, unmount } = await mount(header(64, "dark"));

    expect(schemeBadge(host)).toBeNull();
    expect(host.textContent).toContain("Baseline — today");
    await unmount();
  });

  /**
   * A frame that follows its screen looks like any other until its height
   * changes by itself — the badge is what says the number beside it is not
   * one somebody typed.
   */
  test("badges a height that follows the screen, and only then", async () => {
    const view = await mount(header(390));
    expect(fitBadge(view.host)).toBeNull();

    await view.render(header(390, undefined, true));
    expect(fitBadge(view.host)?.getAttribute("title")).toContain("Height follows");
    // The height stays an input: typing one is how following stops.
    expect(view.host.querySelector('input[aria-label="frame height"]')).not.toBeNull();

    await view.render(header(64, undefined, true));
    expect(fitBadge(view.host)).toBeNull();
    await view.unmount();
  });

  /**
   * The label truncates rather than pushing the menu out of the frame, so the
   * row can't grow past the width it was given whatever the screen is called.
   */
  test("truncates the name instead of widening the row", async () => {
    const { host, unmount } = await mount(header(64));

    const label = host.querySelector("span.font-medium") as HTMLElement;
    expect(label.className).toContain("truncate");
    expect(label.getAttribute("title")).toBe("Baseline — today");
    expect((host.firstElementChild as HTMLElement).className).toContain("overflow-hidden");
    await unmount();
  });

  test("a frame that follows its screen is on a preset by its width alone", async () => {
    const presets = [
      { name: "Mobile", w: 390, h: 844 },
      { name: "Desktop", w: 1440, h: 900 },
    ];
    const frame = { id: "f", screen: "s", x: 0, y: 0, w: 1440, h: 2310 };
    const active = (host: HTMLElement) =>
      [...host.querySelectorAll("button")]
        .filter((button) => button.className.includes("border-primary"))
        .map((button) => button.textContent);

    const view = await mount(
      <FrameViewportPresets frame={frame} presets={presets} onPick={noop} />,
    );
    expect(active(view.host)).toEqual([]);
    await view.render(
      <FrameViewportPresets frame={{ ...frame, fit: "content" }} presets={presets} onPick={noop} />,
    );
    expect(active(view.host)).toEqual(["Desktop"]);
    await view.unmount();
  });

  test("a screen whose image was redrawn says so, and recomposes from the badge", async () => {
    const recompose = mock(() => {});
    const inspiration = {
      screen: "home",
      sketchbook: "sb1",
      name: "Pricing",
      direction: "poster",
      directionTitle: "Park poster",
      image: "assets/sketchbook/sb1/poster/mock-1.png",
      at: "2026-11-13T00:00:00Z",
      stale: true,
      newer: "assets/sketchbook/sb1/poster/mock-2.png",
    };
    const actions = {
      inspiration,
      onRecompose: recompose,
      onRestyle: undefined,
      onRedesign: noop,
    };
    const { host, unmount, render } = await mount(header(390, undefined, false, actions));
    const badge = host.querySelector("[data-stale-screen]") as HTMLButtonElement;
    expect(badge.getAttribute("title")).toContain("Park poster");
    await interact(() => badge.click());
    expect(recompose).toHaveBeenCalledTimes(1);
    await render(
      header(390, undefined, false, { ...actions, inspiration: { ...inspiration, stale: false } }),
    );
    expect(host.querySelector("[data-stale-screen]")).toBeNull();
    await unmount();
  });

  // The rename fails here, so the name shown while it was in flight goes back.
  test("renames in place: Enter commits a new name, Esc keeps the old one", async () => {
    const rename = mock(async (_name: string) => false);
    const { host, unmount } = await mount(header(390, undefined, false, undefined, rename));
    const nameInput = () => host.querySelector<HTMLInputElement>('input[aria-label="frame name"]');
    const label = () => host.querySelector("span.font-medium") as HTMLElement;

    await interact(() => {
      label().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(nameInput()?.value).toBe("Baseline — today");
    await interact(() => {
      typeInto(nameInput() as HTMLInputElement, "  Checkout  ");
      press(nameInput() as HTMLInputElement, "Enter");
    });
    expect(rename).toHaveBeenCalledWith("Checkout");
    expect(nameInput()).toBeNull();

    await interact(() => {
      label().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await interact(() => {
      typeInto(nameInput() as HTMLInputElement, "Something else");
      press(nameInput() as HTMLInputElement, "Escape");
    });
    expect(rename).toHaveBeenCalledTimes(1);
    expect(nameInput()).toBeNull();
    expect(label().textContent).toBe("Baseline — today");
    await unmount();
  });
});
