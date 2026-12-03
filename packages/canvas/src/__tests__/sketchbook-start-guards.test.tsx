import { afterEach, expect, mock, test } from "bun:test";
import type { AgentProviderInfo } from "@velloo/protocol/agent";
import { $, domSuite, interact, mount, settle } from "./dom.ts";

/**
 * A pick on the start page starts a sketchbook and an agent: once, however
 * fast the click. And a page dropdown that shows a page has picked it.
 */

mock.module("../toast.ts", () => ({ pushToast: () => "toast", toastError: () => "toast" }));

const { AgentChoices } = await import("../components/Sketchbook/AgentChoices.tsx");
const { PageChooser } = await import("../components/PageChooser.tsx");
const { useCanvas } = await import("../store.ts");

const views: { unmount(): Promise<void> }[] = [];
afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
});

domSuite("sketchbook start guards", () => {
  test("a double-click on an agent starts one sketchbook", async () => {
    useCanvas.setState({
      agentProviders: [
        { id: "opencode", label: "OpenCode", status: "ready" } as unknown as AgentProviderInfo,
      ],
      agentSessions: [],
      agentActiveSessionId: null,
    });
    let picks = 0;
    let finish = () => {};
    views.push(
      await mount(
        <AgentChoices
          prompt="Start a sketchbook"
          onPick={async () => {
            picks++;
            await new Promise<void>((r) => {
              finish = r;
            });
          }}
        />,
      ),
    );
    await settle(10);
    const choice = $('[data-agent-choice="opencode"]') as HTMLButtonElement;
    await interact(() => choice.click());
    await interact(() => choice.click());
    expect(picks).toBe(1);
    expect(choice.disabled).toBe(true);
    finish();
    await settle(10);
    expect(choice.disabled).toBe(false);
  });

  test("a page dropdown with nothing picked says so instead of showing the first page", async () => {
    views.push(
      await mount(
        <PageChooser
          id="page"
          options={[
            { value: "a", label: "/about" },
            { value: "b", label: "/pricing" },
          ]}
          value={null}
          onValue={() => {}}
          mode="pick"
          onMode={() => {}}
          typed=""
          onTyped={() => {}}
          typedPlaceholder="/pricing"
        />,
      ),
    );
    const select = $("select#page") as HTMLSelectElement;
    expect(select.selectedOptions[0]?.textContent).toBe("Choose a page…");
  });
});
