import {
  boardLimitFrom,
  type CloudError,
  type CloudGuest,
  type CloudGuestInvite,
  describeCloudError,
  GUESTS_UNAVAILABLE,
} from "@velloo/protocol";
import { vellooCommand } from "@velloo/renderer/velloo-command";
import type { Result } from "@velloo/result";
import type {
  CanvasAuth,
  CanvasCloudAccess,
  CanvasGuest,
  CanvasGuestInvite,
  CanvasPublish,
  CanvasPublishProgress,
  CanvasPublishRequest,
  CanvasPublishResult,
  PublishHost,
} from "@velloo/server";
import { boardLimitReached, componentsNotRendered, signInRequired } from "@velloo/server";
import { loadCredential } from "../cloud-credentials.ts";
import {
  inviteGuest,
  listGuests,
  mintGuestLink,
  removeGuest,
  resendGuestLink,
} from "../cloud-guests.ts";
import { listPublishedDesigns, unpublishDesign } from "../cloud-published.ts";
import { listPublishDestinations } from "../cloud-upload.ts";
import {
  describeUploadProgress,
  gitContext,
  listTeams,
  PUBLISH_VIEWPORT,
  publishableTeams,
  publishDesign,
  resolvePublishTeam,
} from "../publish/core.ts";
import { describePublishError } from "../publish/errors.ts";

/**
 * The canvas's Publish action, running the same core `velloo publish` does.
 *
 * The CLI implements it because it owns the credential and the cloud
 * transport; the daemon lends it the render pipeline (see {@link PublishHost}),
 * so a publish from the canvas reuses the folder and Tailwind build already in
 * memory instead of loading everything a second time.
 *
 * The pooled Chromium is deliberately left open afterwards — the daemon is
 * long-lived and the next capture (a publish, an export, a screenshot) reuses
 * it. Only one-shot commands close it.
 *
 * This is the boundary where Results become throws: `CanvasPublish` is an RPC
 * surface the canvas calls, and its contract is a rejected promise. The typed
 * error is rendered here, once, rather than each failure inventing its own
 * message on the way out.
 */
export function createCanvasPublish(cloudUrl: string, auth: CanvasAuth): CanvasPublish {
  const tokenFor = async (): Promise<string | undefined> => (await loadCredential(cloudUrl))?.token;

  /**
   * A stored token is not the same as a usable one. `auth.status()` already
   * asks the cloud (and caches the answer for a minute), so reusing it here
   * costs nothing and keeps the publish dialog and the account menu from
   * disagreeing about whether the user is signed in.
   *
   * `verified: null` — the cloud could not be asked — counts as ready: the
   * local credential stands, and refusing to publish because the network
   * blinked would be worse than letting the attempt fail with a real reason.
   */
  const access = async (): Promise<CanvasCloudAccess> => {
    if (!(await tokenFor())) return { state: "signed-out" };
    const status = await auth.status().catch(() => null);
    return status?.verified === false ? { state: "expired" } : { state: "ready" };
  };

  /**
   * Results become throws at this boundary — `CanvasPublish` is an RPC surface
   * whose contract is a rejected promise. A `LoggedOut` keeps its identity on
   * the way out so the canvas can answer it with a sign-in.
   */
  const rejection = (error: CloudError): Error =>
    error.kind === "LoggedOut"
      ? signInRequired("expired", describeCloudError(error, vellooCommand("login")))
      : new Error(describeCloudError(error));

  /**
   * The cloud refuses guests on a plan without them in words that name plans;
   * the canvas says "upgrade your plan" and leaves the naming to billing.
   */
  const guestRejection = (error: CloudError): Error =>
    error.kind === "HttpFailure" && error.status === 403 && /\bguests requires\b/.test(error.detail)
      ? new Error(GUESTS_UNAVAILABLE)
      : rejection(error);

  /** The signed-in account's target for one link's guests, or a sign-in to ask for. */
  const guestTarget = async (slug: string) => {
    const token = await tokenFor();
    if (!token) throw signInRequired("signed-out", "not signed in to velloo-cloud");
    return { baseUrl: cloudUrl, token, slug };
  };

  const settled = <T>(result: Result<T, CloudError>): T => {
    if (!result.ok) throw guestRejection(result.error);
    return result.value;
  };

  /** Newest first; a link the cloud couldn't date sorts last rather than first. */
  const publishedAt = (value: string | null): number => {
    const parsed = value ? Date.parse(value) : Number.NaN;
    return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
  };

  const soleTeamId = async (token: string): Promise<string | null> => {
    const listed = await listTeams(cloudUrl, token);
    if (!listed.ok) return null;
    const resolved = resolvePublishTeam(listed.value);
    return resolved.ok && resolved.value.kind === "team" ? resolved.value.team.id : null;
  };

  return {
    access,

    async teams() {
      const token = await tokenFor();
      if (!token) return [];
      const listed = await listTeams(cloudUrl, token);
      // A team list the canvas can't fetch is not worth failing the dialog
      // over — the cloud then decides, and says so if it can't. Only teams
      // this account can publish into are choices; a reviewer gets none.
      return listed.ok ? publishableTeams(listed.value) : [];
    },

    async blocked() {
      const token = await tokenFor();
      if (!token) return null;
      const listed = await listTeams(cloudUrl, token);
      if (!listed.ok) return null;
      // The same verdict `velloo publish` reaches before it captures anything.
      const resolved = resolvePublishTeam(listed.value);
      return !resolved.ok && resolved.error.kind === "NoPublishableTeam"
        ? describePublishError(resolved.error)
        : null;
    },

    async published() {
      const token = await tokenFor();
      if (!token) throw signInRequired("signed-out", "not signed in to velloo-cloud");
      const listed = await listPublishedDesigns({ baseUrl: cloudUrl, token });
      if (!listed.ok) throw rejection(listed.error);
      return listed.value
        .map((design) => ({
          slug: design.slug,
          title: design.title ?? "",
          url: design.url,
          visibility: design.visibility,
          passwordProtected: design.passwordProtected,
          canManage: design.canManage,
          lastPublishedAt: design.lastPublishedAt,
          ...(design.guestCount !== undefined ? { guestCount: design.guestCount } : {}),
          // A private link whose audience is a team is that team's alone.
          ...(design.visibility === "private" &&
          design.teamName &&
          design.audience?.some((entry) => entry.type === "team")
            ? { onlyTeam: design.teamName }
            : {}),
        }))
        .sort(
          (left, right) => publishedAt(right.lastPublishedAt) - publishedAt(left.lastPublishedAt),
        );
    },

    async unpublish(slug) {
      const token = await tokenFor();
      if (!token) throw signInRequired("signed-out", "not signed in to velloo-cloud");
      const removed = await unpublishDesign({ baseUrl: cloudUrl, token, slug });
      if (!removed.ok) throw rejection(removed.error);
    },

    guests: {
      async list(slug) {
        return settled(await listGuests(await guestTarget(slug))).map(canvasGuest);
      },
      async invite(slug, guest) {
        return canvasInvite(settled(await inviteGuest(await guestTarget(slug), guest)));
      },
      async resend(slug, guestId) {
        return canvasInvite(settled(await resendGuestLink(await guestTarget(slug), guestId)));
      },
      async link(slug, guestId) {
        return settled(await mintGuestLink(await guestTarget(slug), guestId));
      },
      async remove(slug, guestId) {
        settled(await removeGuest(await guestTarget(slug), guestId));
      },
    },

    async destinations(host) {
      const token = await tokenFor();
      if (!token) throw signInRequired("signed-out", "not signed in to velloo-cloud");
      const provenance = gitContext(host.folder.root);
      const folderId = host.folder.config.folderId;
      if (!folderId) {
        const teams = await listTeams(cloudUrl, token);
        if (!teams.ok) throw rejection(teams.error);
        // Settled only when there is one team to publish into — with more,
        // the dialog's picker answers it, and the cloud refuses to guess.
        const publishable = publishableTeams(teams.value);
        return {
          effectiveTeamId: publishable.length === 1 ? (publishable[0]?.id ?? null) : null,
          provenance,
          slots: [],
        };
      }
      const listed = await listPublishDestinations({
        baseUrl: cloudUrl,
        token,
        folderId,
      });
      if (!listed.ok) throw rejection(listed.error);
      return { ...listed.value, provenance };
    },

    async run(
      host: PublishHost,
      request: CanvasPublishRequest,
      onProgress: (progress: CanvasPublishProgress) => void,
      onWarning: (message: string) => void,
    ): Promise<CanvasPublishResult> {
      const token = await tokenFor();
      if (!token) {
        throw signInRequired(
          "signed-out",
          "not signed in to velloo-cloud — sign in from the account menu first.",
        );
      }

      // Team-only is the CLI's `--team-only`: private, with the publish's team
      // as the audience. A lone publishable team is the one it lands in.
      const teamOnlyId = request.teamOnly ? (request.teamId ?? (await soleTeamId(token))) : null;
      if (request.teamOnly && !teamOnlyId) {
        throw new Error("a team-only link needs a team to publish into — choose one");
      }

      // Capture counters arrive without a step label, so carry the last one.
      let step = "start";
      let message = "starting";

      const published = await publishDesign(
        { baseUrl: cloudUrl, token },
        {
          folder: host.folder,
          providers: host.providers,
          defaultProvider: host.defaultProvider,
          snapshotCss: host.snapshotCss,
        },
        {
          boardIds: request.boardIds,
          ...(request.title ? { title: request.title } : {}),
          visibility: teamOnlyId ? "private" : request.visibility,
          ...(request.password ? { password: request.password } : {}),
          destination: request.destination,
          ...(request.teamId ? { teamId: request.teamId } : {}),
          ...(teamOnlyId ? { audience: [{ type: "team" as const, id: teamOnlyId }] } : {}),
          ...(request.publicComments !== undefined
            ? { publicComments: request.publicComments }
            : {}),
          provenance: gitContext(host.folder.root),
          viewport: PUBLISH_VIEWPORT,
        },
        (event) => {
          if (event.kind === "warn") {
            onWarning(event.message);
            return;
          }
          // A folderId assignment is worth telling the user about, but it is
          // not a problem — same channel, since the canvas shows both as notes.
          if (event.kind === "note") {
            onWarning(event.message);
            return;
          }
          // The canvas already shows provenance in its publish dialog, so
          // repeating it as a notice would just be noise.
          if (event.kind === "info") return;
          if (event.kind === "capture") {
            onProgress({ step, message, capture: { done: event.done, total: event.total } });
            return;
          }
          if (event.kind === "upload") {
            onProgress({ step: "upload", message: describeUploadProgress(event) });
            return;
          }
          step = event.step;
          message = event.message;
          onProgress({ step, message });
        },
      );
      // Two failures are the user's to clear rather than ours to report: a
      // credential revoked during the minutes a capture pass takes, and a plan
      // whose board slots are all spoken for. Both keep their identity out of
      // here so the canvas can offer the fix instead of the sentence.
      if (!published.ok) {
        const reason = describePublishError(published.error);
        if (published.error.kind === "LoggedOut") throw signInRequired("expired", reason);
        const limit =
          published.error.kind === "HttpFailure" ? boardLimitFrom(published.error) : null;
        if (limit) throw boardLimitReached(limit, reason);
        if (published.error.kind === "ComponentsNotRendered") throw componentsNotRendered(reason);
        throw new Error(reason);
      }
      const outcome = published.value;
      const teamAudience = outcome.audience?.find((entry) => entry.type === "team");

      return {
        // One clickable link, and nothing secret in it: what the link asks of
        // a visitor is a property of the link now, not of the URL.
        shareUrl: outcome.shareUrl,
        slug: outcome.slug,
        visibility: outcome.visibility,
        passwordProtected: outcome.passwordProtected,
        ...(outcome.publicComments !== undefined ? { publicComments: outcome.publicComments } : {}),
        ...(teamAudience ? { onlyTeam: teamAudience.name || "your team" } : {}),
        files: outcome.files,
        bytes: outcome.bytes,
        screenshots: outcome.screenshots,
        boards: outcome.boards,
        screens: outcome.screens,
        created: outcome.created,
        ...(outcome.tier !== undefined ? { tier: outcome.tier } : {}),
        ...(outcome.history !== undefined ? { history: outcome.history } : {}),
      };
    },
  };
}

function canvasGuest(guest: CloudGuest): CanvasGuest {
  return {
    id: guest.id,
    name: guest.name,
    ...(guest.email !== undefined ? { email: guest.email } : {}),
    createdAt: guest.createdAt,
    lastSeenAt: guest.lastSeenAt,
    linkExpiresAt: guest.linkExpiresAt ?? null,
  };
}

function canvasInvite(invite: CloudGuestInvite): CanvasGuestInvite {
  return {
    guest: canvasGuest(invite.guest),
    emailed: invite.delivery.sent,
    ...(invite.delivery.reason ? { reason: invite.delivery.reason } : {}),
    ...(invite.guestUrl ? { guestUrl: invite.guestUrl } : {}),
  };
}
