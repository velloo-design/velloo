/**
 * Cloud setup: put one design folder, with the app's component kit, into
 * velloo cloud so people without the repository can design with it.
 *
 * Two steps, so a person sees everything before anything leaves the machine:
 * `planCloudSetup` builds the kit locally and lists what would be uploaded,
 * with sizes, beside the terms in force; `runCloudSetup` acts on that plan
 * only after the terms are accepted. `velloo cloud setup` and the canvas's
 * "Design in the cloud" dialog both drive these two functions.
 */
import { stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { type CloudError, describeCloudError } from "@velloo/protocol";
import type {
  CloudDesignSummary,
  CloudDesignTermsStatus,
  CloudSetupManifest,
} from "@velloo/protocol/cloud-design";
import { err, ok, type Result } from "@velloo/result";
import {
  buildCloudKit,
  type CloudKit,
  cloudSetupManifest,
  type DesignFolderUpload,
  designFolderUpload,
  loadDesignFolder,
  recordedDesignName,
  resolveProviders,
} from "@velloo/server";
import { ensureFolderId, gitCommitSha, gitContext, gitFolderPath } from "../publish/core.ts";
import {
  acceptCloudDesignTerms,
  type CloudTarget,
  createCloudDesign,
  getCloudDesignTerms,
} from "./client.ts";
import { checkCloudFidelity, type FidelityReport } from "./fidelity.ts";
import { type CloudUploadOutcome, uploadCloudDesign } from "./upload.ts";

export interface CloudSetupPlan {
  root: string;
  name: string;
  folderId: string | undefined;
  manifest: CloudSetupManifest;
  terms: CloudDesignTermsStatus;
  /** The commit the design folder is uploaded from; null when the tree has changes. */
  /** The commit, repository and in-repository folder a design pull request is made against. */
  base: { commitSha: string | null; repo: string | null; folder: string | null };
  kit: CloudKit;
  design: DesignFolderUpload;
}

export type CloudSetupError =
  | CloudError
  /** A design-folder file changed between review and upload. */
  | { kind: "ChangedSinceReview"; path: string }
  /** The kit can't be uploaded: a bundle failed to build, imports server code, or is too large. */
  | { kind: "KitFailed"; failures: CloudKit["failures"] }
  /** The organization hasn't accepted the current terms, and this person can't. */
  | { kind: "TermsNotAccepted"; terms: CloudDesignTermsStatus }
  /** The terms need accepting and the person running setup didn't. */
  | { kind: "TermsNotConfirmed"; terms: CloudDesignTermsStatus };

export async function planCloudSetup(
  root: string,
  cloud: CloudTarget,
): Promise<Result<CloudSetupPlan, CloudError>> {
  const terms = await getCloudDesignTerms(cloud);
  if (!terms.ok) return terms;
  const folder = await loadDesignFolder(root);
  const { providers } = await resolveProviders(folder.config, folder.root);
  const [kit, design] = await Promise.all([
    buildCloudKit(folder, providers),
    designFolderUpload(folder.root),
  ]);
  return ok({
    root: folder.root,
    name: recordedDesignName(folder.root) ?? folder.config.name ?? basename(folder.root),
    folderId: folder.config.folderId,
    manifest: cloudSetupManifest(design, kit),
    terms: terms.value,
    base: {
      commitSha: gitCommitSha(folder.root),
      repo: gitContext(folder.root).repo,
      folder: gitFolderPath(folder.root),
    },
    kit,
    design,
  });
}

export interface CloudSetupResult {
  design: CloudDesignSummary;
  created: boolean;
  upload: CloudUploadOutcome;
  /** Sample screens rendered locally and in the cloud, compared. */
  fidelity: FidelityReport;
  /** The terms acceptance this run recorded, when it recorded one. */
  acceptedTerms: string | null;
  notes: string[];
}

const CONFIG_PATH = ".design/config.json";

/**
 * The folder's cloud id, given one when it never had one. That write is this
 * setup's own change to a file it already measured for the upload, so the plan
 * takes the file's new size; an edit made since the review still stops it.
 */
async function withFolderId(
  plan: CloudSetupPlan,
  notes: string[],
): Promise<Result<string, CloudSetupError>> {
  if (plan.folderId) return ok(plan.folderId);
  const path = join(plan.root, CONFIG_PATH);
  const planned = plan.design.files.find((file) => file.path === CONFIG_PATH);
  if (planned && (await stat(path)).size !== planned.bytes) {
    return err({ kind: "ChangedSinceReview", path: CONFIG_PATH });
  }
  plan.folderId = await ensureFolderId(plan.root, undefined, (event) => {
    if (event.kind === "note") notes.push(event.message);
  });
  if (planned) planned.bytes = (await stat(path)).size;
  return ok(plan.folderId);
}

export async function runCloudSetup(
  plan: CloudSetupPlan,
  cloud: CloudTarget,
  opts: { acceptTerms: boolean; teamId?: string | undefined; fidelity?: boolean },
): Promise<Result<CloudSetupResult, CloudSetupError>> {
  if (plan.kit.failures.length > 0) return err({ kind: "KitFailed", failures: plan.kit.failures });
  const notes: string[] = [];
  let acceptedTerms: string | null = null;
  if (!plan.terms.current) {
    if (!plan.terms.canAccept) return err({ kind: "TermsNotAccepted", terms: plan.terms });
    if (!opts.acceptTerms) return err({ kind: "TermsNotConfirmed", terms: plan.terms });
    const accepted = await acceptCloudDesignTerms(
      cloud,
      plan.terms.version,
      plan.terms.organizationId,
    );
    if (!accepted.ok) return accepted;
    acceptedTerms = plan.terms.version;
  }
  const identified = await withFolderId(plan, notes);
  if (!identified.ok) return identified;
  const folderId = identified.value;
  const created = await createCloudDesign(cloud, {
    folderId,
    name: plan.name,
    organizationId: plan.terms.organizationId,
    termsVersion: plan.terms.version,
    ...(opts.teamId ? { teamId: opts.teamId } : {}),
  });
  if (!created.ok) return created;
  const upload = await uploadCloudDesign(plan, cloud, created.value.design.id);
  if (!upload.ok) return upload;
  const fidelity: FidelityReport =
    opts.fidelity === false
      ? { ran: false, reason: "skipped" }
      : await checkCloudFidelity(plan.root, cloud, created.value.design.id);
  return ok({ ...created.value, upload: upload.value, fidelity, acceptedTerms, notes });
}

export function describeCloudSetupError(error: CloudSetupError): string {
  switch (error.kind) {
    case "TermsNotAccepted":
      return `${error.terms.organizationName} hasn't accepted the cloud design terms (version ${error.terms.version}), and only its owner or an admin can. Ask one of them to run setup, or to accept at ${error.terms.url}.`;
    case "ChangedSinceReview":
      return `${error.path} changed after you reviewed what would upload, so setup stopped. Run it again to review the current files.`;
    case "KitFailed":
      return [
        "your components can't be uploaded yet:",
        ...error.failures.map((f) => `  ${f.file} ${f.message}\n    Fix: ${f.fix}`),
      ].join("\n");
    case "TermsNotConfirmed":
      return `Setting up a cloud design needs ${error.terms.organizationName} to accept the cloud design terms (version ${error.terms.version}): ${error.terms.url}`;
    default:
      return describeCloudError(error);
  }
}
