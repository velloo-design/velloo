import type { McpServer } from "@modelcontextprotocol/server";
import { isArchived } from "@velloo/schema";
import { z } from "zod";
import { type CanvasAuth, LOGGED_OUT } from "../../cloud.ts";
import { askToSignIn, freeAccountFacts } from "../../free-account.ts";
import { boardArchived, boardNotFound } from "../../mutations/errors.ts";
import type { MutationContext } from "../../mutations/index.ts";
import { shareAdvice } from "../../mutations/proxies.ts";
import type { PublishRequests, PublishRequestView } from "../../publish-request.ts";
import { errorResult, jsonResult } from "./result.ts";

/** What the publishing tools need from the daemon; absent where no CLI is behind the server. */
export interface SessionPublishing {
  requests?: PublishRequests | undefined;
  auth?: CanvasAuth | undefined;
  /** Whether a canvas is open somewhere to show the dialog. */
  canvasOpen: () => boolean;
}

const UNAVAILABLE = {
  kind: "PublishUnavailable",
  message: "This server can't publish: it isn't running through the velloo CLI.",
};

/**
 * Who would publish, said without naming them: an agent needs to know whether
 * a sign-in comes first and what the plan allows, not whose email it is.
 */
async function accountFor(auth: CanvasAuth | undefined) {
  const status = (await auth?.status().catch(() => null)) ?? LOGGED_OUT;
  const state: "ready" | "signed-out" | "expired" = !status.loggedIn
    ? "signed-out"
    : status.verified === false
      ? "expired"
      : "ready";
  const plan = state === "ready" ? status.account?.tier : undefined;
  return {
    state,
    account: {
      state,
      ...(plan ? { plan } : {}),
      ...(state === "signed-out" || plan === "free" ? { freePlan: freeAccountFacts(status) } : {}),
    },
  };
}

/** Off unless switched on, so a client sent the link to comment on finds they can't. */
const COMMENT_SWITCH = "“Let people outside your organization comment”";

/** The request as an agent should hear it: what happened, and the one thing to do about it. */
function describeRequest(
  request: PublishRequestView,
  canvas: { url: string | undefined; open: boolean },
) {
  const { outcome } = request;
  const at = canvas.url ? ` at ${canvas.url}` : "";
  const where = canvas.open
    ? `the Publish dialog is open in the canvas${at}`
    : `to open the canvas${at}: the Publish dialog comes up there`;
  const base = { state: outcome.state, boards: request.boards };
  switch (outcome.state) {
    case "waiting":
      return {
        ...base,
        next: `Nothing is published yet. Tell the user ${where}, where they choose who can see it and click Publish. If a client or anyone else outside their organization should comment, tell them to turn on ${COMMENT_SWITCH} there: it is off by default. Then stop and wait for them; don't poll.`,
      };
    case "publishing":
      return { ...base, next: "The user clicked Publish; the upload takes up to a minute." };
    case "published": {
      const { result } = outcome;
      // Private to people who are all in the organization: the switch isn't theirs to need.
      const outsiders = result.visibility === "public" || result.passwordProtected;
      const closed = outsiders && result.publicComments === false;
      return {
        ...base,
        url: result.shareUrl,
        publishedBoardIds: outcome.boardIds,
        access: result.onlyTeam
          ? `only ${result.onlyTeam}`
          : result.passwordProtected
            ? "anyone with the password"
            : result.visibility === "public"
              ? "anyone with the link"
              : "the user's organization",
        updatedExistingLink: !result.created,
        ...(outsiders && result.publicComments !== undefined
          ? { outsidersCanComment: result.publicComments }
          : {}),
        ...(outcome.warnings.length > 0 ? { warnings: outcome.warnings } : {}),
        next: closed
          ? `Give the user the URL. People outside their organization can read it but not comment: if they should, the user publishes again with ${COMMENT_SWITCH} on.`
          : "Give the user the URL. Reviewers' comments arrive in `list_comment_threads`.",
      };
    }
    case "failed":
      return {
        ...base,
        message: outcome.message,
        next: outcome.signInRequired
          ? askToSignIn()
          : outcome.boardLimit
            ? "The plan's share links are all in use. The user can take one down from Published boards in the canvas menu, or upgrade; don't choose for them."
            : outcome.componentsNotRendered
              ? "Nothing was uploaded, and publishing again as it is will fail the same way. Do what `message` says, then call `request_publish` again."
              : "Tell the user what went wrong. They can retry from the dialog.",
      };
    case "dismissed":
      return { ...base, next: "The user closed the dialog. Don't ask again unless they do." };
    case "expired":
      return {
        ...base,
        next: "Nobody answered in time. File it again if the user still wants it.",
      };
  }
}

export function registerPublishTools(
  mcp: McpServer,
  ctx: MutationContext,
  publishing: SessionPublishing,
  canvasUrl: string | undefined,
): void {
  mcp.registerTool(
    "request_publish",
    {
      description:
        "Ask the user to publish boards as a share link. Opens the canvas's Publish dialog filled in; nothing is uploaded until they choose who can see it and click Publish. Only when they ask to share. The same boards update their existing link. Works signed out too: the dialog starts with the sign-in. Read the link with `publish_status`. Guide: velloo://guide/sharing.",
      inputSchema: {
        boardIds: z.array(z.string()).min(1),
        title: z.string().max(200).optional().describe("The link's title"),
      },
    },
    async ({ boardIds, title }) => {
      if (!publishing.requests) return errorResult(UNAVAILABLE);
      const boards: { id: string; name: string }[] = [];
      for (const id of new Set(boardIds)) {
        const board = ctx.folder.boards.get(id);
        if (!board) return errorResult(boardNotFound(id));
        if (isArchived(board)) return errorResult(boardArchived(board.id, board.name));
        boards.push({ id, name: board.name });
      }
      // Refused here rather than after the person has clicked Publish.
      if (boards.every(({ id }) => ctx.folder.boards.get(id)?.frames.length === 0)) {
        return errorResult({
          kind: "NothingToPublish",
          message: "These boards have no frames. Place a screen with `add_frame` first.",
        });
      }
      const shown = new Set(
        boards.flatMap(({ id }) => ctx.folder.boards.get(id)?.frames.map((f) => f.screen) ?? []),
      );
      const advice = await shareAdvice(
        ctx,
        [...shown].map((id) => ctx.folder.screens.get(id)),
        { confirm: true },
      );
      if (advice) {
        return errorResult({
          kind: advice.browserMissing ? "BrowserMissing" : "ComponentsCantRender",
          message: `${advice.message} Nobody has been asked to publish yet: call request_publish again once that is done.`,
        });
      }
      const request = publishing.requests.file({ boards, title: title?.trim() });
      if (!request) {
        return errorResult({
          kind: "PublishRunning",
          message: "A publish is already running. Check `publish_status`, then ask again.",
        });
      }
      const { state, account } = await accountFor(publishing.auth);
      const publicOnly =
        "plan" in account && account.plan === "free"
          ? " Their free plan offers only a public link: if this has to stay private or behind a password, say so before they publish."
          : "";
      const canvas = { url: canvasUrl, open: publishing.canvasOpen() };
      const described = describeRequest(request, canvas);
      const signIn = {
        ready: "",
        expired: " Their session has ended, so the dialog asks them to sign in again first.",
        "signed-out":
          " They aren't signed in, so the dialog starts with that and then comes back to the publish. Tell them what a free account includes (`account.freePlan`); creating one is theirs to do.",
      }[state];
      return jsonResult({
        ...described,
        canvasOpen: canvas.open,
        account,
        next: described.next + publicOnly + signIn,
      });
    },
  );

  mcp.registerTool(
    "publish_status",
    {
      description:
        "Read whether the user is signed in to Velloo Cloud and on which plan, what a free account includes, how the last `request_publish` ended (its share URL), and this design's published links.",
      inputSchema: {},
    },
    async () => {
      if (!publishing.requests) return errorResult(UNAVAILABLE);
      const { state, account } = await accountFor(publishing.auth);
      const request = publishing.requests.current();
      const links =
        state === "ready"
          ? await publishing.requests.runner.destinations().then(
              ({ slots }) => ({
                // A slot with no version was reserved and never filled.
                links: slots
                  .filter((slot) => slot.latestVersionId !== null)
                  .map(({ url, title, context, lastPublishedAt }) => ({
                    url,
                    title,
                    boardIds: context.boardIds,
                    lastPublishedAt,
                  })),
              }),
              (error: unknown) => ({
                linksProblem: error instanceof Error ? error.message : String(error),
              }),
            )
          : {
              signIn: `${askToSignIn()} To publish, don't wait for that: \`request_publish\` works now, and its dialog leads through the sign-in.`,
            };
      return jsonResult({
        account,
        request: request
          ? describeRequest(request, { url: canvasUrl, open: publishing.canvasOpen() })
          : null,
        ...links,
      });
    },
  );
}
