import { z } from "zod";

/**
 * One schema per velloo-cloud response velloo reads.
 *
 * These are the shapes that used to be `as` casts at the call sites — an
 * assertion the compiler believes and nothing checks, so a cloud answering
 * something else produced a `TypeError` several frames away from the request.
 * Declared here, they parse through `cloudFetch` / `cloudJson` and a mismatch
 * becomes a `ProtocolViolation` naming the operation.
 *
 * `z.object` strips unknown keys rather than rejecting them: a cloud that
 * grows a field must not break an older velloo that never asked for it. What
 * these enforce is that the fields velloo *does* read are the type it reads
 * them as.
 */

const Visibility = z.enum(["public", "private"]);

/**
 * What a free account includes, as the cloud enforces it. A fact the cloud
 * doesn't send is left unsaid: the init page carries no number of its own, so
 * a changed plan never waits for a release.
 */
export const FreePlanSchema = z.object({
  /** Live share links. */
  shareLinks: z.number().int().positive().optional().catch(undefined),
  storageBytes: z.number().positive().optional().catch(undefined),
  /** Days a link lives after its last publish. */
  linkDays: z.number().int().positive().optional().catch(undefined),
});
export type FreePlan = z.infer<typeof FreePlanSchema>;

const MB = 1024 * 1024;

/** A storage amount as every surface writes it: "250 MB", "1.5 GB". */
export function storageSize(bytes: number): string {
  const mb = Math.max(1, Math.round(bytes / MB));
  return mb >= 1024 ? `${Math.round((mb / 1024) * 10) / 10} GB` : `${mb} MB`;
}

/**
 * What the cloud is promoting to people without an account, as plain text. The
 * lengths are what the init page has room for.
 */
export const InitOfferSchema = z.object({
  title: z.string().trim().min(1).max(60),
  body: z.string().trim().min(1).max(160),
});
export type InitOffer = z.infer<typeof InitOfferSchema>;

/**
 * `GET /v1/auth/config` — every field optional; different callers want different
 * ones. Sign-in reads this too, so a plan or an offer velloo can't read is
 * dropped rather than failing the response.
 */
export const AuthConfigResponseSchema = z.object({
  appUrl: z.string().optional(),
  issuer: z.string().optional(),
  clientId: z.string().optional(),
  freePlan: FreePlanSchema.optional().catch(undefined),
  initOffer: InitOfferSchema.optional().catch(undefined),
});
export type AuthConfig = z.infer<typeof AuthConfigResponseSchema>;

const limit = z.number().int().positive().optional().catch(undefined);

/**
 * `GET /v1/publish/limits` — what one publish may hold, for the caller's plan,
 * as the cloud enforces it on upload. The CLI holds no number of its own: it
 * checks a bundle against these before it captures and again before it
 * uploads, and a limit the cloud doesn't state it leaves to the cloud.
 */
export const PublishLimitsResponseSchema = z.object({
  /** Files in one bundle. */
  maxFiles: limit,
  /** Bytes in one file. */
  maxFileBytes: limit,
  /** Bytes in the whole bundle, on the caller's plan. */
  maxPublishBytes: limit,
  /** Screenshots in one bundle, cover included. */
  maxScreenshots: limit,
  /** Bytes in one screenshot. */
  maxScreenshotBytes: limit,
  /** Values in one JSON file, `design.json` included. */
  maxJsonNodes: limit,
});
export type PublishLimits = z.infer<typeof PublishLimitsResponseSchema>;

/** `GET /health` — a cloud without the endpoint 404s, which never reaches here. */
export const HealthResponseSchema = z.object({
  ok: z.boolean().optional(),
  db: z.object({ ok: z.boolean().optional() }).optional(),
  blob: z.object({ ok: z.boolean().optional() }).optional(),
});

/** `GET /v1/me` — the account behind a CLI token. */
export const AccountResponseSchema = z.object({
  email: z.string(),
  name: z.string().optional(),
  /** Plan tier — "free" | "team" | "business" | "enterprise". */
  tier: z.string().optional(),
  /**
   * Pay-as-you-go credit balance in micros (`formatCredits` shows it). Null when the
   * cloud couldn't price it (its account service briefly down) — distinct from
   * absent, which is a cloud that reports no balance at all.
   */
  creditMicros: z.number().nullable().optional(),
  /** The id comment authors carry, so a client can tell its own messages. Older clouds omit it. */
  accountId: z.string().optional(),
});
export type CloudAccount = z.infer<typeof AccountResponseSchema>;

/**
 * Whether a plan can publish private or password-protected links. Free links
 * are public only — velloo-cloud refuses the rest with a 403, and this lets a
 * client say so before the publish rather than after it. An unknown tier (an
 * older cloud, or `/v1/me` unreachable) stays allowed: the cloud is the
 * authority, and a wrong "no" would block a paying account.
 */
export function protectedSharesAllowed(tier: string | undefined): boolean {
  return tier !== "free";
}

/** The one sentence every surface uses for that refusal. */
export const PROTECTED_SHARES_UNAVAILABLE =
  "private and password-protected links need a paid plan — free accounts publish public links only";

/**
 * Whether a plan has team-only boards. An unknown tier (an older cloud,
 * `/v1/me` unreachable) still offers them — the cloud refuses with its own
 * reason, and a wrong "no" would hide the option from an account that has it.
 */
export function teamOnlyAllowed(tier: string | undefined): boolean {
  return tier === undefined || tier === "business" || tier === "enterprise";
}

/**
 * Whether a plan can share a board with guests. The cloud gates guests on the
 * same plan limit as private links, so the answer is the same one.
 */
export function guestsAllowed(tier: string | undefined): boolean {
  return protectedSharesAllowed(tier);
}

/**
 * The cloud's own refusal names plans; this is what every surface says
 * instead, since which plan unlocks what is the billing page's to state.
 */
export const GUESTS_UNAVAILABLE =
  "sharing a board with guests needs a paid plan — upgrade your plan to invite guests";

/** One publish destination the folder could land in. */
export const PublishSlotSchema = z.object({
  slug: z.string(),
  url: z.string(),
  title: z.string(),
  teamId: z.string().nullable(),
  visibility: Visibility,
  passwordProtected: z.boolean(),
  latestVersionId: z.string().nullable(),
  lastPublishedAt: z.string().nullable(),
  context: z.object({
    boardIds: z.array(z.string()),
    selectionFingerprint: z.string().nullable(),
    contextKnown: z.boolean(),
    repo: z.string().nullable(),
    branch: z.string().nullable(),
  }),
});
export type CloudPublishSlot = z.infer<typeof PublishSlotSchema>;

/** `GET /v1/publish-destinations`. */
export const PublishDestinationsResponseSchema = z.object({
  effectiveTeamId: z.string().nullable(),
  slots: z.array(PublishSlotSchema),
});
export type CloudPublishDestinations = z.infer<typeof PublishDestinationsResponseSchema>;

/**
 * Who a private link is for. The stored visibility stays public | private; a
 * team-only link is a private one whose audience is that team. Absent from
 * older clouds, and an empty list means the organization-wide default.
 */
export const LinkAudienceEntrySchema = z.object({
  type: z.enum(["organization", "team", "account"]),
  id: z.string(),
  name: z.string().optional(),
});
export type LinkAudienceEntry = z.infer<typeof LinkAudienceEntrySchema>;

/** `POST /v1/links` — 201 created, or 200 reusing the folder's existing link. */
export const LinkResponseSchema = z.object({
  slug: z.string(),
  visibility: Visibility.optional(),
  passwordProtected: z.boolean().optional(),
  audience: z.array(LinkAudienceEntrySchema).optional(),
  publicComments: z.boolean().optional(),
});

/** `PUT /v1/links/:slug/access`. */
export const LinkAccessResponseSchema = z.object({
  visibility: Visibility,
  passwordProtected: z.boolean(),
  audience: z.array(LinkAudienceEntrySchema).optional(),
  publicComments: z.boolean().optional(),
});

/** `POST /v1/links/:slug/versions`. */
export const VersionUploadResponseSchema = z.object({
  files: z.number(),
  bytes: z.number(),
  /** Absolute on hosted clouds, relative in dev. */
  url: z.string(),
  /** Effective plan + version retention, from folderId-aware clouds. */
  tier: z.string().optional(),
  history: z.object({ retained: z.boolean(), versions: z.number(), pruned: z.number() }).optional(),
});

/**
 * Asked for with `accept: application/x-ndjson`, a cloud that supports it
 * answers `POST /v1/links/:slug/versions` with a 200 and one of these per
 * line: progress while it processes and stores the bundle, then a `result`
 * carrying the status and body the plain response would have had. A cloud
 * that doesn't answers plain JSON, as before.
 */
export const VERSION_UPLOAD_PROGRESS_TYPE = "application/x-ndjson";

export const VersionUploadLineSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("progress"),
    stage: z.enum(["processing", "storing"]),
    done: z.number(),
    total: z.number(),
  }),
  z.object({ type: z.literal("result"), status: z.number(), body: z.unknown() }),
]);

/** One row of `GET /v1/links`. */
export const PublishedDesignSchema = z.object({
  slug: z.string(),
  title: z.string().nullable(),
  url: z.string(),
  visibility: Visibility,
  passwordProtected: z.boolean(),
  canManage: z.boolean(),
  mine: z.boolean(),
  /** Null when the caller may not see who published it (non-managers). */
  ownerEmail: z.string().nullable().optional(),
  ownerName: z.string().nullable().optional(),
  teamName: z.string().nullable().optional(),
  audience: z.array(LinkAudienceEntrySchema).optional(),
  publicComments: z.boolean().optional(),
  /** People outside the organization this board is shared with by email. */
  guestCount: z.number().optional(),
  git: z
    .object({ repo: z.string().optional(), branch: z.string().optional() })
    .nullable()
    .optional(),
  published: z.boolean(),
  lastPublishedAt: z.string().nullable(),
});
export type CloudPublishedDesign = z.infer<typeof PublishedDesignSchema>;

export const PublishedDesignsResponseSchema = z.object({
  links: z.array(PublishedDesignSchema).optional(),
});

/** `GET /v1/teams/mine`. */
export const TeamSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** The organization's catch-all team. Absent on older clouds. */
  isDefault: z.boolean().optional(),
  /**
   * The caller's role as it applies to this team: an organization role
   * (owner, admin, member, reviewer) or "admin" for a team admin. Open-ended —
   * read it, never exhaustively switch on it.
   */
  role: z.string().optional(),
  /** Whether the caller may publish into this team. Absent on older clouds: assume yes. */
  canPublish: z.boolean().optional(),
  /** Whether the caller manages this team (its people and boards). */
  canManage: z.boolean().optional(),
});
export type CloudTeam = z.infer<typeof TeamSchema>;

export const TeamsResponseSchema = z.object({ teams: z.array(TeamSchema) });

/**
 * One person a board is shared with by email — `GET /v1/links/:slug/guests`.
 * The email and link expiry are only sent to the board's managers.
 */
export const GuestSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  email: z.string().optional(),
  createdAt: z.string(),
  lastSeenAt: z.string().nullable(),
  linkExpiresAt: z.string().nullable().optional(),
});
export type CloudGuest = z.infer<typeof GuestSchema>;

export const GuestsResponseSchema = z.object({ guests: z.array(GuestSchema) });

/**
 * `POST /v1/links/:slug/guests` and `…/:guestId/resend`. `guestUrl` comes back
 * only when the email wasn't sent (a cloud with email off), so the manager can
 * hand the link over themselves.
 */
export const GuestInviteResponseSchema = z.object({
  guest: GuestSchema,
  delivery: z.object({ sent: z.boolean(), reason: z.string().optional() }),
  guestUrl: z.string().optional(),
});
export type CloudGuestInvite = z.infer<typeof GuestInviteResponseSchema>;

/** `POST /v1/links/:slug/guests/:guestId/link` — a fresh personal link, not emailed. */
export const GuestLinkResponseSchema = z.object({ guestUrl: z.string() });

/** OAuth device flow — the auth service's shapes, not the cloud's own. */
export const DeviceCodeResponseSchema = z.object({
  device_code: z.string(),
  user_code: z.string(),
  verification_uri: z.string(),
  verification_uri_complete: z.string(),
  expires_in: z.number(),
  interval: z.number(),
});

/** The polling reply: a token, or one of the flow's defined non-answers. */
export const DeviceTokenResponseSchema = z.object({
  access_token: z.string().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});

/** `POST /v1/auth/cli-token` — the device grant exchanged for a `vlk_` token. */
export const CliTokenResponseSchema = z.object({
  token: z.string(),
  email: z.string(),
});
export type DeviceLoginResult = z.infer<typeof CliTokenResponseSchema>;

/** One generation intent, priced. `GET /v1/assets/intents`. */
/** The wire speaks micros; a person reads credits, 1,000 micros each ($0.001). */
export const MICROS_PER_CREDIT = 1_000;

/**
 * A price, charge or balance as everyone sees it: "38 credits", "11,750 credits".
 * Prices are whole credits; a tenth is kept only for a balance left over from
 * before they were.
 */
export function formatCredits(micros: number): string {
  return `${creditAmount(micros)} ${micros === MICROS_PER_CREDIT ? "credit" : "credits"}`;
}

/** The number alone ("11,750"), for a place already labelled Credits. */
export function creditAmount(micros: number): string {
  return (micros / MICROS_PER_CREDIT).toLocaleString("en-US", { maximumFractionDigits: 1 });
}

export const IntentPriceSchema = z.object({
  intent: z.string(),
  /**
   * Which list it is in: `asset` (the image pane, `generate_asset`) or
   * `sketchbook` (the kinds of image a direction is drawn as, `?group=sketchbook`).
   * A cloud from before groups sends none and lists only assets.
   */
  group: z.enum(["asset", "sketchbook"]).optional(),
  summary: z.string(),
  /** List price per asset in micros; what a run actually costs is in its reply. */
  priceMicros: z.number(),
  output: z.enum(["image", "svg"]),
  aspects: z.array(z.string()),
  defaultAspect: z.string(),
  reference: z.enum(["forbidden", "optional", "required"]),
  /**
   * What a picker shows, and the intent's limits. The cloud owns all three, so
   * no client holds its own copy; a cloud from before they were listed sends
   * none, and the cloud still enforces its limits either way.
   */
  label: z.string().optional(),
  maxPromptChars: z.number().int().optional(),
  maxReferences: z.number().int().optional(),
  /**
   * A pro intent unlocks with the organization's first credit purchase, like a
   * pro image model; `locked` says that has not happened yet.
   */
  tier: z.enum(["starter", "pro"]).optional(),
  locked: z.boolean().optional(),
});
export type IntentPrice = z.infer<typeof IntentPriceSchema>;

export const IntentCatalogResponseSchema = z.object({
  intents: z.array(IntentPriceSchema),
  maxCount: z.number().optional(),
});

/**
 * One image model a person can pick for a mood board or a page mock.
 * `GET /v1/assets/models`. The starter models carry Velloo's own names; a pro
 * model is `locked` until the account has bought credits.
 */
export const ImageModelSchema = z.object({
  id: z.string(),
  label: z.string(),
  summary: z.string(),
  tier: z.enum(["starter", "pro"]),
  intents: z.array(z.string()),
  priceMicros: z.number(),
  locked: z.boolean(),
  /**
   * The longest prompt the model takes; absent is the cloud's own ceiling.
   * Some take 3,000 characters, which a mock carrying a page's copy can pass.
   */
  maxPromptChars: z.number().int().optional(),
  /** How many images the model takes in; absent on a cloud that didn't say. */
  maxReferences: z.number().int().optional(),
});
export type ImageModel = z.infer<typeof ImageModelSchema>;

export const ImageModelsResponseSchema = z.object({
  models: z.array(ImageModelSchema),
  /** The default model per sketchbook kind; a cloud from before kinds lists moodboard and mock. */
  defaults: z.record(z.string(), z.string()),
  unlocked: z.boolean(),
});
export type ImageModels = z.infer<typeof ImageModelsResponseSchema>;

export const GeneratedAssetPayloadSchema = z.object({
  kind: z.enum(["image", "svg"]),
  dataUrl: z.string(),
});

/**
 * Asked for with `accept: application/x-ndjson`, a cloud that supports it
 * answers `POST /v1/assets/generate` with a 200 at once, a `waiting` line every
 * few seconds while the model draws, then a `result` carrying the status and
 * body the plain response would have had. Nothing on the wire for minutes is
 * what a proxy (Cloudflare gives up after 100s) or an idle timer ends. A cloud
 * that doesn't support it answers plain JSON, as before.
 */
export const GENERATE_STREAM_TYPE = "application/x-ndjson";

export const GenerateStreamLineSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("waiting") }),
  z.object({ type: z.literal("result"), status: z.number(), body: z.unknown() }),
]);

/**
 * `POST /v1/assets/generate`. The `assets` array is current; a pre-variant
 * cloud answered with one top-level `kind`/`dataUrl`, which normalizes to the
 * same thing rather than being a second code path at the call site.
 */
export const GenerateResponseSchema = z
  .object({
    id: z.string(),
    intent: z.string().optional(),
    /** The picked image model's public id, for the intents that take one. */
    model: z.string().optional(),
    chargedMicros: z.number(),
    balanceMicros: z.number(),
    assets: z.array(GeneratedAssetPayloadSchema).min(1).optional(),
    kind: z.enum(["image", "svg"]).optional(),
    dataUrl: z.string().optional(),
  })
  .transform((r, ctx) => {
    const assets =
      r.assets ?? (r.dataUrl && r.kind ? [{ kind: r.kind, dataUrl: r.dataUrl }] : null);
    if (!assets) {
      ctx.addIssue({ code: "custom", message: "no assets in the generation reply" });
      return z.NEVER;
    }
    return {
      id: r.id,
      intent: r.intent ?? "",
      ...(r.model ? { model: r.model } : {}),
      assets,
      chargedMicros: r.chargedMicros,
      balanceMicros: r.balanceMicros,
    };
  });
export type GenerateResponse = z.infer<typeof GenerateResponseSchema>;

/** `GET /v1/feedback/token-key` — the blind-signature issuer's public key. */
export const FeedbackIssuerResponseSchema = z.object({
  scheme: z.string(),
  publicKey: z.string(),
});

/** `POST /v1/feedback/tokens` — blind signatures over the submitted requests. */
export const FeedbackSignaturesResponseSchema = z.object({
  signatures: z.array(z.string()),
});
