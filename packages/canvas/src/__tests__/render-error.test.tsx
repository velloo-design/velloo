import { expect, test } from "bun:test";
import type { Screen } from "@velloo/schema";
import { domSuite, mount } from "./dom.ts";
import { serveFolder } from "./fake-server.ts";

/**
 * How the tree pane finds out that the frame beside it is an error page: the
 * error document answers the frame's handshake with its headline (the canvas
 * can't read it — it is on the render origin), and the store keeps it per
 * screen for the tree to show.
 */

const { useCanvas } = await import("../store.ts");
const { ScreenTreeSection } = await import("../components/BoardsSidebar/ScreenTreeSection.tsx");

const screen: Screen = {
  id: "home",
  name: "Home",
  tree: { $ref: "Box", children: [{ $ref: "Text", props: { children: "hello" } }] },
} as Screen;

domSuite("a screen that didn't render", () => {
  /**
   * The rows stay: the fix is usually to delete or re-point the node the tree
   * is showing, and the tree is where that is done. What they can no longer do
   * is locate anything, which is what the banner is there to say.
   */
  test("the tree pane says so, above the rows rather than instead of them", async () => {
    const server = serveFolder();
    useCanvas.setState({
      wsConnected: true,
      components: [],
      screens: { home: screen },
      renderErrors: { home: "This screen didn't render" },
      treeCollapsed: false,
      snippetFocus: null,
    } as never);

    const view = await mount(
      <ScreenTreeSection screens={[]} currentBoardId={null} currentScreenId="home" />,
    );

    expect(view.host.querySelector('[role="alert"]')?.textContent).toContain(
      "This screen didn't render",
    );
    expect(view.host.querySelectorAll("[data-locate-node]").length).toBeGreaterThan(0);

    await view.unmount();
    server.restore();
  });

  test("no banner when the screen drew", async () => {
    const server = serveFolder();
    useCanvas.setState({
      wsConnected: true,
      components: [],
      screens: { home: screen },
      renderErrors: {},
      treeCollapsed: false,
      snippetFocus: null,
    } as never);

    const view = await mount(
      <ScreenTreeSection screens={[]} currentBoardId={null} currentScreenId="home" />,
    );
    expect(view.host.querySelector('[role="alert"]')).toBeNull();

    await view.unmount();
    server.restore();
  });
});
