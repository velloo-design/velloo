import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import {
  type GenerateSketchbookBody,
  kindLabel,
  MICROS_PER_CREDIT,
  MOCK_KINDS,
  ReviseSchema,
  type SketchbookGenerateResult,
  type SketchbookState,
} from "@velloo/protocol";
import { chromiumInstallCmd } from "@velloo/renderer";
import type { Result } from "@velloo/result";
import {
  designDirections,
  findSketchbookImage,
  keepsLook,
  keptLook,
  type Screen,
  type SketchbookDirection,
  type SketchbookFile,
  type SketchbookProposal,
  sketchbookName,
  type Theme,
} from "@velloo/schema";
import { z } from "zod";
import type { CloudAuth } from "../cloud.ts";
import { resolveNamedTheme } from "../design-folder.ts";
import { fitImage, imageMime } from "../fit-image.ts";
import { howToSignIn } from "../free-account.ts";
import type { CanvasBundler } from "../live/canvas-bundler.ts";
import type { LiveBundler } from "../live/component-bundler.ts";
import type { MutationError } from "../mutations/errors.ts";
import type { MutationContext } from "../mutations/index.ts";
import { buildSketchbook } from "../sketchbook/build.ts";
import { type SketchbookChatSession, sketchbookChatId } from "../sketchbook/chat.ts";
import { drawQuote, fetchSketchbookOffer, type SketchbookOffer } from "../sketchbook/offer.ts";
import {
  dismissSketchbookFailure,
  generateSketchbook,
  listSketchbooks,
  proposalTheme,
  retrySketchbookFailure,
  sketchbookState,
  stopSketchbookDraws,
  updateSketchbook,
} from "../sketchbook/sketchbook.ts";
import { classNamesIn, specimenScreen } from "../specimen.ts";
import type { TailwindJit } from "../styles/tailwind-jit.ts";
import { APP_ONLY, MCP_APP_MIME } from "./apps.ts";
import { captureWithin, IMAGE_BASE64_BUDGET } from "./apps-capture.ts";
import { SKETCHBOOK_VIEW_HTML } from "./apps-sketchbook-view.ts";
import { errorResult, type McpResult, toMcp } from "./tools/result.ts";
import {
  browserErrorMessage,
  makeCanvasBundle,
  makeLiveUrl,
  renderForCapture,
} from "./tools/screenshot-helpers.ts";

/*
 * `show_sketchbook`: the sketchbook inline in the conversation, for someone
 * who never opens the canvas. The person reads the brief, compares the
 * directions, draws images at a price they can see and hands the ones they
 * keep to the agent, all through app-only tool calls the host relays (see
 * apps.ts). It writes through the functions the canvas and the agent's own
 * tools do, so a choice made here is the same choice made anywhere.
 */

export const SKETCHBOOK_VIEW_URI = "ui://velloo/sketchbook-view.html";

/** A card's picture: small enough that a dozen load without a wait. */
const THUMB = { budget: 45_000, side: 560, scale: 0.4 } as const;
/** The specimen's own width on the canvas. */
const SPECIMEN = { w: 1280, h: 900 };
/** Prices are read again this long after the last look, and always before a draw. */
const OFFER_MS = 60_000;
const CACHED_IMAGES = 60;

const ROLES = ["background", "foreground", "primary", "secondary", "accent", "muted"];

/** The colours a proposal gives one scheme, for a card to show before its specimen has drawn. */
function swatches(proposal: SketchbookProposal, scheme: "colors" | "colorsDark"): string[] {
  return ROLES.flatMap((role) => {
    const value =
      proposal.tokens[`${scheme}.${role}.DEFAULT`] ?? proposal.tokens[`${scheme}.${role}`];
    return typeof value === "string" ? [value] : [];
  });
}

/** Kept all the way through: the view has one Keep where the canvas has one per step. */
const isKept = (d: SketchbookDirection): boolean =>
  !d.dropped && d.picked && d.toMocks && d.toScreens && d.toDesign;

/** Changes when a screen does, so the view asks for its picture again. */
const drawnFrom = (ctx: MutationContext, screenId: string): string =>
  Bun.hash(JSON.stringify(ctx.folder.screens.get(screenId) ?? null)).toString(36);

/** What the view draws from: the sketchbook cut to what it shows, and what each draw would cost. */
function viewOf(ctx: MutationContext, state: SketchbookState, offer: SketchbookOffer) {
  const { sketchbook } = state;
  const kept = keepsLook(sketchbook);
  const label = (kind: string) => kindLabel(kind, offer.kinds);
  const keptIds = sketchbook.directions.filter(isKept).map((d) => d.id);
  const draws = offer.kinds
    // A kept look has nothing to show in a mood board or a palette; its mocks are the pages.
    .filter((k) => !kept || MOCK_KINDS.includes(k.intent))
    // A custom image is drawn from the person's words, which this view doesn't ask for.
    .filter((k) => k.intent !== "custom" || sketchbook.inspiration.custom.trim() !== "")
    .flatMap((k) => {
      // What the cards show as kept, whichever step set another aside.
      const body = { kind: k.intent, directions: keptIds };
      const { images, micros } = drawQuote(offer, sketchbook, body);
      if (images === 0 || micros === undefined) return [];
      return [
        {
          kind: k.intent,
          label: label(k.intent),
          images,
          credits: micros / MICROS_PER_CREDIT,
          directions: keptIds,
        },
      ];
    });
  const decides = sketchbook.agentDecides;
  return {
    id: state.id,
    name: sketchbookName(sketchbook),
    stage: sketchbook.stage,
    subject: sketchbook.subject,
    scope: sketchbook.scope,
    keepsLook: kept ? keptLook(sketchbook) : null,
    deciding: decides && {
      maxCredits: decides.maxCredits,
      spentCredits: decides.spentMicros / MICROS_PER_CREDIT,
    },
    brief: sketchbook.brief,
    directionCount: sketchbook.directionCount,
    screenCount: sketchbook.screenCount,
    designing: screensOwed(sketchbook),
    directions: sketchbook.directions.map((d) => ({
      id: d.id,
      title: d.title,
      description: d.description,
      layout: d.layout,
      kept: isKept(d),
      /** Whether it can be judged yet: its tokens, or the sketch of its layout. */
      ready: kept ? d.sketch !== null : d.proposal !== null,
      ...(kept && d.sketch ? { drawn: drawnFrom(ctx, d.sketch) } : {}),
      ...(d.proposal && !kept
        ? {
            light: swatches(d.proposal, "colors"),
            dark: swatches(d.proposal, "colorsDark"),
            fonts: [...new Set(d.proposal.fonts.map((f) => f.family))],
          }
        : {}),
      images: d.images.map((i) => {
        const revise = { image: i.path, instruction: "-" };
        const price = drawQuote(offer, sketchbook, { kind: i.kind, count: 1, revise }).micros;
        return {
          path: i.path,
          kind: i.kind,
          label: label(i.kind),
          ...(i.instruction ? { instruction: i.instruction } : {}),
          ...(price === undefined ? {} : { redraw: price / MICROS_PER_CREDIT }),
        };
      }),
      screens: sketchbook.outputs.flatMap((o) => {
        const screen = o.direction === d.id ? ctx.folder.screens.get(o.screen) : undefined;
        return screen
          ? [{ id: screen.id, name: screen.name || screen.id, drawn: drawnFrom(ctx, screen.id) }]
          : [];
      }),
    })),
    pending: state.pending,
    failures: state.failures.map((f) => {
      const price = drawQuote(offer, sketchbook, f.retry).micros;
      return {
        id: f.id,
        direction: f.direction,
        label: label(f.kind),
        message: f.message,
        ...(price === undefined ? {} : { credits: price / MICROS_PER_CREDIT }),
      };
    }),
    draws,
    ...(offer.problem
      ? {
          cannotDraw: offer.signedOut
            ? `Drawing images needs a Velloo account. ${howToSignIn()}`
            : offer.problem,
        }
      : {}),
  };
}

/** Screens the agent was asked for, on boards already made for them, that aren't designed yet. */
function screensOwed(sketchbook: SketchbookFile): number {
  if (sketchbook.stage !== "screens") return 0;
  return designDirections(sketchbook)
    .filter((d) => sketchbook.buildBoards[d.id] !== undefined)
    .reduce((n, d) => {
      const built = sketchbook.outputs.filter((o) => o.direction === d.id).length;
      return n + Math.max(0, sketchbook.screenCount - built);
    }, 0);
}

const credits = z.number().min(0);
const ACTIONS = z.discriminatedUnion("do", [
  z.object({
    do: z.literal("propose"),
    count: z.number().int().min(1).max(6),
    scope: z.enum(["all", "layout"]).optional(),
  }),
  z.object({ do: z.literal("keep"), direction: z.string(), keep: z.boolean() }),
  z.object({ do: z.literal("decide"), maxCredits: z.number().int().min(0).max(100_000) }),
  z.object({ do: z.literal("take-over") }),
  z.object({
    do: z.literal("draw"),
    kind: z.string(),
    directions: z.array(z.string()).min(1).max(12).optional(),
    revise: ReviseSchema.optional(),
    /** The price the person saw on the button they pressed. */
    credits,
  }),
  z.object({ do: z.literal("retry"), failure: z.string(), credits }),
  z.object({ do: z.literal("dismiss"), failure: z.string() }),
  z.object({ do: z.literal("stop") }),
  z.object({
    do: z.literal("build"),
    count: z.number().int().min(1).max(4),
    generateImages: z.boolean(),
  }),
]);
type Action = z.infer<typeof ACTIONS>;

type DrawStart = (onStart: () => void) => Promise<Result<SketchbookGenerateResult, MutationError>>;

/**
 * Start a draw and answer once it is under way, or with why it isn't: it takes
 * minutes, longer than a host waits on a tool call, and the view follows it
 * through `pending` and `failures` like the canvas does.
 */
async function started(draw: DrawStart): Promise<McpResult | null> {
  let begun = () => {};
  const under = new Promise<null>((resolve) => {
    begun = () => resolve(null);
  });
  const running = draw(begun);
  running.catch((e) => console.error("velloo: a sketchbook draw failed", e));
  const first = await Promise.race([under, running]);
  return first && !first.ok ? toMcp(first) : null;
}

export function registerSketchbookViewApp(
  mcp: McpServer,
  ctx: MutationContext,
  cloud: CloudAuth | undefined,
  jit: TailwindJit,
  bundler: LiveBundler,
  canvasBundler: CanvasBundler,
  assetOrigin: string | undefined,
  findBrowser: () => Promise<string | null>,
  chat?: SketchbookChatSession,
): void {
  const root = ctx.folder.root;
  const liveUrl = makeLiveUrl(ctx, bundler);
  const canvasBundle = makeCanvasBundle(ctx, canvasBundler);
  const uiMeta = { ui: { prefersBorder: true } };

  let offer: { at: number; value: Promise<SketchbookOffer> } | null = null;
  const offerNow = (fresh = false) => {
    if (fresh || !offer || Date.now() - offer.at > OFFER_MS) {
      offer = { at: Date.now(), value: fetchSketchbookOffer(cloud) };
    }
    return offer.value;
  };

  const images = new Map<string, { data: string; mimeType: string }>();
  const remember = (key: string, image: { data: string; mimeType: string }) => {
    images.set(key, image);
    const oldest = images.keys().next().value;
    if (images.size > CACHED_IMAGES && oldest !== undefined) images.delete(oldest);
    return image;
  };

  const stateResult = async (id: string, since?: string): Promise<McpResult> => {
    const state = await sketchbookState(root, id);
    if (!state) return errorResult("This sketchbook was deleted.");
    if (state.problem) return errorResult(state.problem);
    const body = viewOf(ctx, state, await offerNow());
    const version = Bun.hash(JSON.stringify(body)).toString(36);
    return {
      content: [{ type: "text", text: since === version ? "unchanged" : `sketchbook ${version}` }],
      structuredContent: since === version ? { version, unchanged: true } : { version, ...body },
    };
  };

  /** A screen or specimen as a picture, kept until what it is drawn from changes. */
  const picture = async (
    screen: Screen,
    theme: Theme,
    dark: boolean,
    large: boolean,
  ): Promise<{ data: string; mimeType: string } | null> => {
    const key = Bun.hash(
      JSON.stringify([
        screen,
        theme,
        dark,
        large,
        [...ctx.folder.snippets.values()],
        ctx.folder.config.extensions,
        bundler.version,
        canvasBundler.version,
      ]),
    ).toString(36);
    const held = images.get(key);
    if (held) return held;
    const html = await renderForCapture(ctx, screen, {
      theme,
      dark,
      viewport: SPECIMEN,
      snapshotCss: await jit.build(classNamesIn(screen.tree)),
      liveUrl,
      canvasBundle,
      assetOrigin,
    });
    const capture = await captureWithin({
      html,
      viewport: SPECIMEN,
      fullPage: large,
      ...(large ? {} : { scale: THUMB.scale, budget: THUMB.budget }),
    });
    if (!capture) return null;
    return remember(key, { data: capture.jpeg.toString("base64"), mimeType: "image/jpeg" });
  };

  const imageOf = async (
    { sketchbook, id }: SketchbookState,
    of: {
      path?: string | undefined;
      direction?: string | undefined;
      screen?: string | undefined;
      dark: boolean;
      large: boolean;
    },
  ): Promise<{ data: string; mimeType: string } | string> => {
    const tooLarge = "This picture is too large to show here.";
    if (of.path !== undefined) {
      if (!findSketchbookImage(sketchbook, of.path)) return "This image was removed.";
      const key = `${of.path}:${of.large}`;
      const held = images.get(key);
      if (held) return held;
      const bytes = await readFile(join(root, of.path)).catch(() => null);
      if (!bytes) return "This image is missing on disk.";
      const fitted = await fitImage(
        bytes,
        imageMime(of.path),
        of.large ? IMAGE_BASE64_BUDGET : THUMB.budget,
        of.large ? undefined : THUMB.side,
      );
      return fitted ? remember(key, fitted) : tooLarge;
    }
    const direction = sketchbook.directions.find((d) => d.id === of.direction);
    const screenId = of.screen ?? (keepsLook(sketchbook) ? direction?.sketch : undefined);
    if (screenId) {
      const screen = ctx.folder.screens.get(screenId);
      if (!screen) return "This screen was removed.";
      const board = [...ctx.folder.boards.values()].find((b) =>
        b.frames.some((f) => f.screen === screenId),
      );
      const theme = resolveNamedTheme(ctx.folder, board?.theme);
      if (!theme.ok) return theme.message;
      return (await picture(screen, theme.theme, of.dark, of.large)) ?? tooLarge;
    }
    if (!direction?.proposal) return "Nothing to show yet.";
    const theme = await proposalTheme(ctx, id, direction.id);
    if (!theme.ok) return theme.error;
    const specimen = await specimenScreen(ctx, undefined, theme.value);
    return (await picture(specimen, theme.value, of.dark, of.large)) ?? tooLarge;
  };

  /** The person's draw: at the price they pressed, or not at all. */
  const priced = async (
    state: SketchbookState,
    body: GenerateSketchbookBody,
    seen: number,
  ): Promise<McpResult | null> => {
    const now = await offerNow(true);
    if (now.problem) return errorResult(now.problem);
    const { micros } = drawQuote(now, state.sketchbook, body);
    if (micros === undefined) return errorResult("Velloo Cloud didn't say what this costs.");
    if (micros === Math.round(seen * MICROS_PER_CREDIT)) return null;
    return errorResult(
      `This now costs ${micros / MICROS_PER_CREDIT} credits, so nothing was drawn. Press it again to draw at that price.`,
    );
  };

  const act = async (state: SketchbookState, action: Action): Promise<McpResult | null> => {
    const { id } = state;
    const refused = (r: Result<unknown, MutationError>) => (r.ok ? null : toMcp(r));
    switch (action.do) {
      case "propose":
        return refused(
          await updateSketchbook(ctx, id, {
            directionCount: action.count,
            stage: "directions",
            ...(action.scope ? { scope: action.scope } : {}),
          }),
        );
      case "keep": {
        if (!state.sketchbook.directions.some((d) => d.id === action.direction)) {
          return errorResult("This direction was removed.");
        }
        const flags = action.keep
          ? { dropped: false, picked: true, toMocks: true, toScreens: true, toDesign: true }
          : { picked: false };
        return refused(
          await updateSketchbook(ctx, id, { directions: [{ id: action.direction, ...flags }] }),
        );
      }
      case "decide":
        return refused(
          await updateSketchbook(ctx, id, { agentDecides: { maxCredits: action.maxCredits } }),
        );
      case "take-over":
        return refused(await updateSketchbook(ctx, id, { agentDecides: null }));
      case "draw": {
        const { kind, directions, revise } = action;
        const body: GenerateSketchbookBody = {
          kind,
          ...(directions ? { directions } : {}),
          ...(revise ? { revise, count: 1 } : {}),
        };
        return (
          (await priced(state, body, action.credits)) ??
          (await started((onStart) => generateSketchbook(ctx, cloud, id, body, { onStart })))
        );
      }
      case "retry": {
        const failure = state.failures.find((f) => f.id === action.failure);
        if (!failure) return errorResult("This image was already drawn again, or dismissed.");
        return (
          (await priced(state, failure.retry, action.credits)) ??
          (await started((onStart) =>
            retrySketchbookFailure(ctx, cloud, id, action.failure, onStart),
          ))
        );
      }
      case "dismiss":
        return refused(dismissSketchbookFailure(ctx, id, action.failure));
      case "stop":
        return refused(stopSketchbookDraws(ctx, id));
      case "build":
        return refused(
          await buildSketchbook(ctx, id, {
            count: action.count,
            generateImages: action.generateImages,
          }),
        );
    }
  };

  mcp.registerResource(
    "velloo-sketchbook-view",
    SKETCHBOOK_VIEW_URI,
    { mimeType: MCP_APP_MIME, description: "Inline view of a Velloo sketchbook", _meta: uiMeta },
    async () => ({
      contents: [
        {
          uri: SKETCHBOOK_VIEW_URI,
          mimeType: MCP_APP_MIME,
          text: SKETCHBOOK_VIEW_HTML,
          _meta: uiMeta,
        },
      ],
    }),
  );

  mcp.registerTool(
    "show_sketchbook",
    {
      description:
        "Show the sketchbook to the person inline in the chat, live as it changes: the brief, the directions with their colours and type, and the images drawn, with their choices as buttons (how many directions, keep or set aside, draw at a price, design screens from the kept ones). Call it whenever `next` says to stop for them, then wait: what they press arrives as their message, and `get_sketchbook` says what to do then. One view stays live, so don't show it again after each change. It is for them, not you.",
      inputSchema: { id: z.string().optional().describe("Default: the one changed last") },
      _meta: { ui: { resourceUri: SKETCHBOOK_VIEW_URI }, "ui/resourceUri": SKETCHBOOK_VIEW_URI },
    },
    async ({ id: named }, request) => {
      const id = named ?? (await listSketchbooks(root))[0]?.id;
      const state = id ? await sketchbookState(root, id) : null;
      if (!state) {
        return errorResult(
          named
            ? `There's no sketchbook "${named}".`
            : "There's no sketchbook yet: write its brief first (update_sketchbook { brief }).",
        );
      }
      if (state.problem) return errorResult(state.problem);
      const name = sketchbookName(state.sketchbook);
      const link = assetOrigin
        ? ` On the canvas: ${assetOrigin}/?view=sketchbook&sb=${state.id}`
        : "";
      const chatKey = state.sketchbook.startedInChat
        ? chat?.show(state.id, sketchbookChatId(request.mcpReq._meta))
        : undefined;
      const pictures = (await findBrowser())
        ? ""
        : ` Its pictures need a headless browser that isn't installed yet: the person can run \`${chromiumInstallCmd()}\` in a terminal once.`;
      return {
        content: [
          { type: "text", text: `Showing the sketchbook "${name}" inline.${pictures}${link}` },
        ],
        structuredContent: {
          id: state.id,
          name,
          ...(chatKey ? { chatKey } : {}),
        },
      };
    },
  );

  mcp.registerTool(
    "sketchbook_view_state",
    {
      description: "App-only: the sketchbook for the inline view.",
      inputSchema: {
        id: z.string(),
        since: z.string().optional(),
        chatKey: z.string().uuid().optional(),
        chatReceipt: z.object({ id: z.string().uuid(), delivered: z.boolean() }).optional(),
      },
      _meta: APP_ONLY,
    },
    async ({ id, since, chatKey, chatReceipt }, request) => {
      const result = await stateResult(id, since);
      if (result.isError || !result.structuredContent || !chatKey) return result;
      const asked = chat?.poll(id, sketchbookChatId(request.mcpReq._meta), chatKey, chatReceipt);
      const more = !asked?.linked
        ? { chatGone: true }
        : asked.request
          ? { chatRequest: asked.request }
          : {};
      return { ...result, structuredContent: { ...result.structuredContent, ...more } };
    },
  );

  mcp.registerTool(
    "sketchbook_view_image",
    {
      description:
        "App-only: one picture for the inline view: an image drawn, a direction's specimen or sketch, or a screen.",
      inputSchema: {
        id: z.string(),
        path: z.string().optional(),
        direction: z.string().optional(),
        screen: z.string().optional(),
        dark: z.boolean().default(false),
        large: z.boolean().default(false),
      },
      _meta: APP_ONLY,
    },
    async ({ id, ...of }) => {
      const state = await sketchbookState(root, id);
      if (!state) return errorResult("This sketchbook was deleted.");
      try {
        const image = await imageOf(state, of);
        if (typeof image === "string") return errorResult(image);
        return {
          content: [{ type: "text", text: "image" }],
          structuredContent: { ...image },
        };
      } catch (e) {
        return errorResult(browserErrorMessage(e) ?? (e instanceof Error ? e.message : String(e)));
      }
    },
  );

  mcp.registerTool(
    "sketchbook_view_act",
    {
      description: "App-only: a choice the person made in the inline view.",
      inputSchema: { id: z.string(), action: ACTIONS },
      _meta: APP_ONLY,
    },
    async ({ id, action }) => {
      const state = await sketchbookState(root, id);
      if (!state) return errorResult("This sketchbook was deleted.");
      if (state.problem) return errorResult(state.problem);
      return (await act(state, action)) ?? stateResult(id);
    },
  );
}
