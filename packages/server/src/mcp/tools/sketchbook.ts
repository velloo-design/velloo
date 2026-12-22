import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  BuildSketchbookBodySchema,
  type ContrastPair,
  DirectionPatchSchema,
  GenerateSketchbookBodySchema,
  MICROS_PER_CREDIT,
  overTarget,
  ReferencePatchSchema,
  type UpdateSketchbookBody,
  UpdateSketchbookBodySchema,
} from "@velloo/protocol";
import {
  EMPTY_SKETCHBOOK,
  findSketchbookImage,
  keptLook,
  type SketchbookFile,
  type SketchbookProposal,
} from "@velloo/schema";
import { z } from "zod";
import type { CloudAuth } from "../../cloud.ts";
import { themeByName } from "../../design-folder.ts";
import { fitImage, imageMime } from "../../fit-image.ts";
import { askToSignIn } from "../../free-account.ts";
import type { MutationContext } from "../../mutations/index.ts";
import { buildSketchbook } from "../../sketchbook/build.ts";
import { capLeft } from "../../sketchbook/cap.ts";
import { type SketchbookChatSession, sketchbookChatId } from "../../sketchbook/chat.ts";
import { outputStatus } from "../../sketchbook/links.ts";
import {
  briefStep,
  type NextWhere,
  nextStep,
  recordedStep,
  screensOwed,
} from "../../sketchbook/next.ts";
import { fetchSketchbookOffer, imagePrice, type SketchbookOffer } from "../../sketchbook/offer.ts";
import {
  createSketchbook,
  deleteSketchbook,
  generateSketchbook,
  listSketchbooks,
  sketchbookState,
  updateSketchbook,
} from "../../sketchbook/sketchbook.ts";
import { scoreThemeContrastBoth } from "../../theme/contrast.ts";
import {
  applyProposal,
  describeProposalError,
  failingPairs,
  proposalContrast,
} from "../../theme/proposal.ts";
import { errorResult, jsonResult, type McpContent, type McpResult, toMcp } from "./result.ts";
import { browserErrorMessage } from "./screenshot-helpers.ts";

/**
 * The sketchbook: a design's look explored in images before it is built. The
 * agent writes the brief and the directions and draws the images; the person
 * narrows them on the canvas (`?view=sketchbook`). Guide: velloo://guide/sketchbook.
 */

/**
 * The brief's copy, page and notes and a direction's layout past their target:
 * kept, and cropped (the copy) only for a model that takes shorter prompts.
 */
function longFields(body: UpdateSketchbookBody): string[] {
  const over = [
    ...(body.brief ? overTarget(body.brief) : []).map((o) => ({ ...o, of: "brief" })),
    ...(body.directions ?? []).flatMap((d) =>
      overTarget({ layout: d.layout }).map((o) => ({ ...o, of: `direction ${d.id}` })),
    ),
  ];
  return over.map((o) =>
    o.field === "notes"
      ? `${o.of} notes are ${o.length} characters, over the ${o.limit} every image model takes whole: kept, and a model that takes shorter prompts gets that much less of the page's copy. Shorten them unless they are the person's own words.`
      : `${o.of} ${o.field} is ${o.length} characters, over the ${o.limit} every image model takes whole: kept, and its end cropped for a model that takes shorter prompts. Shorten it to keep control of what is cut.`,
  );
}

/**
 * The pairs the app's own theme already has under AA, when the person asked to
 * keep its look (`scope` layout, or custom): a proposal that carries them over
 * does as asked, so they aren't the agent's to fix. An eval run told to copy
 * the theme unchanged was told three times to fix its pairs.
 */
function keptPairs(ctx: MutationContext, sketchbook: SketchbookFile): ContrastPair[] {
  if (sketchbook.scope === "all") return [];
  return failingPairs(scoreThemeContrastBoth(themeByName(ctx.folder)));
}

/**
 * A proposal's colour pairs under AA, as the agent fixes them: scored on the
 * design's theme with the proposal applied, the way score_theme_contrast scores.
 * A pair `kept` from the app's theme, at its ratio, is left out.
 */
function underAA(
  ctx: MutationContext,
  proposal: SketchbookProposal,
  kept: readonly ContrastPair[] = [],
) {
  const scored = proposalContrast(themeByName(ctx.folder), proposal);
  if (!scored.ok) return { problem: describeProposalError(scored.error) };
  const own = (p: ContrastPair) =>
    kept.some(
      (k) => k.mode === p.mode && k.label === p.label && Math.abs(k.ratio - p.ratio) < 0.05,
    );
  return failingPairs(scored.value)
    .filter((p) => !own(p))
    .map((p) => ({ pair: p.label, mode: p.mode, ratio: p.ratio }));
}

/** Every leaf path where two values differ, `colors.primary.DEFAULT`, in order. */
function changedLeaves(a: unknown, b: unknown, path: string): string[] {
  const isObject = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === "object" && !Array.isArray(v);
  // A group one side lacks reads as empty: applying no fonts may still add `{}`.
  if (a === undefined && isObject(b)) return changedLeaves({}, b, path);
  if (b === undefined && isObject(a)) return changedLeaves(a, {}, path);
  // A colour written as a string is that pair's DEFAULT.
  if (typeof a === "string" && isObject(b)) return changedLeaves({ DEFAULT: a }, b, path);
  if (typeof b === "string" && isObject(a)) return changedLeaves(a, { DEFAULT: b }, path);
  if (!isObject(a) || !isObject(b)) {
    // A font stack is its first family: `"Inter", sans-serif` is Inter.
    const norm = (v: unknown) =>
      typeof v !== "string"
        ? v
        : path.startsWith("typography.fontFamily")
          ? (v.split(",")[0] ?? "").replace(/["']/g, "").trim().toLowerCase()
          : v.trim().toLowerCase();
    return norm(a) === norm(b) ? [] : [path];
  }
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) =>
    changedLeaves(a[key], b[key], `${path}.${key}`),
  );
}

/**
 * With a custom change, a proposal keeps the kept Look's colours and fonts
 * except where the change needs others. A model asked for a new hero still
 * proposed a whole new palette; saying which tokens moved lets it check that
 * against what the person asked for, rather than finding out at the build.
 */
function customDrift(ctx: MutationContext, sketchbook: SketchbookFile, ids: Set<string>): string[] {
  const changes = sketchbook.changes.trim();
  if (sketchbook.scope !== "custom" || !changes) return [];
  const look = keptLook(sketchbook);
  const base = themeByName(ctx.folder, look);
  return sketchbook.directions.flatMap((d) => {
    if (d.dropped || !d.proposal || !ids.has(d.id)) return [];
    const applied = applyProposal(base, d.proposal);
    if (!applied.ok) return [];
    const moved = [
      ...changedLeaves(base.colors, applied.value.colors, "colors"),
      ...changedLeaves(base.colorsDark, applied.value.colorsDark, "colorsDark"),
      ...changedLeaves(
        base.typography?.fontFamily,
        applied.value.typography?.fontFamily,
        "typography.fontFamily",
      ),
    ];
    if (moved.length === 0) return [];
    const listed =
      moved.slice(0, 6).join(", ") + (moved.length > 6 ? `, +${moved.length - 6} more` : "");
    return [
      `direction ${d.id}'s proposal changes ${moved.length} of the Look "${look}"'s colours and fonts (${listed}), and the person asked to change only this: "${changes}". Keep the Look's values unless that change needs others.`,
    ];
  });
}

/** The directions whose proposal has pairs under AA, which `next` tells the agent to fix. */
function failingAA(ctx: MutationContext, sketchbook: SketchbookFile): string[] {
  const kept = keptPairs(ctx, sketchbook);
  return sketchbook.directions.flatMap((d) => {
    if (d.dropped || !d.proposal) return [];
    const under = underAA(ctx, d.proposal, kept);
    return Array.isArray(under) && under.length > 0 ? [d.id] : [];
  });
}

/** The sketchbook with each image's file on disk, which the agent opens to look at it. */
function withFiles(ctx: MutationContext, sketchbook: SketchbookFile) {
  const file = (path: string) => join(ctx.folder.root, path);
  const kept = keptPairs(ctx, sketchbook);
  const decides = sketchbook.agentDecides;
  return {
    ...sketchbook,
    agentDecides: decides && {
      maxCredits: decides.maxCredits,
      creditsLeft: capLeft(decides) / MICROS_PER_CREDIT,
    },
    directions: sketchbook.directions.map((d) => ({
      ...d,
      images: d.images.map((i) => ({ ...i, file: file(i.path) })),
      ...(d.proposal ? { underAA: underAA(ctx, d.proposal, kept) } : {}),
    })),
    references: sketchbook.references.map((r) => ({ ...r, file: file(r.path) })),
    outputs: sketchbook.outputs.map((o) => ({ ...o, ...outputStatus(sketchbook, o) })),
  };
}

const ID_ARG = z.string().optional().describe("Which sketchbook; default the one changed last");

/**
 * What the agent writes: the brief and the directions, and the person's own
 * choices when they say them in the chat rather than on the canvas. A person
 * who never opens the canvas (Claude Desktop's chat) has no other way to make
 * them. Left to the canvas are the Agent-tab session and a pasted image's data.
 */
const {
  agentSession: _session,
  references: _references,
  ...AGENT_UPDATE
} = UpdateSketchbookBodySchema.shape;
const PERSONS_CHOICE = "The person's, only as they said it.";
const AGENT_REFERENCE = ReferencePatchSchema.omit({ data: true });

/** The sketchbook a call means: the one named, else the one changed last. */
async function resolveId(root: string, id: string | undefined): Promise<string | null> {
  return id ?? (await listSketchbooks(root))[0]?.id ?? null;
}

/** Why no image can be drawn now, and what the person can do about it. */
const cannotDraw = (offer: SketchbookOffer): string =>
  offer.signedOut
    ? `Drawing images needs the person signed in. ${askToSignIn()} Everything else works without it.`
    : (offer.problem ?? "");

/**
 * What every image in one result may come to, base64-encoded: a mood board can
 * be several megabytes, and a chat client with no file to open instead has
 * only this. Larger ones are shrunk to their share of it.
 */
const INLINE_BUDGET = 1_000_000;
/** With no browser to shrink it in, the largest image sent as it is. */
const MAX_UNSHRUNK_BYTES = 3 * 1024 * 1024;

/** An image for a result: as it is when it is small enough, else drawn smaller. */
async function inlineImage(
  path: string,
  bytes: Buffer,
  budget: number,
): Promise<McpContent | string> {
  const mimeType = imageMime(path);
  let why = "it couldn't be made small enough to send";
  try {
    const fitted = await fitImage(bytes, mimeType, budget);
    if (fitted) return { type: "image", ...fitted };
  } catch (e) {
    why = browserErrorMessage(e) ?? (e instanceof Error ? e.message : String(e));
  }
  if (bytes.length <= MAX_UNSHRUNK_BYTES) {
    return { type: "image", data: bytes.toString("base64"), mimeType };
  }
  return `"${path}" is ${(bytes.length / 1048576).toFixed(1)} MB and can't be inlined: ${why}`;
}

export function registerSketchbookTools(
  mcp: McpServer,
  ctx: MutationContext,
  cloud: CloudAuth | undefined,
  /** `inline`: the client draws MCP App views, so `show_sketchbook` is there to send the person to. */
  where: NextWhere & { inCanvas?: boolean; chat?: SketchbookChatSession | undefined } = {},
): void {
  mcp.registerTool(
    "get_sketchbook",
    {
      description:
        "Read the sketchbook: the brief, the person's `references`, the directions and their images (each with its `file` on disk: open it to look), the `kinds` the cloud draws with the credits one image costs, and `next`, what to do now. Guide: velloo://guide/sketchbook.",
      inputSchema: {
        id: ID_ARG,
        inline: z
          .array(z.string())
          .max(3)
          .optional()
          .describe("Image paths to also return inline, to look at without opening a file"),
        models: z.boolean().optional().describe("List the image models and their prices too"),
      },
    },
    async (args): Promise<McpResult> => {
      const root = ctx.folder.root;
      const id = await resolveId(root, args.id);
      const state = id ? await sketchbookState(root, id) : null;
      if (!state) {
        return args.id
          ? errorResult(`get_sketchbook: there's no sketchbook "${args.id}".`)
          : jsonResult({
              sketchbook: null,
              next: `There's no sketchbook yet: update_sketchbook starts one, as the person can on the canvas (?view=sketchbook). The brief goes in first and alone, with no direction beside it. Where you can't read their code, write it from the copy they give you, or ask for it. ${briefStep(EMPTY_SKETCHBOOK)}`,
            });
      }
      if (state.problem) return errorResult(`get_sketchbook: ${state.problem}`);
      const images: McpContent[] = [];
      for (const path of args.inline ?? []) {
        const known =
          findSketchbookImage(state.sketchbook, path) !== undefined ||
          state.sketchbook.references.some((r) => r.path === path);
        if (!known) return errorResult(`get_sketchbook: "${path}" isn't a sketchbook image.`);
        const bytes = await readFile(join(ctx.folder.root, path)).catch(() => null);
        if (!bytes) return errorResult(`get_sketchbook: "${path}" is missing on disk.`);
        const budget = Math.floor(INLINE_BUDGET / (args.inline?.length ?? 1));
        const image = await inlineImage(path, bytes, budget);
        if (typeof image === "string") return errorResult(`get_sketchbook: ${image}`);
        images.push(image);
      }
      const others = (await listSketchbooks(root))
        .filter((o) => o.id !== state.id)
        .map((o) => ({ id: o.id, name: o.name, stage: o.stage }));
      const offer = await fetchSketchbookOffer(cloud);
      const body = {
        ...state,
        sketchbook: withFiles(ctx, state.sketchbook),
        kinds: offer.kinds.map((k) => {
          const price = imagePrice(offer, state.sketchbook, k.intent);
          return {
            kind: k.intent,
            label: k.label,
            aspects: k.aspects,
            ...(price === undefined ? {} : { credits: price / MICROS_PER_CREDIT }),
          };
        }),
        ...(offer.problem ? { cannotDraw: cannotDraw(offer) } : {}),
        ...(args.models
          ? {
              models: offer.models.map((m) => ({
                id: m.id,
                label: m.label,
                credits: m.priceMicros / MICROS_PER_CREDIT,
                kinds: m.intents,
                ...(m.locked ? { locked: "needs a first credit purchase" } : {}),
              })),
            }
          : {}),
        ...(others.length ? { others } : {}),
        next: nextStep(state, where, failingAA(ctx, state.sketchbook)),
      };
      return { content: [{ type: "text", text: JSON.stringify(body) }, ...images] };
    },
  );

  mcp.registerTool(
    "update_sketchbook",
    {
      description:
        "Write the sketchbook, starting one if there is none: the `brief` (product, page, its real copy top to bottom), `directions` (a new one needs `title`, `description` — the look in words an image model can draw, palette in hex — and `layout`), `stage`, and `references` the person likes (`{ url | path, note }`). Each direction's `proposal` (set_theme's tokens + fonts) is answered with its pairs under AA. Under `scope: \"layout\"` a direction has no proposal; its `sketch` is a screen you compose. Choices the person makes in the chat go here too, never ones you make for them: `directionCount`, `scope`, `changes`, `picked` and `dropped`, `inspiration`, `models`, `mockCount`, `screenCount`, `generateImages`.",
      inputSchema: {
        id: ID_ARG,
        new: z.boolean().optional().describe("Start another sketchbook beside the ones there"),
        ...AGENT_UPDATE,
        generateImages: AGENT_UPDATE.generateImages.describe(PERSONS_CHOICE),
        agentDecides: AGENT_UPDATE.agentDecides.describe(
          "Only when the person hands you the choices, with the credits they allow; null once done",
        ),
        directions: z
          .array(DirectionPatchSchema)
          .max(12)
          .optional()
          .describe("Upserted by id; `{ id, dropped: true }` drops one"),
        references: z.array(AGENT_REFERENCE).max(12).optional(),
      },
    },
    async ({ id: named, new: another, ...args }, request) => {
      const root = ctx.folder.root;
      const body = UpdateSketchbookBodySchema.omit({ agentSession: true }).parse(args);
      if (another && named) {
        return errorResult(
          "update_sketchbook: `new` starts a sketchbook and `id` names one that exists; send one.",
        );
      }
      let id = another ? null : await resolveId(root, named);
      const starting = id === null;
      if (id === null) {
        // Only what a start can't take back later: a Look's origin is read from the app here.
        const made = await createSketchbook(ctx, {
          ...(body.subject ? { subject: body.subject } : {}),
          ...(where.inCanvas ? {} : { startedInChat: true }),
        });
        if (!made.ok) return toMcp(made);
        id = made.value.id;
      }
      const r = await updateSketchbook(ctx, id, body);
      if (!r.ok) {
        // A refused first write leaves no empty sketchbook behind for the next one to find.
        if (starting) await deleteSketchbook(ctx, id);
        return toMcp(r);
      }
      const state = await sketchbookState(root, id);
      if (starting) where.chat?.started(id, sketchbookChatId(request._meta));
      const proposed = new Set(body.directions?.filter((p) => p.proposal).map((p) => p.id));
      const kept = keptPairs(ctx, r.value);
      // The last screen recorded, or the choices handed back with every one designed:
      // `nextStep` would ask for them all over again.
      const finished =
        (body.outputs !== undefined || body.agentDecides === null) &&
        r.value.stage === "screens" &&
        !r.value.agentDecides &&
        r.value.outputs.length > 0 &&
        screensOwed(r.value) === 0;
      const warnings = [...longFields(body), ...customDrift(ctx, r.value, proposed)];
      return jsonResult({
        id,
        stage: r.value.stage,
        directions: r.value.directions.map((d) => ({
          id: d.id,
          title: d.title,
          dropped: d.dropped,
          ...(d.proposal && proposed.has(d.id) ? { underAA: underAA(ctx, d.proposal, kept) } : {}),
        })),
        ...(warnings.length > 0 ? { warnings } : {}),
        ...(state
          ? {
              next: finished
                ? recordedStep(state, where)
                : nextStep(state, where, failingAA(ctx, state.sketchbook)),
            }
          : {}),
      });
    },
  );

  mcp.registerTool(
    "build_sketchbook",
    {
      description:
        "Go on to screens: make each kept direction's Look and the board its screens go on, then follow `next`. The canvas's Build, so call it once the person says which `directions` to design from. `generateImages` is whether they allow paid images.",
      inputSchema: {
        id: ID_ARG,
        ...BuildSketchbookBodySchema.shape,
        instructions: BuildSketchbookBodySchema.shape.instructions.describe(
          "What the person added for the screens, in their words; leave your own plans out",
        ),
      },
    },
    async ({ id: named, ...args }) => {
      const root = ctx.folder.root;
      const id = await resolveId(root, named);
      if (!id) return errorResult("build_sketchbook: there's no sketchbook yet.");
      const r = await buildSketchbook(ctx, id, BuildSketchbookBodySchema.parse(args));
      if (!r.ok) return toMcp(r);
      const state = await sketchbookState(root, id);
      return jsonResult({
        id,
        boards: r.value.boards,
        looks: r.value.looks,
        ...(state ? { next: nextStep(state, where, failingAA(ctx, state.sketchbook)) } : {}),
      });
    },
  );

  mcp.registerTool(
    "generate_sketchbook",
    {
      description:
        "Draw sketchbook images — **paid from the user's credits**: relay the returned cost and balance. `kind` is moodboard, mock or another of get_sketchbook's `kinds`; `revise: { image, instruction }` redraws one image with a change. Do it when the person asks, having told them the price (get_sketchbook's `kinds`), and pass `model` only when they picked one.",
      inputSchema: { id: ID_ARG, ...GenerateSketchbookBodySchema.shape },
    },
    async ({ id: named, ...args }) => {
      const root = ctx.folder.root;
      const id = await resolveId(root, named);
      if (!id) return errorResult("generate_sketchbook: there's no sketchbook yet.");
      const r = await generateSketchbook(ctx, cloud, id, GenerateSketchbookBodySchema.parse(args), {
        byAgent: true,
      });
      if (!r.ok) return toMcp(r);
      const state = await sketchbookState(root, id);
      const paths = r.value.made.map((m) => m.path).slice(0, 3);
      return jsonResult({
        ...r.value,
        // Said with the paths: an agent in a chat app took them for files it couldn't open.
        ...(paths.length > 0
          ? { toLook: `get_sketchbook { id: "${id}", inline: ${JSON.stringify(paths)} }` }
          : {}),
        ...(state ? { next: nextStep(state, where, failingAA(ctx, state.sketchbook)) } : {}),
      });
    },
  );
}
