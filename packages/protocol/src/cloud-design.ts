import { z } from "zod";

/**
 * Designing from the cloud: the wire between `velloo cloud setup` (CLI and
 * canvas) and velloo-cloud.
 *
 * A cloud design is a design folder velloo-cloud holds as versions, rendered
 * from the app's uploaded component kit and edited in the browser. Setting one
 * up uploads the app's design language, so it is gated on the organization
 * accepting the cloud design terms: the current version, recorded with who
 * accepted it and when.
 *
 * Zod-only, like `comments.ts` and `publish-meta.ts`: velloo-cloud's server
 * stages this file into a container with no velloo checkout.
 */

/** Who accepted the terms for an organization, and which version. */
export const CloudDesignTermsAcceptanceSchema = z.object({
  version: z.string(),
  acceptedAt: z.string(),
  acceptedBy: z.object({ accountId: z.string(), name: z.string().nullable() }),
});
export type CloudDesignTermsAcceptance = z.infer<typeof CloudDesignTermsAcceptanceSchema>;

/**
 * `GET /v1/cloud-design/terms`: the terms currently in force and where the
 * organization stands. `accepted` is the latest acceptance of any version;
 * `current` is true only when that acceptance is of `version`, so a terms
 * change sends everyone back through acceptance.
 */
export const CloudDesignTermsStatusSchema = z.object({
  version: z.string(),
  url: z.string(),
  organizationId: z.string(),
  organizationName: z.string(),
  accepted: CloudDesignTermsAcceptanceSchema.nullable(),
  current: z.boolean(),
  /** Whether the caller may accept on the organization's behalf (owner or admin). */
  canAccept: z.boolean(),
});
export type CloudDesignTermsStatus = z.infer<typeof CloudDesignTermsStatusSchema>;

/** `POST /v1/cloud-design/terms/accept`. Naming the version proves which text was shown. */
export const AcceptCloudDesignTermsBodySchema = z.strictObject({
  version: z.string().min(1),
  organizationId: z.uuid().optional(),
});
export type AcceptCloudDesignTermsBody = z.infer<typeof AcceptCloudDesignTermsBodySchema>;

/** A cloud design as listed and returned by velloo-cloud. */
export const CloudDesignSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  /** The design folder's own id (`.design/config.json` folderId): one cloud design per folder per organization. */
  folderId: z.string(),
  organizationId: z.string(),
  teamId: z.string().nullable(),
  createdAt: z.string(),
  createdBy: z.string().nullable(),
  headVersionId: z.string().nullable(),
  kitId: z.string().nullable(),
  /** The repository commit the design folder was uploaded from, when it was clean. */
  baseCommitSha: z.string().nullable(),
  url: z.string(),
});
export type CloudDesignSummary = z.infer<typeof CloudDesignSummarySchema>;

/** `POST /v1/cloud-designs`: find or create the cloud design for a folder. */
export const CreateCloudDesignBodySchema = z.strictObject({
  folderId: z.uuid(),
  name: z.string().trim().min(1).max(120),
  organizationId: z.uuid().optional(),
  teamId: z.uuid().optional(),
  /** The terms version the person running setup was shown. Must be the current one. */
  termsVersion: z.string().min(1),
});
export type CreateCloudDesignBody = z.infer<typeof CreateCloudDesignBodySchema>;

export const CreateCloudDesignResponseSchema = z.object({
  design: CloudDesignSummarySchema,
  created: z.boolean(),
});
export type CreateCloudDesignResponse = z.infer<typeof CreateCloudDesignResponseSchema>;

/**
 * `DELETE /v1/cloud-designs/:id`: what revoking cloud setup removed. `verified`
 * is the cloud re-checking, after deleting, that none of the design's rows and
 * none of its now-unreferenced objects remain.
 */
export const RevokeCloudDesignResponseSchema = z.object({
  deleted: z.object({
    versions: z.number(),
    kits: z.number(),
    objects: z.number(),
  }),
  verified: z.boolean(),
});
export type RevokeCloudDesignResponse = z.infer<typeof RevokeCloudDesignResponseSchema>;

/** What a file in the upload is, for showing a person what leaves their machine. */
export const CloudUploadKindSchema = z.enum([
  /** The design folder's own screens, boards, snippets, theme and config. */
  "design",
  /** Images and fonts the design folder holds. */
  "asset",
  /** The app's components, compiled for the browser by the local bundler. */
  "bundle",
  /** The components' names and props, so the cloud can validate edits. */
  "catalog",
  /** The app's global stylesheet, already compiled. */
  "style",
  /** Design rules: the repository's DESIGN.md. */
  "rules",
]);
export type CloudUploadKind = z.infer<typeof CloudUploadKindSchema>;

/**
 * Everything cloud setup would upload, built locally before anything leaves
 * the machine. `skipped` names design-folder files left out on purpose
 * (secret-shaped names, caches); `neverUploaded` is the fixed list of what
 * setup never sends at all.
 */
export const CloudSetupManifestSchema = z.object({
  entries: z.array(z.object({ path: z.string(), bytes: z.number(), kind: CloudUploadKindSchema })),
  totalBytes: z.number(),
  skipped: z.array(z.object({ path: z.string(), reason: z.string() })),
  neverUploaded: z.array(z.string()),
  /** Why parts of the app's components won't render in the cloud, in words. */
  problems: z.array(z.string()),
});
export type CloudSetupManifest = z.infer<typeof CloudSetupManifestSchema>;

/**
 * The canvas's "Design in the cloud" dialog, from the daemon: the plan to
 * review, kept under `planId` so starting setup uploads exactly what was shown.
 */
export const CloudSetupPreviewSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("ready"),
    planId: z.string(),
    name: z.string(),
    manifest: CloudSetupManifestSchema,
    terms: CloudDesignTermsStatusSchema,
    baseCommitSha: z.string().nullable(),
  }),
  z.object({ state: z.literal("signed-out") }),
  z.object({ state: z.literal("expired") }),
  /** No CLI behind this server, so it can't reach the cloud. */
  z.object({ state: z.literal("unavailable") }),
  z.object({ state: z.literal("error"), message: z.string() }),
]);
export type CloudSetupPreview = z.infer<typeof CloudSetupPreviewSchema>;

export const StartCloudSetupBodySchema = z.strictObject({
  planId: z.string().min(1),
  /** The person ticked "accept the cloud design terms" for their organization. */
  acceptTerms: z.boolean(),
  teamId: z.string().optional(),
});
export type StartCloudSetupBody = z.infer<typeof StartCloudSetupBodySchema>;

export const CloudSetupOutcomeSchema = z.object({
  design: CloudDesignSummarySchema,
  created: z.boolean(),
  upload: z.object({
    uploadedFiles: z.number(),
    uploadedBytes: z.number(),
    reusedFiles: z.number(),
    kitChanged: z.boolean(),
    designChanged: z.boolean(),
    keptCloudEdits: z.boolean(),
  }),
  fidelity: z.union([
    z.object({
      ran: z.literal(true),
      screens: z.array(
        z.object({
          screenId: z.string(),
          name: z.string(),
          changedRatio: z.number(),
          comparePath: z.string(),
        }),
      ),
    }),
    z.object({ ran: z.literal(false), reason: z.string() }),
  ]),
  acceptedTerms: z.string().nullable(),
  notes: z.array(z.string()),
});
export type CloudSetupOutcome = z.infer<typeof CloudSetupOutcomeSchema>;

// Uploads. Every file is content-addressed by the sha256 of the bytes setup
// read, so running setup again with nothing changed uploads nothing.

const Sha256 = z.string().regex(/^[a-f0-9]{64}$/);

/** One uploaded file: its content hash, size and media type. */
export const CloudFileEntrySchema = z.object({
  sha: Sha256,
  size: z.number().int().nonnegative(),
  type: z.string().min(1),
});
export type CloudFileEntry = z.infer<typeof CloudFileEntrySchema>;

/** Folder- or kit-relative path → file. */
export const CloudFileMapSchema = z.record(z.string().min(1).max(512), CloudFileEntrySchema);
export type CloudFileMap = z.infer<typeof CloudFileMapSchema>;

/** `POST /v1/cloud-designs/:id/objects/missing`: which of these the cloud doesn't hold yet. */
export const MissingObjectsBodySchema = z.strictObject({ shas: z.array(Sha256).max(5000) });
export const MissingObjectsResponseSchema = z.object({ missing: z.array(Sha256) });

/**
 * `POST /v1/cloud-designs/:id/objects`, multipart: each `file` part named by
 * its path. The cloud hashes what arrives itself.
 */
export const UploadObjectsResponseSchema = z.object({
  stored: z.array(z.object({ path: z.string(), sha: Sha256 })),
});

export const CloudKitLibrarySchema = z.object({
  bundle: z.string(),
  refs: z.array(z.string()),
  unavailable: z.array(z.string()),
  /** Drawn from the server render inside the mount; see the kit's own note. */
  staticRefs: z.array(z.string()).default([]),
});

/** `PUT /v1/cloud-designs/:id/kit`: the app's component kit. Unchanged ⇒ nothing new. */
export const PutCloudKitBodySchema = z.strictObject({
  format: z.number().int().positive(),
  files: CloudFileMapSchema,
  libraries: z.record(z.string(), CloudKitLibrarySchema),
  termsVersion: z.string().min(1),
});
export type PutCloudKitBody = z.infer<typeof PutCloudKitBodySchema>;
export const PutCloudKitResponseSchema = z.object({ kitId: z.string(), changed: z.boolean() });

/**
 * `PUT /v1/cloud-designs/:id/setup-version`: the design folder as setup read
 * it. It becomes the cloud design's head unless people have edited the design
 * in the cloud since the last setup — then the cloud keeps their work and says
 * so (`kept`), and a design pull request is the way to bring the two together.
 */
export const PutSetupVersionBodySchema = z.strictObject({
  files: CloudFileMapSchema,
  baseCommitSha: z.string().nullable(),
  baseRepo: z.string().nullable(),
  /** Where the design folder sits in the repository (`git rev-parse --show-prefix`). */
  baseFolder: z.string().max(500).nullable().optional(),
  termsVersion: z.string().min(1),
});
export type PutSetupVersionBody = z.infer<typeof PutSetupVersionBodySchema>;
export const PutSetupVersionResponseSchema = z.object({
  versionId: z.string().nullable(),
  changed: z.boolean(),
  kept: z.boolean(),
});
export type PutSetupVersionResponse = z.infer<typeof PutSetupVersionResponseSchema>;
