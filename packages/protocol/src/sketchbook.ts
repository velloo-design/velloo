import {
  SketchbookBriefSchema,
  SketchbookFileSchema,
  SketchbookOutputSchema,
  SketchbookPageSchema,
  SketchbookProposalSchema,
  SketchbookScopeSchema,
  SketchbookStageSchema,
  type SketchbookSubject,
  SketchbookSubjectSchema,
} from "@velloo/schema";
import { z } from "zod";
import { ImageModelsResponseSchema, IntentPriceSchema } from "./cloud-api.ts";

/**
 * The sketchbook's wire contract: what the canvas (`/api/sketchbook`) and the
 * agent (`update_sketchbook`, `generate_sketchbook`) send, and the state both read
 * back. One schema per write, shared by the two, so the canvas and the agent
 * can't drift into editing the sketchbook differently.
 */

const slug = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]*$/, "a lowercase slug: letters, digits and dashes");

/**
 * How long each piece of the brief and of a direction may be. Together they
 * keep the longest prompt an image model is sent (a mobile mock drawn from
 * words alone) under 3,000 characters with the wording around them, the
 * shortest any starter model takes (Velloo Study and Velloo Proof), so every
 * model can draw every image; a test holds the sum to that. The copy gets most
 * of it: it is what keeps a mock about this product.
 */
export const SKETCHBOOK_LIMITS = {
  product: 200,
  page: 80,
  content: 1450,
  notes: 150,
  description: 360,
  layout: 200,
  /** A revision's ask ("more spacious"); it rides with the copy, as the layout does. */
  instruction: 300,
  /** What a close-up shows ("the pricing table"); it rides with the layout. */
  focus: 150,
  /** What to take from a reference; up to three ride with an image's prompt. */
  note: 160,
  /** A custom image in the person's words; it rides with the description. */
  ask: 300,
} as const;

/**
 * The fields whose limit is a target, not a wall: the brief's copy, its page
 * name and notes, and a direction's layout. Many image models take far longer
 * prompts, so a write past the limit is kept (with a warning), and a draw crops
 * the copy only as far as the chosen model needs. The cap is only a storage
 * bound. Notes are soft because they carry the person's own words — a custom
 * change typed on the canvas goes into them — which an agent can't shorten.
 */
const SOFT_SKETCHBOOK_FIELDS = ["content", "page", "notes", "layout"] as const;
type SoftField = (typeof SOFT_SKETCHBOOK_FIELDS)[number];
const SOFT_CAP = 4;
const isSoft = (field: keyof typeof SKETCHBOOK_LIMITS): field is SoftField =>
  (SOFT_SKETCHBOOK_FIELDS as readonly string[]).includes(field);

/** The most a field may hold: its limit, or for a soft field the storage cap above it. */
export const sketchbookMax = (field: keyof typeof SKETCHBOOK_LIMITS): number =>
  isSoft(field) ? SKETCHBOOK_LIMITS[field] * SOFT_CAP : SKETCHBOOK_LIMITS[field];

/** Fields of a brief or direction past their target length, as a warning names them. */
export function overTarget(
  values: Partial<Record<SoftField, string | undefined>>,
): { field: SoftField; length: number; limit: number }[] {
  return SOFT_SKETCHBOOK_FIELDS.flatMap((field) => {
    const length = values[field]?.length ?? 0;
    const limit = SKETCHBOOK_LIMITS[field];
    return length > limit ? [{ field, length, limit }] : [];
  });
}

const limited = (field: keyof typeof SKETCHBOOK_LIMITS, what: string) =>
  isSoft(field)
    ? z
        .string()
        .max(
          sketchbookMax(field),
          `${what} is at most ${sketchbookMax(field)} characters (aim for ${SKETCHBOOK_LIMITS[field]}: past that it is cropped for models that take shorter prompts)`,
        )
    : z
        .string()
        .max(
          SKETCHBOOK_LIMITS[field],
          `${what} is at most ${SKETCHBOOK_LIMITS[field]} characters: every image prompt carries it`,
        );

/**
 * The brief as it is written: the file's brief, held to the lengths a prompt
 * can carry. `page` is required of a page sketchbook only, which the server
 * checks against the subject.
 */
export const BriefBodySchema = SketchbookBriefSchema.extend({
  product: limited("product", "The product").min(1),
  page: limited("page", "The page").default(""),
  content: limited(
    "content",
    "The copy (keep every heading, button and label; shorten long paragraphs and lists)",
  ).default(""),
  notes: limited("notes", "The notes").default(""),
});

/** A direction to add (`title` + `description` required) or change by id. */
export const DirectionPatchSchema = z.object({
  id: slug,
  title: z.string().min(1).max(80).optional(),
  description: limited("description", "A direction's description").min(1).optional(),
  layout: limited("layout", "A direction's layout").optional(),
  dropped: z.boolean().optional(),
  picked: z.boolean().optional(),
  /** Whether a picked direction goes on from its inspiration to mocks and screens. */
  toMocks: z.boolean().optional(),
  /** Whether a direction kept for mocks goes on to the screens step. */
  toScreens: z.boolean().optional(),
  /** Whether screens are designed from a direction on the screens step. */
  toDesign: z.boolean().optional(),
  /**
   * The direction's proposed tokens: `tokens` in set_theme's dotted-path
   * form, `fonts` as set_theme declares them (Google Fonts). Null clears it.
   */
  proposal: SketchbookProposalSchema.nullable().optional(),
  /** The sketchbook's references it is drawn from, by id, replacing the list; [] clears it. */
  references: z.array(z.string()).max(3).optional(),
  /** The screen showing its layout when the look is kept. */
  sketch: z.string().min(1).max(200).nullable().optional(),
});
export type DirectionPatch = z.infer<typeof DirectionPatchSchema>;

/** An uploaded image travels as a data URL; the asset store's 5 MB limit is checked on its bytes. */
const MAX_REFERENCE_DATA = 7_000_000;

/**
 * A reference to add, or one to change by id. A new one has one source: `url`
 * (a page screenshotted by the daemon, or a capture of it when there is one),
 * `captureId` (a stored browser capture), `path` (an image already in the
 * design folder) or `data` (an image's data URL, as the canvas uploads it).
 */
export const ReferencePatchSchema = z.object({
  /** The reference to note or remove; a new one is named for its source when left out. */
  id: slug.optional(),
  url: z.string().url().max(2000).optional(),
  captureId: z.string().min(1).max(200).optional(),
  path: z.string().min(1).max(500).optional(),
  data: z.string().max(MAX_REFERENCE_DATA).optional(),
  /** What to take from it ("the colour and the big serif headlines"). */
  note: limited("note", "A reference's note").optional(),
  remove: z.boolean().optional(),
});
export type ReferencePatch = z.infer<typeof ReferencePatchSchema>;

/** The inspiration to draw for the picked directions: image kinds, and one in the person's words. */
export const InspirationSelectionSchema = z.object({
  kinds: z.array(z.string().min(1).max(40)).max(12),
  custom: limited("ask", "A custom image's description"),
});

/**
 * The kinds the inspiration step offers first, by subject; the rest of the
 * cloud's kinds go under More, less the pages, which are the mocks step's.
 */
export const TOP_INSPIRATION_KINDS = {
  page: ["moodboard", "uikit", "imagery"],
  look: ["palette", "typeposter", "moodboard"],
} as const satisfies Record<SketchbookSubject, readonly string[]>;

/** The kinds the mocks step draws, so the inspiration step leaves them out. */
export const MOCK_KINDS: readonly string[] = ["mock", "mobile"];

export const SketchbookChatBodySchema = z.strictObject({
  id: z.string().min(1).max(80),
  text: z.string().trim().min(1).max(12000),
});

/**
 * `press`: the chat takes a message only from a press in its own view (Claude
 * Desktop), so the request waits there under a button until the person sends it.
 */
export type SketchbookChatStatus = "sent" | "press" | "unavailable" | "unconfirmed" | "busy";

/** `request` names the one waiting, when the status is `press`. */
export interface SketchbookChatResult {
  status: SketchbookChatStatus;
  request?: string;
}

/** Ask after a request that waits for a press, or take it back. */
export const SketchbookChatRequestBodySchema = z.strictObject({
  id: z.string().min(1).max(80),
  request: z.string().uuid(),
  withdraw: z.boolean().optional(),
});

export const UpdateSketchbookBodySchema = z.object({
  stage: SketchbookStageSchema.optional(),
  name: z.string().max(120).optional(),
  /** "look" explores a Look on its own (no page in the brief); "page" a page. */
  subject: SketchbookSubjectSchema.optional(),
  origin: z.enum(["existing", "new"]).nullable().optional(),
  /** The page to redesign; null clears it. */
  page: SketchbookPageSchema.nullable().optional(),
  /** How many directions the agent proposes. */
  directionCount: z.number().int().min(1).max(6).optional(),
  /** `layout` keeps the app's palette and type; `custom` changes what `changes` says. */
  scope: SketchbookScopeSchema.optional(),
  changes: z.string().max(2000).optional(),
  /** The board it follows. */
  board: z.string().min(1).max(200).nullable().optional(),
  /** The Look a `layout` sketchbook keeps. */
  look: z.string().min(1).max(200).nullable().optional(),
  /** The Agent-tab session running the sketchbook (the canvas sets it). */
  agentSession: z.string().max(200).nullable().optional(),
  /** The whole brief; replaces the one there. */
  brief: BriefBodySchema.optional(),
  /** Upserts by id, in order. A new id needs a title and a description. */
  directions: z.array(DirectionPatchSchema).max(12).optional(),
  /** References to add, note or remove (see {@link ReferencePatchSchema}). */
  references: z.array(ReferencePatchSchema).max(12).optional(),
  /** Ids to delete outright, images and all (dropping keeps them). */
  removeDirections: z.array(z.string()).optional(),
  /** The inspiration picked to draw, replacing the selection there. */
  inspiration: InspirationSelectionSchema.optional(),
  mockCount: z.number().int().min(1).max(6).optional(),
  /** The image model per kind ("mock": "velloo-study"), merged into the picks there. */
  models: z.record(z.string(), z.string()).optional(),
  /** Screens designed per direction, each a different take on it. */
  screenCount: z.number().int().min(1).max(4).optional(),
  /** Leave images out of the set, or bring them back, by path. */
  images: z
    .array(z.object({ path: z.string().min(1), excluded: z.boolean() }))
    .max(48)
    .optional(),
  /** Whether the build may draw the mock's images with paid generation. */
  generateImages: z.boolean().nullable().optional(),
  /**
   * Hand the sketchbook's choices to the agent, within a cap on the credits
   * it may spend (0: draw nothing paid); null takes them back.
   */
  agentDecides: z
    .object({ maxCredits: z.number().int().min(0).max(100_000) })
    .nullable()
    .optional(),
  /**
   * Screens built from it, recorded (or rebuilt) by screen: the direction
   * each was designed from, or the image it mostly follows.
   */
  outputs: z
    .array(
      z.object({
        screen: z.string().min(1),
        image: z.string().min(1).optional(),
        direction: z.string().min(1).optional(),
      }),
    )
    .max(12)
    .optional(),
});
export type UpdateSketchbookBody = z.infer<typeof UpdateSketchbookBodySchema>;

/**
 * A sketchbook as a start sets it up, before any agent reads it: what it is
 * for (a page, a new page, something new in the person's words, a component)
 * and what the directions may change. The count of directions is not here:
 * it is picked once the brief is written.
 */
export const CreateSketchbookBodySchema = UpdateSketchbookBodySchema.pick({
  origin: true,
  page: true,
  name: true,
  subject: true,
  scope: true,
  changes: true,
  board: true,
  look: true,
}).extend({
  /** Something new for the app, in the person's words. */
  request: z.string().max(10_000).optional(),
  /** A component or region of the page to redesign, the rest of the page kept. */
  component: z.string().max(2000).optional(),
});
export type CreateSketchbookBody = z.infer<typeof CreateSketchbookBodySchema>;

const kindArg = z.string().min(1).max(40);

export const ReviseSchema = z.object({
  image: z.string().min(1),
  instruction: limited("instruction", "A revision's ask").min(1),
});

export const GenerateSketchbookBodySchema = z.object({
  /**
   * What to draw, one of the kinds the cloud lists (`get_sketchbook`'s
   * `kinds`): moodboard, mock, and on a current cloud palette, typeposter,
   * uikit, imagery, icons, mobile, detail.
   */
  kind: kindArg,
  /** One of the kind's aspects ("3:2"); default the kind's own. */
  aspect: z.string().max(10).optional(),
  /** For `detail`: what the close-up shows; default the page's hero. */
  focus: limited("focus", "A close-up's focus").optional(),
  /** For `custom`: what to draw, in the direction's look ("the product on a desk at night"). */
  ask: limited("ask", "A custom image's description").optional(),
  /** Which directions. Default: the picked ones still in the running. */
  directions: z.array(z.string()).max(12).optional(),
  /** Images per direction; default the sketchbook's `mockCount` for mocks and revisions, else one. */
  count: z.number().int().min(1).max(6).optional(),
  /** An image model's public id; default the sketchbook's pick, then the cloud's. */
  model: z.string().max(80).optional(),
  /**
   * Redraw one image with a change ("more spacious"): it goes to the model as
   * the one to revise, and `count` new versions land beside it. `image` names
   * it (of any kind), `kind` is its kind, and the direction is its own.
   */
  revise: ReviseSchema.optional(),
});
export type GenerateSketchbookBody = z.infer<typeof GenerateSketchbookBodySchema>;

/**
 * The two nudges every image offers beside a change in words: the same image
 * pushed further, or calmed down, without becoming another direction.
 */
export const REVISION_NUDGES = {
  bolder:
    "Make it bolder: stronger contrast, more saturated colour, larger and heavier display type, and a more confident composition with fewer, bigger elements. Keep the same palette family, typefaces and subject.",
  quieter:
    "Make it quieter: softer and more muted colour, more white space, lighter type weights, fewer decorative elements and a calmer, more restrained composition. Keep the same palette family, typefaces and subject.",
} as const;

/** A direction's images of one kind being drawn right now, so every open canvas can show them. */
export const SketchbookPendingSchema = z.object({
  direction: z.string(),
  kind: z.string(),
  /** How many are still to land: it counts down as each one does, or fails. */
  count: z.number().int(),
  /**
   * The draw was stopped: the images not yet sent are dropped, and `count`
   * is the ones the image model already has, which still land (and are paid for).
   */
  stopping: z.boolean().optional(),
});
export type SketchbookPending = z.infer<typeof SketchbookPendingSchema>;

/**
 * One image that couldn't be drawn, kept (until the daemon restarts) where it
 * would have been, with the draw that retries it.
 */
export const SketchbookFailureSchema = z.object({
  id: z.string(),
  direction: z.string(),
  kind: z.string(),
  message: z.string(),
  retry: GenerateSketchbookBodySchema,
});
export type SketchbookFailure = z.infer<typeof SketchbookFailureSchema>;

/**
 * Hand the directions kept on the screens step (`toDesign`) to the agent to
 * design screens from: each one's Look and the board pinned to it are made,
 * if they aren't there.
 */
export const BuildSketchbookBodySchema = z.object({
  /**
   * The directions to design from, by id: each is kept and the others are
   * set aside. Left out, the ones already kept (`toDesign`).
   */
  directions: z.array(z.string()).min(1).max(12).optional(),
  /** Whether the screens may draw paid images; left out, as it was. */
  generateImages: z.boolean().optional(),
  /** Screens per direction; default the sketchbook's `screenCount`. */
  count: z.number().int().min(1).max(4).optional(),
  /** Extra guidance from the person, sent to the agent with the build; left out, as it was. */
  instructions: z.string().max(2000).optional(),
});
export type BuildSketchbookBody = z.infer<typeof BuildSketchbookBodySchema>;

/** One colour pair of a proposal, scored as `score_theme_contrast` scores a theme's. */
export const ContrastPairSchema = z.object({
  label: z.string(),
  mode: z.enum(["light", "dark"]),
  fg: z.string(),
  bg: z.string(),
  ratio: z.number(),
  tier: z.enum(["AAA", "AA", "AAlarge", "Fail"]),
});
export type ContrastPair = z.infer<typeof ContrastPairSchema>;

/**
 * `GET /api/sketchbook/proposal?sketchbook=&direction=`: a direction's proposal
 * applied to the design's theme in memory, scored. `problem` when it no longer
 * applies (a token the theme lost).
 */
export const ProposalCheckSchema = z.object({
  contrast: z.array(ContrastPairSchema),
  problem: z.string().optional(),
});
export type ProposalCheck = z.infer<typeof ProposalCheckSchema>;

/** One sketchbook in the design's list. */
export const SketchbookSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  subject: SketchbookSubjectSchema,
  stage: SketchbookStageSchema,
  updatedAt: z.string().optional(),
  agentSession: z.string().nullable(),
  /** The boards its screens go on, by direction. */
  buildBoards: z.record(z.string(), z.string()),
  /** The board its layout sketches are on, which is no board to follow. */
  sketchBoard: z.string().nullable().optional(),
  /** The newest image, to show it by. */
  cover: z.string().optional(),
  directions: z.number().int(),
  images: z.number().int(),
});
export type SketchbookSummary = z.infer<typeof SketchbookSummarySchema>;

/** `GET /api/sketchbook`: every sketchbook, the most recently changed first. */
export const SketchbookListSchema = z.object({
  sketchbooks: z.array(SketchbookSummarySchema),
});
export type SketchbookList = z.infer<typeof SketchbookListSchema>;

/** `GET /api/sketchbook/state?id=`. */
export const SketchbookStateSchema = z.object({
  id: z.string(),
  sketchbook: SketchbookFileSchema,
  pending: z.array(SketchbookPendingSchema),
  /** The images that couldn't be drawn, oldest first, until retried or dismissed. */
  failures: z.array(SketchbookFailureSchema),
  /**
   * The longest prompt each kind of image would be sent with as things
   * stand, so a model that takes fewer characters can be told apart before a
   * draw rather than refused during one.
   */
  promptChars: z.record(z.string(), z.number().int()),
  /** Why the sketchbook's file couldn't be read; `sketchbook` is then empty. */
  problem: z.string().optional(),
});
export type SketchbookState = z.infer<typeof SketchbookStateSchema>;

/**
 * Where a screen came from: the sketchbook output that names it, read from the
 * sketchbooks rather than stored on the screen. `stale` when the direction drew
 * an image of the same kind after the screen was built (a new mood board, a
 * new mock, or a revision of the one it was built from); `newer` is the newest
 * of them, what Recompose builds from.
 */
export const ScreenInspirationSchema = SketchbookOutputSchema.extend({
  sketchbook: z.string(),
  /** The sketchbook's name and the direction's title, as the canvas shows them. */
  name: z.string(),
  directionTitle: z.string(),
  stale: z.boolean(),
  newer: z.string().optional(),
});
export type ScreenInspiration = z.infer<typeof ScreenInspirationSchema>;

/** A sketchbook a board came from, through its screens, its Look or being its build board. */
export const BoardInspirationSchema = z.object({
  sketchbook: z.string(),
  name: z.string(),
  /** The direction to open it at, when one is known. */
  direction: z.string().optional(),
  /** The step that shows its first image: mocks, or the inspiration. */
  step: z.enum(["inspiration", "mocks"]),
  /** The images its screens (or its Look) came from, a few at most. */
  images: z.array(z.string()),
});
export type BoardInspiration = z.infer<typeof BoardInspirationSchema>;

/** `GET /api/sketchbook/links`: every link between the sketchbooks and the boards. */
export const SketchbookLinksSchema = z.object({
  screens: z.record(z.string(), ScreenInspirationSchema),
  boards: z.record(z.string(), z.array(BoardInspirationSchema)),
  /** The boards whose Look carries more than tokens, by board id: they can be restyled. */
  looks: z.record(z.string(), z.string()),
});
export type SketchbookLinks = z.infer<typeof SketchbookLinksSchema>;

/** One generation's outcome, per image. */
export const SketchbookGenerateResultSchema = z.object({
  made: z.array(z.object({ direction: z.string(), kind: z.string(), path: z.string() })),
  failed: z.array(z.object({ direction: z.string(), message: z.string() })),
  /** What the run cost and what's left, e.g. "cost 60 credits, balance 940 credits". */
  cost: z.string().optional(),
  /** Directions whose brief copy lost its end to fit the model's prompt limit, and how many characters. */
  cropped: z.array(z.object({ direction: z.string(), characters: z.number().int() })).optional(),
});
export type SketchbookGenerateResult = z.infer<typeof SketchbookGenerateResultSchema>;

/**
 * A run's failures as one message: the same reason for every image (no credits,
 * no image provider) said once, different ones each with their direction.
 */
export function describeSketchbookFailures(
  failed: SketchbookGenerateResult["failed"],
  titleOf: (direction: string) => string = (d) => d,
): string {
  const byMessage = new Map<string, string[]>();
  for (const f of failed)
    byMessage.set(f.message, [...(byMessage.get(f.message) ?? []), f.direction]);
  if (byMessage.size === 1) return [...byMessage.keys()][0] ?? "";
  return [...byMessage]
    .map(
      ([message, ds]) =>
        `${
          ds
            .filter((d) => d !== "*")
            .map(titleOf)
            .join(", ") || "All"
        }: ${message}`,
    )
    .join("\n");
}

/** A page the sketchbook can redesign, offered on its start page. */
export const SketchbookPageOptionSchema = z.object({
  kind: z.enum(["route", "capture", "screen"]),
  page: SketchbookPageSchema,
  /** A second line: the source file, the captured URL. */
  detail: z.string().optional(),
});
export type SketchbookPageOption = z.infer<typeof SketchbookPageOptionSchema>;

/** `GET /api/sketchbook/pages`: the app's routes, its captured pages and the canvas's screens. */
export const SketchbookPagesSchema = z.object({
  pages: z.array(SketchbookPageOptionSchema),
  /** Whether the design is bound to an app that exists: only then can a page be ported from it. */
  hasApp: z.boolean(),
});
export type SketchbookPages = z.infer<typeof SketchbookPagesSchema>;

/** `GET /api/sketchbook/models`; null when the daemon isn't signed in. */
export const SketchbookModelsSchema = ImageModelsResponseSchema.nullable();

/** What each kind is called where the cloud doesn't say: an older cloud, or none. */
export const SKETCHBOOK_KIND_LABELS: Record<string, string> = {
  moodboard: "Mood board",
  mock: "Page mock",
  palette: "Palette in context",
  typeposter: "Type poster",
  uikit: "UI kit sheet",
  imagery: "Imagery style",
  icons: "Icons and motifs",
  mobile: "Mobile mock",
  detail: "Detail close-up",
  custom: "Custom image",
};

/**
 * The kinds of image a direction can be drawn as: the cloud's `sketchbook`
 * intents that Velloo has a prompt for. `listed` is false when the cloud
 * didn't list them (one from before kinds, or unreachable), and the two it
 * always drew stand in.
 */
export const SketchbookKindsSchema = z.object({
  kinds: z.array(IntentPriceSchema),
  listed: z.boolean(),
});
export type SketchbookKinds = z.infer<typeof SketchbookKindsSchema>;

/** The label a kind is shown with. */
export const kindLabel = (
  kind: string,
  kinds?: readonly { intent: string; label?: string | undefined }[],
) => kinds?.find((k) => k.intent === kind)?.label ?? SKETCHBOOK_KIND_LABELS[kind] ?? kind;
