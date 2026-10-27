/**
 * Upload a reviewed setup plan: the design folder and the component kit, as
 * content-addressed files. Asks the cloud which hashes it lacks and sends only
 * those, so setup with nothing changed uploads nothing.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type CloudError, cloudFetch } from "@velloo/protocol";
import {
  type CloudFileMap,
  MissingObjectsResponseSchema,
  PutCloudKitResponseSchema,
  PutSetupVersionResponseSchema,
  UploadObjectsResponseSchema,
} from "@velloo/protocol/cloud-design";
import { err, ok, type Result } from "@velloo/result";
import type { CloudTarget } from "./client.ts";
import type { CloudSetupPlan } from "./setup.ts";

const TIMEOUT_MS = 120_000;
const BATCH_FILES = 150;
const BATCH_BYTES = 40 * 1024 * 1024;

export interface CloudUploadOutcome {
  /** Files that went over the wire this time. */
  uploadedFiles: number;
  uploadedBytes: number;
  /** Files the cloud already held. */
  reusedFiles: number;
  kitChanged: boolean;
  /** The design folder became a new version. */
  designChanged: boolean;
  /** People edited the design in the cloud since the last setup, so their work was kept. */
  keptCloudEdits: boolean;
}

interface Pending {
  /** Shown in errors and used for the media type. */
  path: string;
  bytes: Uint8Array;
  sha: string;
  type: string;
}

const sha256 = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

const TYPES: Record<string, string> = {
  json: "application/json",
  css: "text/css",
  js: "text/javascript",
  md: "text/markdown",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
};
const typeOf = (path: string) =>
  TYPES[path.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

const mapOf = (files: Pending[], strip = "") =>
  Object.fromEntries(
    files.map((f) => [
      f.path.slice(strip.length),
      { sha: f.sha, size: f.bytes.byteLength, type: f.type },
    ]),
  ) as CloudFileMap;

export async function uploadCloudDesign(
  plan: CloudSetupPlan,
  cloud: CloudTarget,
  designId: string,
): Promise<Result<CloudUploadOutcome, CloudError | { kind: "ChangedSinceReview"; path: string }>> {
  const base = `${cloud.url}/v1/cloud-designs/${encodeURIComponent(designId)}`;
  const auth = { token: cloud.token, timeoutMs: TIMEOUT_MS };

  const design: Pending[] = [];
  for (const file of plan.design.files) {
    const bytes = new Uint8Array(await readFile(join(plan.root, file.path)));
    if (bytes.byteLength !== file.bytes) {
      return err({ kind: "ChangedSinceReview", path: file.path });
    }
    design.push({ path: file.path, bytes, sha: sha256(bytes), type: typeOf(file.path) });
  }
  const kit: Pending[] = plan.kit.files.map((f) => ({
    path: `kit/${f.path}`,
    bytes: f.bytes,
    sha: sha256(f.bytes),
    type: f.type,
  }));
  const all = [...design, ...kit];

  const missing = new Set<string>();
  const shas = [...new Set(all.map((f) => f.sha))];
  for (let i = 0; i < shas.length; i += 5000) {
    const res = await cloudFetch(`${base}/objects/missing`, MissingObjectsResponseSchema, {
      ...auth,
      operation: "checking which files the cloud already has",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ shas: shas.slice(i, i + 5000) }),
    });
    if (!res.ok) return res;
    for (const sha of res.value.missing) missing.add(sha);
  }

  const toSend = [
    ...new Map(all.filter((f) => missing.has(f.sha)).map((f) => [f.sha, f])).values(),
  ];
  let uploadedBytes = 0;
  for (let i = 0; i < toSend.length; ) {
    const form = new FormData();
    let files = 0;
    let bytes = 0;
    while (i < toSend.length && files < BATCH_FILES) {
      const f = toSend[i] as Pending;
      if (files > 0 && bytes + f.bytes.byteLength > BATCH_BYTES) break;
      form.append("file", new File([f.bytes], f.path, { type: f.type }));
      files++;
      bytes += f.bytes.byteLength;
      i++;
    }
    const res = await cloudFetch(`${base}/objects`, UploadObjectsResponseSchema, {
      ...auth,
      operation: "uploading the design and your components",
      method: "POST",
      body: form,
    });
    if (!res.ok) return res;
    uploadedBytes += bytes;
  }

  const kitResult = await cloudFetch(`${base}/kit`, PutCloudKitResponseSchema, {
    ...auth,
    operation: "saving your component kit",
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      format: plan.kit.format,
      files: mapOf(kit, "kit/"),
      libraries: plan.kit.libraries,
      termsVersion: plan.terms.version,
    }),
  });
  if (!kitResult.ok) return kitResult;

  const versionResult = await cloudFetch(`${base}/setup-version`, PutSetupVersionResponseSchema, {
    ...auth,
    operation: "saving the design folder",
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      files: mapOf(design),
      baseCommitSha: plan.base.commitSha,
      baseRepo: plan.base.repo,
      baseFolder: plan.base.folder,
      termsVersion: plan.terms.version,
    }),
  });
  if (!versionResult.ok) return versionResult;

  return ok({
    uploadedFiles: toSend.length,
    uploadedBytes,
    reusedFiles: all.length - all.filter((f) => missing.has(f.sha)).length,
    kitChanged: kitResult.value.changed,
    designChanged: versionResult.value.changed,
    keptCloudEdits: versionResult.value.kept,
  });
}
