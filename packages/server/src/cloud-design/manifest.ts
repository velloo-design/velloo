import type { CloudSetupManifest } from "@velloo/protocol/cloud-design";
import type { DesignFolderUpload } from "./files.ts";
import { NEVER_UPLOADED } from "./files.ts";
import type { CloudKit } from "./kit.ts";

/**
 * Everything setup would upload, as a person reads it before agreeing: the
 * design folder's files, then the kit's (under `kit/`), each with its size.
 */
export function cloudSetupManifest(design: DesignFolderUpload, kit: CloudKit): CloudSetupManifest {
  const entries = [
    ...design.files.map((f) => ({ path: f.path, bytes: f.bytes, kind: f.kind })),
    ...kit.files.map((f) => ({ path: `kit/${f.path}`, bytes: f.bytes.byteLength, kind: f.kind })),
  ];
  return {
    entries,
    totalBytes: entries.reduce((sum, e) => sum + e.bytes, 0),
    skipped: design.skipped,
    neverUploaded: [...NEVER_UPLOADED],
    problems: kit.problems,
  };
}
