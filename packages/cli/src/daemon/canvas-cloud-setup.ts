import type { CloudSetupPreview } from "@velloo/protocol/cloud-design";
import type { CanvasAuth, CanvasCloudSetup } from "@velloo/server";
import { loadCredential } from "../cloud-credentials.ts";
import {
  type CloudSetupPlan,
  describeCloudSetupError,
  planCloudSetup,
  runCloudSetup,
} from "../cloud-design/setup.ts";

/** A plan the person reviewed, kept long enough to read it and decide. */
const PLAN_TTL_MS = 30 * 60 * 1000;

/**
 * "Design in the cloud" from the canvas: the same plan and run as
 * `velloo cloud setup`. The preview keeps its plan under an id, and starting
 * setup acts on that plan — so what uploads is exactly what the dialog showed,
 * even if a file changes while someone reads it.
 */
export function createCanvasCloudSetup(cloudUrl: string, auth: CanvasAuth): CanvasCloudSetup {
  const plans = new Map<string, { plan: CloudSetupPlan; at: number }>();
  const tokenFor = async () => (await loadCredential(cloudUrl))?.token;
  const prune = () => {
    for (const [id, entry] of plans) if (Date.now() - entry.at > PLAN_TTL_MS) plans.delete(id);
  };

  return {
    async preview(folderRoot): Promise<CloudSetupPreview> {
      const status = await auth.status();
      if (!status.loggedIn) return { state: "signed-out" };
      if (status.verified === false) return { state: "expired" };
      const token = await tokenFor();
      if (!token) return { state: "signed-out" };
      const planned = await planCloudSetup(folderRoot, { url: cloudUrl, token });
      if (!planned.ok) {
        if (planned.error.kind === "LoggedOut") return { state: "expired" };
        return { state: "error", message: describeCloudSetupError(planned.error) };
      }
      prune();
      const planId = crypto.randomUUID();
      plans.set(planId, { plan: planned.value, at: Date.now() });
      const plan = planned.value;
      return {
        state: "ready",
        planId,
        name: plan.name,
        manifest: plan.manifest,
        terms: plan.terms,
        baseCommitSha: plan.base.commitSha,
      };
    },

    async start(folderRoot, body) {
      const entry = plans.get(body.planId);
      if (!entry || entry.plan.root !== folderRoot) {
        return {
          ok: false,
          status: 409,
          message: "This review expired. Open it again to see what would upload.",
        };
      }
      const token = await tokenFor();
      if (!token) return { ok: false, status: 401, message: "Sign in to velloo cloud first." };
      const result = await runCloudSetup(
        entry.plan,
        { url: cloudUrl, token },
        {
          acceptTerms: body.acceptTerms,
          teamId: body.teamId,
        },
      );
      if (!result.ok) {
        const e = result.error;
        const status =
          e.kind === "LoggedOut"
            ? 401
            : e.kind === "TermsNotAccepted"
              ? 403
              : e.kind === "TermsNotConfirmed" ||
                  e.kind === "KitFailed" ||
                  e.kind === "ChangedSinceReview"
                ? 400
                : e.kind === "HttpFailure" && (e.status === 403 || e.status === 409)
                  ? e.status
                  : 502;
        return { ok: false, status, message: describeCloudSetupError(e) };
      }
      plans.delete(body.planId);
      return { ok: true, outcome: result.value };
    },
  };
}
