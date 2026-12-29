import type { ErrorOf } from "@velloo/protocol";
import {
  boardLimitFrom,
  type CloudError,
  describeBoardLimit,
  describeCloudError,
  PROTECTED_SHARES_UNAVAILABLE,
} from "@velloo/protocol";
import { describeUncovered, type UncoveredComponent } from "@velloo/protocol/publish-coverage";
import { chromiumInstallCmd } from "@velloo/renderer";
import { vellooCommand } from "@velloo/renderer/velloo-command";

/**
 * How `velloo publish` can fail.
 *
 * Composed rather than redeclared: the cloud half is `CloudError` verbatim,
 * plus the failures that belong to publishing itself. Two error domains meet
 * here, which is exactly the case `@velloo/result`'s `mapError` exists for —
 * a caller that only cares about the cloud half can still narrow to it.
 */
export type PublishError =
  | CloudError
  /** The cloud answered its health probe, but reported itself unwell. */
  | { kind: "CloudUnhealthy"; detail: string }
  /** The folder has nothing to publish. */
  | { kind: "NoScreens"; root: string }
  /** The chosen boards place no screens between them; `unplaced` are the screens no board places. */
  | { kind: "NoBoardScreens"; unplaced: string[] }
  /**
   * The bundle this velloo built does not match `DesignBundleSchema` — a
   * velloo bug, caught before it reaches the cloud rather than after.
   */
  | { kind: "BundleInvalid"; detail: string }
  /** The bundle won't fit what the cloud said one publish may hold. */
  | { kind: "OverLimit"; detail: string }
  /** The share would show frames where the app's own components should be. */
  | { kind: "ComponentsNotRendered"; uncovered: UncoveredComponent[]; browserMissing: boolean }
  /** `--team` matched no team, or more than one. */
  | { kind: "TeamNotFound"; requested: string }
  | { kind: "TeamAmbiguous"; requested: string }
  /** `--team` named a team the caller can see but not publish into. */
  | { kind: "TeamNotPublishable"; requested: string; reviewer: boolean }
  /**
   * The organization has no team this account may publish into — a reviewer,
   * or a non-owner while the organization is on the Free plan.
   */
  | { kind: "NoPublishableTeam"; reviewer: boolean }
  /** More than one team to publish into, and no terminal to ask which. */
  | { kind: "TeamChoiceRequired"; names: string[] };

export const cloudUnhealthy = (detail: string): ErrorOf<PublishError, "CloudUnhealthy"> => ({
  kind: "CloudUnhealthy",
  detail,
});
export const noScreens = (root: string): ErrorOf<PublishError, "NoScreens"> => ({
  kind: "NoScreens",
  root,
});
export const noBoardScreens = (unplaced: string[]): ErrorOf<PublishError, "NoBoardScreens"> => ({
  kind: "NoBoardScreens",
  unplaced,
});
export const bundleInvalid = (detail: string): ErrorOf<PublishError, "BundleInvalid"> => ({
  kind: "BundleInvalid",
  detail,
});
export const overLimit = (detail: string): ErrorOf<PublishError, "OverLimit"> => ({
  kind: "OverLimit",
  detail,
});
export const componentsNotRendered = (
  uncovered: UncoveredComponent[],
  browserMissing: boolean,
): ErrorOf<PublishError, "ComponentsNotRendered"> => ({
  kind: "ComponentsNotRendered",
  uncovered,
  browserMissing,
});
export const teamNotFound = (requested: string): ErrorOf<PublishError, "TeamNotFound"> => ({
  kind: "TeamNotFound",
  requested,
});
export const teamAmbiguous = (requested: string): ErrorOf<PublishError, "TeamAmbiguous"> => ({
  kind: "TeamAmbiguous",
  requested,
});

export const teamNotPublishable = (
  requested: string,
  reviewer: boolean,
): ErrorOf<PublishError, "TeamNotPublishable"> => ({
  kind: "TeamNotPublishable",
  requested,
  reviewer,
});
export const noPublishableTeam = (
  reviewer: boolean,
): ErrorOf<PublishError, "NoPublishableTeam"> => ({
  kind: "NoPublishableTeam",
  reviewer,
});
export const teamChoiceRequired = (
  names: string[],
): ErrorOf<PublishError, "TeamChoiceRequired"> => ({
  kind: "TeamChoiceRequired",
  names,
});

// The same sentences velloo-cloud refuses with, so a refusal reads the same
// whether the CLI caught it first or the cloud did.
const REVIEWERS_CANNOT_PUBLISH =
  "reviewers can view and comment on boards, but not publish them — to publish, ask an owner or admin to make you a member";
const FREE_PLAN_OWNER_ONLY =
  "on the Free plan only the organization owner publishes — ask the owner to renew, or leave the organization to publish on your own";

/**
 * A share is its boards, so a screen no board has a frame for is the likeliest
 * reason there is nothing to publish — and the fix is a frame, not a flag.
 */
function unplacedHint(unplaced: string[]): string {
  if (unplaced.length === 0) return "";
  const shown = unplaced.slice(0, 5).join(", ");
  const more = unplaced.length > 5 ? `, and ${unplaced.length - 5} more` : "";
  const [subject, it] =
    unplaced.length === 1 ? ["1 screen is", "it"] : [`${unplaced.length} screens are`, "each"];
  return ` ${subject} on no board (${shown}${more}): add a frame for ${it} on the canvas, or with add_frame.`;
}

/** Publishing's own failures; anything else is a cloud failure, rendered there. */
export function describePublishError(error: PublishError): string {
  switch (error.kind) {
    case "CloudUnhealthy":
      return error.detail;
    case "NoScreens":
      return `no screens found in ${error.root} — is this a velloo design folder?`;
    case "NoBoardScreens":
      return `the selected boards have no screens.${unplacedHint(error.unplaced)}`;
    case "OverLimit":
      return error.detail;
    case "ComponentsNotRendered":
      return `${describeUncovered(error.uncovered)}. Nothing was uploaded. ${
        error.browserMissing
          ? `Publishing draws them in Velloo's browser, which isn't installed: run \`${chromiumInstallCmd()}\` and publish again.`
          : "Ask your agent to run component_status on those screens: it says what stopped each one. Fix that, or give a component that can't render here a proxy (add_snippet with proxyFor), and publish again."
      }`;
    case "BundleInvalid":
      return `velloo built an invalid design bundle and did not upload it: ${error.detail}. This is a bug — please report it.`;
    case "TeamNotFound":
      return `no team named or identified by '${error.requested}'`;
    case "TeamAmbiguous":
      return `more than one team is named '${error.requested}'; pass its UUID`;
    case "TeamNotPublishable":
      return error.reviewer
        ? REVIEWERS_CANNOT_PUBLISH
        : `you can't publish to '${error.requested}' — you can only publish to teams you're on`;
    case "NoPublishableTeam":
      return error.reviewer ? REVIEWERS_CANNOT_PUBLISH : FREE_PLAN_OWNER_ONLY;
    case "TeamChoiceRequired":
      return `you can publish to more than one team — choose one (${error.names.join(", ")}) with --team`;
    case "HttpFailure": {
      // The plan gate normally stops this before the publish starts; this is
      // the cloud refusing anyway (a downgrade, or a tier we couldn't read).
      // The cloud sends no dedicated code for it, only `forbidden`.
      if (error.status === 403 && /protected shares/i.test(error.detail)) {
        return `${PROTECTED_SHARES_UNAVAILABLE}. Publish publicly, or upgrade your plan from your cloud's billing page`;
      }
      // The one publish failure the user can clear without help, so it says
      // how instead of quoting a status code back at them.
      const limit = boardLimitFrom(error);
      if (limit) {
        return `${describeBoardLimit(limit)}. Run \`${vellooCommand("publish list")}\` to see them, or upgrade your plan from your cloud's billing page`;
      }
      return describeCloudError(error, vellooCommand("login"));
    }
    default:
      return describeCloudError(error, vellooCommand("login"));
  }
}
