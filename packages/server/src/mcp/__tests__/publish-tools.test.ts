import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import type { WatchEvent } from "@velloo/protocol";
import {
  boardLimitReached,
  type CanvasAuth,
  type CanvasAuthStatus,
  type CanvasPublish,
  type CanvasPublishResult,
  componentsNotRendered,
} from "../../cloud.ts";
import type { MutationContext } from "../../mutations/index.ts";
import { PublishRequests } from "../../publish-request.ts";
import { PublishRunner } from "../../publish-run.ts";
import { createPublishRouter } from "../../routes/publish.ts";
import { registerGuideResources } from "../resources.ts";
import { registerPublishTools } from "../tools/publish.ts";

/**
 * An agent asks, a person publishes. These drive both halves — the tools an
 * agent calls and the routes the dialog calls — against one request.
 */

const CANVAS = "http://127.0.0.1:7395";
const FREE_PLAN = { shareLinks: 4, storageBytes: 512 * 1024 * 1024, linkDays: 45 };

const board = (id: string, name: string, extra: object = {}) =>
  [id, { id, name, frames: [{ id: `f-${id}`, screen: "home" }], ...extra }] as const;

const ctx = {
  folder: {
    root: "/nowhere",
    boards: new Map([
      board("main", "Main"),
      board("checkout", "Checkout"),
      board("old", "Old", { archivedAt: "2030-01-01T00:00:00.000Z" }),
      board("empty", "Empty", { frames: [] }),
      board("cards", "Cards", { frames: [{ id: "f-cards", screen: "cards" }] }),
    ]),
    screens: new Map([
      ["home", { id: "home", name: "Home", tree: { $ref: "Box" } }],
      [
        "cards",
        {
          id: "cards",
          name: "Cards",
          tree: { $ref: "AiCard", $repo: { importPath: "@/ui", exportName: "AiCard" } },
        },
      ],
    ]),
    snippets: new Map(),
  },
  canvasBundler: {
    runtimeForComponents: (ids: string[]) => ids.map((id) => ({ id, status: "unavailable" })),
  },
} as unknown as MutationContext;

let status: CanvasAuthStatus;
let events: WatchEvent[];
let clock: number;
let open: boolean;
let settle: { resolve(result: CanvasPublishResult): void; reject(error: unknown): void };
let requests: PublishRequests;
let app: ReturnType<typeof createPublishRouter>;
let client: Client;
const clients: Client[] = [];

const RESULT: CanvasPublishResult = {
  shareUrl: "https://share.velloo.dev/s/abc/",
  slug: "abc",
  visibility: "public",
  passwordProtected: false,
  files: 4,
  bytes: 2048,
  screenshots: 2,
  boards: 1,
  screens: 1,
  created: true,
};

beforeEach(async () => {
  status = {
    loggedIn: true,
    verified: true,
    login: { state: "idle" },
    freePlan: FREE_PLAN,
    account: { email: "dana@example.com", tier: "team" },
  };
  events = [];
  clock = Date.parse("2030-01-01T00:00:00.000Z");
  open = true;
  const publisher = {
    run: () =>
      new Promise<CanvasPublishResult>((resolve, reject) => {
        settle = { resolve, reject };
      }),
    destinations: async () => ({
      effectiveTeamId: null,
      provenance: { repo: null, branch: null },
      slots: [
        {
          slug: "abc",
          url: "https://share.velloo.dev/s/abc/",
          title: "Review",
          teamId: null,
          latestVersionId: "v1",
          lastPublishedAt: "2029-12-01T00:00:00.000Z",
          context: { boardIds: ["main"], contextKnown: true, repo: null, branch: null },
        },
      ],
    }),
  } as unknown as CanvasPublish;
  const runner = new PublishRunner(publisher, () => ({}) as never);
  requests = new PublishRequests(
    runner,
    (event) => events.push(event),
    () => clock,
  );
  app = createPublishRouter(runner, requests);
  const auth = { status: async () => status } as CanvasAuth;

  const mcp = new McpServer({ name: "velloo", version: "0.0.0" });
  registerPublishTools(mcp, ctx, { requests, auth, canvasOpen: () => open }, CANVAS);
  registerGuideResources(mcp, auth);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "0.0.0" });
  clients.push(client);
  await Promise.all([client.connect(clientSide), mcp.connect(serverSide)]);
});

afterAll(async () => {
  for (const each of clients) await each.close();
});

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { text: string }[])[0]?.text ?? "";
  // biome-ignore lint/suspicious/noExplicitAny: a tool's JSON, asserted field by field
  return { isError: result.isError === true, body: JSON.parse(text) as any, text };
}

const post = (path: string, body: unknown = {}) =>
  app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** What the dialog sends when the person clicks Publish. */
const clickPublish = (boardIds: string[], requestId = requests.current()?.id) =>
  post("/", { boardIds, visibility: "public", destination: { mode: "new" }, requestId });

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("request_publish", () => {
  test("boards a share can't draw are refused before the person is asked", async () => {
    const { isError, body } = await call("request_publish", { boardIds: ["main", "cards"] });
    expect(isError).toBe(true);
    expect(body.kind).toBe("ComponentsCantRender");
    expect(body.message).toContain("AiCard");
    expect(body.message).toContain("proxyFor");
    expect(events).toEqual([]);
    expect((await call("request_publish", { boardIds: ["main"] })).body.state).toBe("waiting");
  });

  test("without Velloo's browser, says so and how to install it", async () => {
    ctx.screenCheck = {
      browserInstalled: async () => false,
      installCommand: "velloo browser install",
      run: async () => null,
    };
    try {
      const { body } = await call("request_publish", { boardIds: ["cards"] });
      expect(body.kind).toBe("BrowserMissing");
      expect(body.message).toContain("AiCard");
      expect(body.message).toContain("velloo browser install");
      // Nothing of the app's own on this one, so a share of it needs no browser.
      expect((await call("request_publish", { boardIds: ["main"] })).body.state).toBe("waiting");
    } finally {
      delete ctx.screenCheck;
    }
  });

  test("a publish refused over a component is the agent's to fix, not the person's to retry", async () => {
    await call("request_publish", { boardIds: ["main"] });
    await clickPublish(["main"]);
    settle.reject(componentsNotRendered("the share would show an empty frame: AiCard"));
    await flush();
    const { request } = (await call("publish_status")).body;
    expect(request.message).toContain("AiCard");
    expect(request.next).toContain("request_publish");
    expect(request.next).not.toContain("retry");
  });

  test("files a request and publishes nothing", async () => {
    const { body } = await call("request_publish", { boardIds: ["main"], title: "Review" });
    expect(body.state).toBe("waiting");
    expect(body.next).toContain(CANVAS);
    expect(events).toEqual([{ type: "publish-request-changed" }]);
    expect(requests.runner.running()).toBe(false);
    expect(await (await app.request("/request")).json()).toMatchObject({
      request: { boards: [{ id: "main", name: "Main" }], title: "Review" },
    });
  });

  test("the person's publish reports its link and what they left ticked", async () => {
    await call("request_publish", { boardIds: ["main", "checkout"] });
    expect((await clickPublish(["main"])).status).toBe(202);
    expect((await call("publish_status")).body.request.state).toBe("publishing");
    settle.resolve(RESULT);
    await flush();
    expect((await call("publish_status")).body.request).toMatchObject({
      state: "published",
      url: RESULT.shareUrl,
      publishedBoardIds: ["main"],
      access: "anyone with the link",
    });
  });

  test("a client who was meant to comment isn't sent a link that won't let them", async () => {
    const switchName = "Let people outside your organization comment";
    const { body } = await call("request_publish", { boardIds: ["main"] });
    expect(body.next).toContain(switchName);

    const publishedWith = async (result: Partial<CanvasPublishResult>) => {
      await call("request_publish", { boardIds: ["main"] });
      await clickPublish(["main"]);
      settle.resolve({ ...RESULT, ...result });
      await flush();
      return (await call("publish_status")).body.request;
    };
    const closed = await publishedWith({ publicComments: false });
    expect(closed.outsidersCanComment).toBe(false);
    expect(closed.next).toContain(switchName);
    const opened = await publishedWith({ publicComments: true });
    expect(opened.outsidersCanComment).toBe(true);
    expect(opened.next).not.toContain(switchName);
    // Nobody outside can open this one, so there is nothing to switch on.
    const inside = await publishedWith({ visibility: "private", publicComments: false });
    expect(inside).not.toHaveProperty("outsidersCanComment");
    expect(inside.next).not.toContain(switchName);
  });

  test("a free plan's only kind of link is said before it is published", async () => {
    expect((await call("request_publish", { boardIds: ["main"] })).body.next).not.toContain("free");
    status = { ...status, account: { email: "dana@example.com", tier: "free" } };
    expect((await call("request_publish", { boardIds: ["main"] })).body.next).toContain(
      "only a public link",
    );
  });

  test("the outcome outlives the dialog clearing its own run", async () => {
    await call("request_publish", { boardIds: ["main"] });
    await clickPublish(["main"]);
    settle.resolve(RESULT);
    await flush();
    await post("/reset");
    expect((await call("publish_status")).body.request.url).toBe(RESULT.shareUrl);
  });

  test("a publish the person started themselves is not reported as the answer", async () => {
    await call("request_publish", { boardIds: ["main"] });
    await post("/", {
      boardIds: ["checkout"],
      visibility: "public",
      destination: { mode: "new" },
    });
    settle.resolve(RESULT);
    await flush();
    expect((await call("publish_status")).body.request.state).toBe("waiting");
  });

  test("closing the dialog is a no, and only before the publish starts", async () => {
    await call("request_publish", { boardIds: ["main"] });
    const id = requests.current()?.id;
    await post(`/request/${id}/dismiss`);
    expect((await call("publish_status")).body.request.state).toBe("dismissed");

    await call("request_publish", { boardIds: ["main"] });
    await clickPublish(["main"]);
    await post(`/request/${requests.current()?.id}/dismiss`);
    expect((await call("publish_status")).body.request.state).toBe("publishing");
  });

  test("full plan slots say whose choice it is to free one, and can be retried", async () => {
    await call("request_publish", { boardIds: ["main"] });
    await clickPublish(["main"]);
    settle.reject(boardLimitReached({ tier: "free", limit: 4 }, "the free plan keeps 4 boards"));
    await flush();
    const { request } = (await call("publish_status")).body;
    expect(request.state).toBe("failed");
    expect(request.next).toContain("Published boards");

    await clickPublish(["main"]);
    settle.resolve(RESULT);
    await flush();
    expect((await call("publish_status")).body.request.state).toBe("published");
  });

  test("an unanswered request stops opening the dialog after half an hour", async () => {
    await call("request_publish", { boardIds: ["main"] });
    clock += 31 * 60_000;
    expect((await call("publish_status")).body.request.state).toBe("expired");
  });

  test("a second request during a publish is refused", async () => {
    await call("request_publish", { boardIds: ["main"] });
    await clickPublish(["main"]);
    expect((await call("request_publish", { boardIds: ["main"] })).body.kind).toBe(
      "PublishRunning",
    );
  });

  test("boards that can't be shared are refused before anyone is asked", async () => {
    const kinds = [];
    for (const id of ["nope", "old", "empty"]) {
      kinds.push((await call("request_publish", { boardIds: [id] })).body.kind);
    }
    expect(kinds).toEqual(["BoardNotFound", "BoardArchived", "NothingToPublish"]);
    expect(events).toEqual([]);
  });

  test("with no canvas open it says to hand over the URL", async () => {
    open = false;
    const { body } = await call("request_publish", { boardIds: ["main"] });
    expect(body.canvasOpen).toBe(false);
    expect(body.next).toContain(`Tell the user to open the canvas at ${CANVAS}`);
  });
});

describe("helping someone sign up", () => {
  beforeEach(() => {
    status = { loggedIn: false, verified: null, login: { state: "idle" }, freePlan: FREE_PLAN };
  });

  test("a signed-out request carries what the cloud says a free account includes", async () => {
    const { body } = await call("request_publish", { boardIds: ["main"] });
    expect(body.state).toBe("waiting");
    expect(body.account.state).toBe("signed-out");
    expect(body.account.freePlan).toContain("4 live share links");
    expect(body.account.freePlan).toContain("512 MB of storage");
    expect(body.account.freePlan).toContain("A link lives 45 days after its last publish");
  });

  test("checking first still leads to the request, which does the sign-in too", async () => {
    expect((await call("publish_status")).body.signIn).toContain("`request_publish` works now");
  });

  test("an amount the cloud doesn't send is left unsaid", async () => {
    status = { loggedIn: false, verified: null, login: { state: "idle" } };
    const { text } = await call("publish_status");
    expect(text).not.toMatch(/\d+ (live share|MB|GB|days)/);
  });

  test("the sharing guide states the same amounts, read when it is opened", async () => {
    const read = async () =>
      (
        (await client.readResource({ uri: "velloo://guide/sharing" })).contents[0] as {
          text: string;
        }
      ).text;
    expect(await read()).toContain("4 live share links");
    status = { ...status, freePlan: { shareLinks: 9 } };
    expect(await read()).toContain("9 live share links");
  });

  test("a signed-in account is never named to the agent", async () => {
    status = {
      loggedIn: true,
      verified: true,
      login: { state: "idle" },
      account: { email: "dana@example.com", tier: "team" },
    };
    const { body, text } = await call("publish_status");
    expect(body.account).toEqual({ state: "ready", plan: "team" });
    expect(body.links).toHaveLength(1);
    expect(text).not.toContain("dana@example.com");
  });
});
