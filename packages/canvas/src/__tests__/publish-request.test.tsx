import { afterAll, afterEach, expect, test } from "bun:test";
import type { AgentPublishRequest } from "../api/publish.ts";
import { $, domSuite, interact, type Mounted, mount, settle, text } from "./dom.ts";
import { serveFolder } from "./fake-server.ts";

/**
 * An agent can ask for a publish, never make one: the dialog opens filled in,
 * and only the button in it uploads anything.
 */

const server = serveFolder({ boards: { main: ["home"], checkout: ["cart"] } });
afterAll(() => server.restore());

const { PublishDialog } = await import("../components/PublishDialog.tsx");
const { useCanvas } = await import("../store.ts");

const asked = (over: Partial<AgentPublishRequest> = {}): AgentPublishRequest => ({
  id: "r1",
  boards: [{ id: "checkout", name: "Checkout" }],
  title: "Checkout for review",
  requestedAt: "2030-01-01T00:00:00.000Z",
  outcome: { state: "waiting" },
  ...over,
});

const views: Mounted[] = [];
afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
  useCanvas.setState({
    publishOpen: false,
    publishScope: null,
    publishRequest: null,
    signInPrompt: null,
    authStatus: null,
    design: null,
  });
  server.publishRequest = null;
  server.publishAccess = "ready";
  server.publishRequests.length = 0;
});

const button = (label: string) =>
  [...document.querySelectorAll("button")].find((each) => text(each).trim() === label);

async function arrive(request: AgentPublishRequest) {
  server.publishRequest = request;
  useCanvas.setState({
    design: server.design as never,
    authStatus: {
      loggedIn: true,
      verified: true,
      login: { state: "idle" },
      freePlan: { shareLinks: 4, storageBytes: 512 * 1024 * 1024 },
      account: { email: "dev@example.com", tier: "team" },
    },
  });
  views.push(await mount(<PublishDialog />));
  await interact(() => useCanvas.getState().loadPublishRequest());
  await settle(20);
}

domSuite("a publish an agent asked for", () => {
  test("opens the dialog filled in, and sends nothing", async () => {
    await arrive(asked());
    expect(($("#publish-title") as HTMLInputElement | null)?.value).toBe("Checkout for review");
    expect($("#publish-board-checkout")?.getAttribute("aria-checked")).toBe("true");
    expect($("#publish-board-main")?.getAttribute("aria-checked")).toBe("false");
    expect(text(document.body)).toContain("Your agent asked to publish “Checkout”.");
    expect(server.publishRequests).toEqual([]);
  });

  test("the person's click publishes it, naming the request", async () => {
    await arrive(asked());
    await interact(() => button("Publish")?.click());
    await settle(20);
    expect(server.publishRequests).toHaveLength(1);
    expect(server.publishRequests[0]).toMatchObject({ boardIds: ["checkout"], requestId: "r1" });
  });

  test("closing the dialog declines it", async () => {
    await arrive(asked());
    await interact(() => useCanvas.getState().setPublishOpen(false));
    await settle(20);
    expect(server.publishRequest?.outcome.state).toBe("dismissed");
  });

  test("an answered request doesn't open anything on a reload", async () => {
    await arrive(asked({ outcome: { state: "published" } }));
    expect(useCanvas.getState().publishOpen).toBe(false);
  });

  test("it doesn't take over a dialog the person opened", async () => {
    useCanvas.setState({ publishOpen: true });
    await arrive(asked());
    expect(useCanvas.getState().publishRequest).toBeNull();
    expect(server.publishRequest?.outcome.state).toBe("waiting");
  });

  test("a sign-in on the way comes back to it; abandoning the sign-in declines it", async () => {
    server.publishAccess = "signed-out";
    await arrive(asked());
    expect(text(document.body)).toContain("4 live share links and 512 MB of storage");
    const signIn = async () => {
      await interact(() => button("Sign in or create an account…")?.click());
      await settle(20);
    };
    await signIn();
    expect(useCanvas.getState().signInPrompt).not.toBeNull();
    expect(server.publishRequest?.outcome.state).toBe("waiting");

    await interact(() => {
      useCanvas.getState().closeSignIn();
      useCanvas.getState().resumePublishRequest(true);
    });
    await settle(20);
    expect(useCanvas.getState().publishOpen).toBe(true);

    await signIn();
    await interact(() => useCanvas.getState().resumePublishRequest(false));
    await settle(20);
    expect(server.publishRequest?.outcome.state).toBe("dismissed");
  });
});
