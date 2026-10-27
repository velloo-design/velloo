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
import { basename } from "node:path";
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
import { ensureFolderId, gitCommitSha, gitContext } from "../publish/core.ts";
import {
  acceptCloudDesignTerms,
  type CloudTarget,
  createCloudDesign,
  getCloudDesignTerms,
} from "./client.ts";

export interface CloudSetupPlan {
  root: string;
  name: string;
  folderId: string | undefined;
  manifest: CloudSetupManifest;
  terms: CloudDesignTermsStatus;
  /** The commit the design folder is uploaded from; null when the tree has changes. */
  base: { commitSha: string | null; repo: string | null };
  kit: CloudKit;
  design: DesignFolderUpload;
}

export type CloudSetupError =
  | CloudError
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
    base: { commitSha: gitCommitSha(folder.root), repo: gitContext(folder.root).repo },
    kit,
    design,
  });
}

export interface CloudSetupResult {
  design: CloudDesignSummary;
  created: boolean;
  /** The terms acceptance this run recorded, when it recorded one. */
  acceptedTerms: string | null;
  notes: string[];
}

export async function runCloudSetup(
  plan: CloudSetupPlan,
  cloud: CloudTarget,
  opts: { acceptTerms: boolean; teamId?: string | undefined },
): Promise<Result<CloudSetupResult, CloudSetupError>> {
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
  const folderId = await ensureFolderId(plan.root, plan.folderId, (event) => {
    if (event.kind === "note") notes.push(event.message);
  });
  const created = await createCloudDesign(cloud, {
    folderId,
    name: plan.name,
    organizationId: plan.terms.organizationId,
    termsVersion: plan.terms.version,
    ...(opts.teamId ? { teamId: opts.teamId } : {}),
  });
  if (!created.ok) return created;
  return ok({ ...created.value, acceptedTerms, notes });
}

export function describeCloudSetupError(error: CloudSetupError): string {
  switch (error.kind) {
    case "TermsNotAccepted":
      return `${error.terms.organizationName} hasn't accepted the cloud design terms (version ${error.terms.version}), and only its owner or an admin can. Ask one of them to run setup, or to accept at ${error.terms.url}.`;
    case "TermsNotConfirmed":
      return `Setting up a cloud design needs ${error.terms.organizationName} to accept the cloud design terms (version ${error.terms.version}): ${error.terms.url}`;
    default:
      return describeCloudError(error);
  }
}
