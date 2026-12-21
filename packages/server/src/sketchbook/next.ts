import {
  creditAmount,
  formatCredits,
  kindLabel,
  MICROS_PER_CREDIT,
  SKETCHBOOK_LIMITS,
  type SketchbookState,
  sketchbookMax,
} from "@velloo/protocol";
import {
  activeDirections,
  designDirections,
  inUse,
  keepsLook,
  keptLook,
  latestOf,
  PAGE_IMAGE_KINDS,
  type SketchbookDirection,
  type SketchbookFile,
  type SketchbookOutput,
  type SketchbookProposal,
  sketchbookName,
} from "@velloo/schema";
import { capLeft } from "./cap.ts";
import { outputStatus } from "./links.ts";

/**
 * The person's references, for an agent about to propose directions: look at
 * them first, and draw a direction from them.
 */
function fromReferences(sketchbook: SketchbookFile): string {
  const n = sketchbook.references.length;
  if (n === 0) return "";
  return ` The person added ${n === 1 ? "a reference" : `${n} references`}, screenshots of sites they like: open each one's \`file\` before proposing and read its \`note\`, what to take from it. Draw at least one direction from them, and list the ones a direction is drawn from in its \`references\` (ids): they go to the image model with its images.`;
}

/** What writing the brief takes, for the start the person picked on the canvas. */
export function briefStep(sketchbook: SketchbookFile): string {
  const step = briefWords(sketchbook) + fromReferences(sketchbook);
  if (!sketchbook.agentDecides) return step;
  return `${decidingWords(sketchbook.agentDecides)} Where this says to ask, take the likeliest reading and note it for your report; ask only if you can't tell what the product is. ${step}`;
}

/**
 * The person handed the choices over. Said with every step: an agent that has
 * read "stop and wait" in the guide or the skill needs telling that this is
 * the exception, and how much it may spend.
 */
function decidingWords(decides: NonNullable<SketchbookFile["agentDecides"]>): string {
  const left = capLeft(decides);
  const spend =
    decides.maxCredits === 0
      ? "draw no paid images"
      : `spend at most ${creditAmount(left)} more of the ${formatCredits(decides.maxCredits * MICROS_PER_CREDIT)} they allowed`;
  return `The person asked you to decide: choose, say in a line why, and go on to the next step without stopping; ${spend}.`;
}

const NUMBERS = ["one", "two", "three", "four", "five", "six"];

/**
 * "Propose two directions that differ from each other in layout, …": as
 * many as the person picked once the brief was written, differing in what
 * they may change.
 */
function proposeStep(sketchbook: SketchbookFile): string {
  const n = sketchbook.directionCount;
  const count = n === 1 ? "one direction" : `${NUMBERS[n - 1] ?? n} directions`;
  const part = sketchbook.component.trim()
    ? " Each redesigns only the part of the page the brief names; the rest of the page stays as it is."
    : "";
  if (keepsLook(sketchbook)) {
    const differ = n === 1 ? "" : " that differ from each other in structure";
    return `Propose ${count}${differ} (update_sketchbook { directions }): each a different way to lay the page out, not a new look. Its \`description\` (at most ${SKETCHBOOK_LIMITS.description} characters) says what changes and why (what leads, the hierarchy, the density, what the page gets better at), its \`layout\` the sections top to bottom.${keepWords(sketchbook)}${part} ${sketchStep(sketchbook)}`;
  }
  const look = sketchbook.subject === "look";
  const differ =
    n === 1
      ? ""
      : look
        ? " that differ from each other in palette (hex values) and type pairing (Google Fonts)"
        : " that differ from each other and from what the app looks like now";
  return `Propose ${count}${differ} (update_sketchbook { directions }), each with its proposal and a \`description\` of at most ${SKETCHBOOK_LIMITS.description} characters.${look ? "" : scopeWords(sketchbook)}${part}`;
}

/** What a sketchbook that keeps the look keeps, said once. */
function keepWords(sketchbook: SketchbookFile): string {
  const look = keptLook(sketchbook);
  const read = look === "default" ? "get_theme" : `get_theme { theme: "${look}" }`;
  return ` Every direction keeps the Look "${look}" (${read}): its palette, type and shape stay, so give no direction a proposal and name no colours or fonts.`;
}

/**
 * Showing a layout direction: a rough screen per direction on the sketch
 * board, in the kept Look, which the canvas shows beside the page as it is.
 */
function sketchStep(sketchbook: SketchbookFile): string {
  const board = sketchbook.sketchBoard ? `, boardId: "${sketchbook.sketchBoard}"` : "";
  const before = sketchbook.page?.screenId
    ? ` beside the page as it is (screen ${sketchbook.page.screenId}: read it with get_screen { mode: "jsx" } and start from it)`
    : "";
  return `Then show each one as a layout sketch: compose a screen per direction (compose { screenId: "sketch-<direction id>", mode: "replace"${board}, jsx }) laying the brief's real copy out as its \`layout\` says, from the app's own components and the theme's classes, never hex. Sections, hierarchy and density matter here, not polish: placeholder boxes stand in for photographs. Record each one (update_sketchbook { directions: [{ id, sketch: screenId }] }); the canvas shows it${before}.`;
}

/** A kept look keeps its contrast too: `underAA` leaves out the pairs the app's theme already has. */
const OWN_PAIRS =
  " Pairs under AA that the app's theme already has are its own: keep them, and tell the person.";

/**
 * What a redesign may change, when the person narrowed it. Layout only keeps
 * the app's look: every proposal carries the current theme's colours and
 * fonts unchanged, so its Look is the app's own.
 */
function scopeWords(sketchbook: SketchbookFile): string {
  const changes = sketchbook.changes.trim();
  if (sketchbook.scope === "custom" && changes)
    return ` The person said what to change: "${changes}". Change that, and keep the rest of the app's look; a proposal keeps the tokens of the Look "${keptLook(sketchbook)}" wherever what they asked leaves them alone.${OWN_PAIRS}`;
  return "";
}

/** The brief done: the person reads it before any direction is proposed, unless the agent decides. */
const afterBrief = (sketchbook: SketchbookFile) =>
  sketchbook.agentDecides
    ? "then go on to the directions: the `next` this write returns says how. The guide is velloo://guide/sketchbook."
    : STOP_AFTER_BRIEF;
const STOP_AFTER_BRIEF =
  "then stop: the person reads the brief, on the canvas or as you sum it up here, corrects anything that's wrong and picks how many directions to see. Don't propose directions until they ask. The guide is velloo://guide/sketchbook.";

function briefWords(sketchbook: SketchbookFile): string {
  if (sketchbook.subject === "look") {
    const read =
      sketchbook.origin === "new"
        ? "ask what the product is, who it's for and the mood it should have, a few questions at a time"
        : "read what the product is from the codebase, and ask the person the mood they want and what to keep";
    return `This sketchbook explores a Look, with no page: ${read}; then write the brief (update_sketchbook { brief: { origin, product, notes } }, no page or copy), ${afterBrief(sketchbook)}`;
  }
  const wishes =
    sketchbook.scope === "layout"
      ? ` Start \`notes\` with "Look stays: ${keptLook(sketchbook)}." (keep notes to about ${SKETCHBOOK_LIMITS.notes} characters).`
      : sketchbook.scope === "custom" && sketchbook.changes.trim()
        ? sketchbook.changes.trim().length <= sketchbookMax("notes")
          ? ` Put what they want changed in \`notes\`: "${sketchbook.changes.trim()}".`
          : ` Put what they want changed in \`notes\`, in at most ${sketchbookMax("notes")} characters of your own that keep every change they ask for: "${sketchbook.changes.trim()}".`
        : "";
  // Both eval models overran these on their first brief; every image prompt carries them.
  const write = `then write the brief (update_sketchbook { brief: { origin: "existing" | "new", product, page, content, notes } }; \`page\` is a short name of at most ${SKETCHBOOK_LIMITS.page} characters, \`content\` the page's copy in about ${SKETCHBOOK_LIMITS.content}, past which a model that takes shorter prompts gets its end cropped: keep every heading, button and label, shorten long paragraphs).${wishes} Then ${afterBrief(sketchbook).replace(/^then /, "")}`;
  if (sketchbook.origin === "new") {
    return `The person is starting something new: ask what it is, who it's for and what the first page must say, a few questions at a time; ${write}`;
  }
  const request = sketchbook.request.trim();
  if (request) {
    return `The person wants something new for the app: "${request}". Read a few of the app's pages from the codebase for its conventions, and ask what the page must say where that's unclear, a few questions at a time; ${write}`;
  }
  const page = sketchbook.page;
  if (page?.new) {
    return `The person wants a new page for the app, which it doesn't have yet: ${page.label}. Read a few of the app's pages from the codebase for its conventions, and ask what this one must say (unless they said), a few questions at a time; ${write}`;
  }
  if (page?.captureUrl && !page.captureId) {
    return `The person wants to redesign the page at ${page.captureUrl}, not captured yet: capture it first (start_capture_session; they sign in if it asks), then read it from the capture, its real copy top to bottom; ${write}`;
  }
  const component = sketchbook.component.trim();
  const where = page
    ? [
        page.route ? `route ${page.route}` : "",
        page.file ? `served from ${page.file}` : "",
        page.captureId ? `captured as ${page.captureId} (get_capture)` : "",
        page.screenId ? `on the canvas as screen ${page.screenId}` : "",
      ].filter(Boolean)
    : [];
  const picked = page ? `${page.label}${where.length ? ` (${where.join(", ")})` : ""}` : "";
  if (component) {
    return `The person wants to redesign one part of a page: ${component}. Find it in the codebase${picked ? ` on ${picked}` : ", and the page it is on"}; read that page's real copy top to bottom and name the part in the brief's \`notes\`; ${write}`;
  }
  if (!page) {
    return `Ask the person which page of the app to redesign (unless they said), read it from the codebase, its real copy top to bottom; ${write}`;
  }
  return `The person picked the page to redesign: ${picked}. Read it ${page.captureId && !page.file ? "from the capture" : "from the codebase"}, its real copy top to bottom; ${write}`;
}

/** The colour roles a proposal must set, light and dark, for its Look to hold together. */
const PROPOSAL_ROLES = ["background", "foreground", "primary", "card", "muted", "border"];

/** What a proposal leaves out of {@link PROPOSAL_ROLES}, per scheme: ["colorsDark.*", "colors.card"]. */
function proposalGaps(proposal: SketchbookProposal): string[] {
  const keys = Object.keys(proposal.tokens);
  const gaps: string[] = [];
  for (const scheme of ["colors", "colorsDark"]) {
    const missing = PROPOSAL_ROLES.filter(
      (role) => !keys.some((k) => k === `${scheme}.${role}` || k === `${scheme}.${role}.DEFAULT`),
    );
    if (missing.length === PROPOSAL_ROLES.length) gaps.push(`${scheme}.*`);
    else gaps.push(...missing.map((role) => `${scheme}.${role}`));
  }
  return gaps;
}

/** How many screens each direction kept for them is still short of. */
export function screensOwed(sketchbook: SketchbookFile): number {
  return designDirections(sketchbook).reduce((n, d) => {
    const built = sketchbook.outputs.filter((o) => o.direction === d.id).length;
    return n + Math.max(0, sketchbook.screenCount - built);
  }, 0);
}

/**
 * Said once, for the write that records the last screen asked for: `nextStep`
 * would describe designing them all over again. Reading the sketchbook later
 * still does, since a second Build asks for more with the same count.
 */
export function recordedStep(state: SketchbookState, where: NextWhere = {}): string {
  const show = where.inline ? " Show the person each one here with show_screen." : "";
  const at = where.canvasUrl ? ` (${where.canvasUrl})` : "";
  return `Every screen asked for is recorded. Screenshot any you haven't looked at and fix what is off, then tell the person what you designed, where you departed from the direction and why, and what on the page is sample data.${show} They are on ${
    Object.values(state.sketchbook.buildBoards)
      .map((b) => `board ${b}`)
      .join(", ") || "their boards"
  } on the canvas${at}.${state.sketchbook.generateImages === true ? "" : " Ask before drawing any more images."}`;
}

/** What is still missing from the proposals of `active`, or null when every one is whole. */
function finishProposals(
  active: readonly SketchbookDirection[],
  underAA: readonly string[],
): string | null {
  const unproposed = active.filter((d) => !d.proposal);
  if (unproposed.length > 0) {
    return `Propose tokens for ${unproposed.map((d) => d.id).join(", ")}. ${tokensStep()}`;
  }
  const partial = active.flatMap((d) => {
    const gaps = d.proposal ? proposalGaps(d.proposal) : [];
    return gaps.length > 0 ? [`${d.id} lacks ${gaps.join(", ")}`] : [];
  });
  if (partial.length > 0) {
    return `Finish the proposals: ${partial.join("; ")}. ${tokensStep()}`;
  }
  const failing = active.filter((d) => underAA.includes(d.id)).map((d) => d.id);
  if (failing.length > 0) {
    return `Fix the pairs under AA in ${failing.join(", ")} (\`underAA\`) and write the proposal again.`;
  }
  return null;
}

/**
 * The step while the agent decides: the same work as when the person does,
 * with a choice of its own wherever the sketchbook would stop for theirs, and
 * a report at the end in place of the stops.
 */
function decideStep(state: SketchbookState, at: string, underAA: readonly string[]): string {
  const { sketchbook } = state;
  const decides = sketchbook.agentDecides;
  const active = activeDirections(sketchbook);
  const kept = keepsLook(sketchbook);
  if (active.length === 0) {
    return `${proposeStep(sketchbook)}${kept ? "" : ` ${tokensStep()}`}${fromReferences(sketchbook)}`;
  }
  const unsketched = kept ? active.filter((d) => !d.sketch) : [];
  if (unsketched.length > 0) {
    return `Sketch ${unsketched.map((d) => d.id).join(", ")}. ${sketchStep(sketchbook)}`;
  }
  const unfinished = kept ? null : finishProposals(active, underAA);
  if (unfinished) return unfinished;

  const design = designDirections(sketchbook);
  const unbuilt = unbuiltDirections(sketchbook);
  if (sketchbook.stage !== "screens" || unbuilt.length > 0 || design.length === 0) {
    const left = decides ? capLeft(decides) : 0;
    const draw =
      left > 0
        ? " If a picture would help you choose or build, draw it first within what is left (generate_sketchbook, its price in get_sketchbook's `kinds`): one mood board or mock for a direction you are keeping rather than one for each, and look at it (`inline`, or its `file`) before drawing another. Keep some of the cap for the screens' photographs. If nothing can be drawn (`cannotDraw`), go on without."
        : "";
    return `Choose the direction that answers the brief best, or two when they are a real choice for the person.${draw} Then build_sketchbook { directions: [those] } (leave generateImages out: the cap is what they allowed, and only while you decide): it keeps them, sets the rest aside (the person can bring one back) and says what to design.`;
  }
  if (screensOwed(sketchbook) > 0) return screensStep(sketchbook);
  return `Every screen is designed. Screenshot each one, fix what is off, then hand the choices back (update_sketchbook { agentDecides: null }) and report: which direction you chose and why, which you set aside, what you assumed, what is sample data, and the credits spent. Say they can change any of it, here or on the canvas${at}.`;
}

/** Where the person can be sent to choose. */
export interface NextWhere {
  canvasUrl?: string | undefined;
  /** The chat draws MCP App views, so the sketchbook can be put in front of them there. */
  inline?: boolean | undefined;
}

/**
 * What the agent should do next, from where the sketchbook stands. `underAA`
 * names the directions whose proposal has colour pairs under AA.
 */
export function nextStep(
  state: SketchbookState,
  where: NextWhere = {},
  underAA: readonly string[] = [],
): string {
  const step = stepOf(state, where.canvasUrl, underAA);
  const { sketchbook } = state;
  if (!where.inline || !sketchbook.brief) return step;
  if (sketchbook.stage === "screens" && unbuiltDirections(sketchbook).length === 0) {
    return `${step} Show the person each finished screen here with show_screen.`;
  }
  // While the agent decides it stops for nothing, so there is nothing to show yet.
  if (sketchbook.agentDecides) return step;
  // Said only where there is something for them to choose: proposing is the agent's own work.
  if (!step.includes("on the canvas")) return step;
  return `${step} Wherever this sends them to the canvas, show_sketchbook { id: "${state.id}" } does it here instead: the same choices as buttons, live in this chat. What they press arrives as their message.`;
}

function stepOf(
  state: SketchbookState,
  canvasUrl: string | undefined,
  underAA: readonly string[],
): string {
  const { sketchbook } = state;
  const at = canvasUrl ? ` (${canvasUrl}/?view=sketchbook&sb=${state.id})` : "";
  if (!sketchbook.brief) return briefStep(sketchbook);
  if (sketchbook.agentDecides) {
    return `${decidingWords(sketchbook.agentDecides)} ${decideStep(state, at, underAA)}`;
  }
  const active = activeDirections(sketchbook);
  const asked =
    "Draw or revise images only when the person asks (generate_sketchbook); every one costs their credits, so say the price first (get_sketchbook's `kinds`).";
  // Past the directions step a change to one is still its own proposal: an eval
  // run asked to change a direction's tokens here made it a theme Look instead,
  // which is the person's step, and left the proposal as it was.
  const revise =
    "When they ask to change a direction or its tokens, revise it in the sketchbook (update_sketchbook { directions: [{ id, proposal: { tokens, fonts } }] }), not a theme: a Look is made from it only on the person's say.";
  // The canvas is one place to choose; a person in a chat app may only ever be in the chat.
  const build =
    "When they name the directions to design screens from, build_sketchbook { directions, count, generateImages }.";
  const handOver =
    ' If they hand the choosing to you ("you decide", "you pick"), record that first, with the most they allow for images (update_sketchbook { agentDecides: { maxCredits } }; 0 when they named nothing), and go on from the `next` it returns.';
  const look =
    "Before you speak of an image, look at it: open its `file`, or get_sketchbook { inline: [path] }.";
  switch (sketchbook.stage) {
    case "brief":
    case "directions": {
      const pick = `stop, tell the person to pick directions and the inspiration to draw for them on the canvas${at}, and wait: don't draw images or move the stage on yourself. They can answer here instead: describe each direction in a line, record what they keep (update_sketchbook { directions: [{ id, picked }] }), say what an image costs before drawing one they ask for (get_sketchbook's \`kinds\`), or go straight to screens. ${build}${handOver}`;
      if (active.length === 0) {
        // The person reads the brief and picks how many directions first.
        if (sketchbook.stage === "brief") {
          return `The brief is written: stop, tell the person to read it on the canvas${at}, correct anything that's wrong and pick how many directions to see, and wait for them to ask. They can answer here instead: sum the brief up for them, record what they say (update_sketchbook { directionCount, stage: "directions" }; also scope: "layout" with the \`look\` to keep, or scope: "custom" with \`changes\` in their words), and go on from the \`next\` it returns.${handOver}`;
        }
        return keepsLook(sketchbook)
          ? `${proposeStep(sketchbook)}${fromReferences(sketchbook)}`
          : `${proposeStep(sketchbook)} ${tokensStep()}${fromReferences(sketchbook)}`;
      }
      if (keepsLook(sketchbook)) {
        const unsketched = active.filter((d) => !d.sketch);
        if (unsketched.length > 0) {
          return `Sketch ${unsketched.map((d) => d.id).join(", ")}. ${sketchStep(sketchbook)} Then stop, tell the person to compare the layouts on the canvas${at} and keep the ones worth designing, and wait. ${build}${handOver}`;
        }
        return `Every direction has its layout sketch: stop, tell the person to compare them on the canvas${at} and keep the ones worth designing, and wait. When they ask to change one, revise its words and its sketch (compose on the same screen). ${build}${handOver}`;
      }
      const unfinished = finishProposals(active, underAA);
      if (unfinished) return `${unfinished} Then ${pick}`;
      return `Every direction has its proposal: ${pick} Revise a direction or its proposal when they ask (update_sketchbook { directions: [{ id, … }] }).`;
    }
    case "inspiration":
      return `The person draws inspiration on the canvas${at} or asks you for it here, then mocks or the screens. ${asked} ${look} ${build} ${revise}${handOver}`;
    case "mocks":
      return `The person picks the directions to design screens from on the canvas${at} or here, and how many screens each. ${asked} ${look} ${build} ${revise}${handOver}`;
    case "screens": {
      const unbuilt = unbuiltDirections(sketchbook);
      if (unbuilt.length > 0) return buildStep(sketchbook, unbuilt, at);
      const stale = sketchbook.outputs.filter((o) => outputStatus(sketchbook, o).stale);
      if (stale.length === 0) return screensStep(sketchbook);
      return `${screensStep(sketchbook)} Since then, ${stale.map((o) => `screen ${o.screen}`).join(", ")} ${stale.length === 1 ? "was" : "were"} built before its direction drew a newer image (\`outputs[].stale\`). When the person wants ${stale.length === 1 ? "it" : "one"} rebuilt from the new image: ${recomposeStep(state.id, sketchbook, stale[0] as SketchbookOutput)}`;
    }
  }
}

/**
 * The directions kept for screens that have no board to put them on yet. One
 * whose screens were recorded anyway (an older flow, or a board of the agent's
 * own) counts as built.
 */
function unbuiltDirections(sketchbook: SketchbookFile): SketchbookDirection[] {
  return designDirections(sketchbook).filter(
    (d) =>
      sketchbook.buildBoards[d.id] === undefined &&
      !sketchbook.outputs.some((o) => o.direction === d.id),
  );
}

/**
 * The screens step before the build: there is no board or Look to compose on
 * yet, whoever moved the stage here, so composing now would land the screen on
 * a board of compose's own in the default theme.
 */
function buildStep(
  sketchbook: SketchbookFile,
  unbuilt: readonly SketchbookDirection[],
  at: string,
): string {
  const names = unbuilt.map((d) => `"${d.title}" (${d.id})`).join(", ");
  const makes = keepsLook(sketchbook)
    ? `the board its screens go on, on the Look "${keptLook(sketchbook)}"`
    : "each one's Look from its tokens and the board its screens go on";
  return `${names} ${unbuilt.length === 1 ? "has" : "have"} no board to design on yet, so compose nothing. The person picks the directions to design from and how many screens each, on the canvas${at} or here. Once they have said, build_sketchbook { directions: [ids], count, generateImages } makes ${makes} (it costs nothing), and its \`next\` says what to design. If they hand the choosing to you, record that first (update_sketchbook { agentDecides: { maxCredits } }).`;
}

/** Proposing a direction's tokens with its words. */
function tokensStep(): string {
  return [
    "A proposal is the direction's look as tokens: every semantic colour role the design uses (get_theme lists them: background, foreground, primary, secondary, accent, muted, card, popover, border, input, ring, destructive and their foregrounds), light in `colors.*` and dark in `colorsDark.*`, plus `radius.md`, and a Google Fonts pairing for the roles the theme's default typeset reads (`fontBody`, `fontHeading` in get_theme; usually `sans` and `display`).",
    "Write it with update_sketchbook { directions: [{ id, proposal: { tokens, fonts } }] }: tokens as set_theme's dotted paths, fonts as { role, family, google: true }. The result scores its contrast as score_theme_contrast does: fix every pair under AA and write it again.",
  ].join(" ");
}

/** How the steps name an image of a kind: "the mock", "the type poster". */
const noun = (kind: string) => (kind === "mock" ? "mock" : kindLabel(kind).toLowerCase());

/**
 * The screens, said whole: each direction kept for them with everything drawn
 * for it (its inspiration, the latest of each kind, and every page image), how
 * many takes on each, each direction's board, what the person added.
 */
export function screensStep(sketchbook: SketchbookFile): string {
  const directions = designDirections(sketchbook).map(inUse);
  const kept = keepsLook(sketchbook);
  const count = sketchbook.screenCount;
  const per = (d: SketchbookDirection) => {
    const kinds = [...new Set(d.images.map((i) => i.kind))].filter(
      (k) => !PAGE_IMAGE_KINDS.includes(k),
    );
    const inspiration = kinds.flatMap((k) => {
      const latest = latestOf(d, k);
      return latest ? [`its ${noun(k)} ${latest.path}`] : [];
    });
    const pages = d.images
      .filter((i) => PAGE_IMAGE_KINDS.includes(i.kind))
      .map((i) => `the ${noun(i.kind)} ${i.path}`);
    const built = sketchbook.outputs.filter((o) => o.direction === d.id).map((o) => o.screen);
    const images = [...inspiration, ...pages];
    const from = kept
      ? `its description and layout, ${d.sketch ? `its layout sketch (screen ${d.sketch})` : "no sketch"}${images.length > 0 ? `, ${images.join(", ")}` : ""}`
      : `its description and layout, its tokens, ${images.length > 0 ? images.join(", ") : "no images (design it from its words)"}`;
    return `"${d.title}" (${d.id}): ${from}${built.length > 0 ? `; already built as ${built.map((s) => `screen ${s}`).join(", ")}` : ""}`;
  };
  const boards = directions.flatMap((d) => {
    const board = sketchbook.buildBoards[d.id];
    return board ? [`"${d.title}" on board ${board}`] : [];
  });
  // Only a build puts the tokens on a board's Look; without one there is nothing to say it of.
  const onLook =
    boards.length > 0
      ? " Its tokens are already its board's Look: colour with the theme's classes (`bg-primary`), never hex."
      : "";
  const withImages = directions.some((d) => d.images.length > 0);
  const each = count === 1 ? "a screen" : `${count} screens`;
  return [
    directions.length === 1
      ? `Design ${each} from the direction ${per(directions[0] as SketchbookDirection)}, with the brief.`
      : `Design ${each} from each of these directions, with the brief: ${directions.map(per).join("; ")}.`,
    count > 1
      ? `Make the ${count} screens of a direction different takes on it: another composition, hero and rhythm each, all in its look and from the same brief, so the person has a real choice.`
      : "",
    withImages
      ? "Open each image (its `file` in get_sketchbook: these paths are the design folder's) and look at it closely. The mocks show the page in the look; the mood board and other inspiration show its system (palette, type, components, imagery): take colours, faces and details from them where they are clearer than a mock's. They are inspiration, not a spec: take their art direction (palette, type, composition, density, mood) and compose the page from the app's own components and the design's rules rather than copying a picture, coloured with the Look's tokens (`bg-accent`; in a pattern, the theme's CSS variables), never hex. Use the brief's real copy; anything an image invented is sample data, to list. Screenshot each screen and compare it with the images."
      : "",
    kept
      ? `Every direction keeps the Look "${keptLook(sketchbook)}": start each screen from its layout sketch (get_screen { mode: "jsx" }) and finish it as the real page — the app's own components, the theme's classes, the design's rules, the brief's real copy, and real art where the sketch has placeholder boxes — on a new screenId, leaving the sketch where it is. Don't change the Look's tokens. Screenshot each screen beside the page as it is${sketchbook.page?.screenId ? ` (screen ${sketchbook.page.screenId})` : ""}.`
      : "",
    !kept && directions.some((d) => d.images.length === 0)
      ? `For a direction with no images, lay the brief's page out as its \`layout\` says, in the look its \`description\` gives, from the app's own components and the design's rules.${onLook} Use the brief's real copy, then screenshot the screen and check it against the description.`
      : "",
    boards.length > 0 && kept
      ? `Put the screens on the board the person is watching (compose with \`boardId\`): ${boards.join(", ")}.`
      : "",
    boards.length > 0 && !kept
      ? `Put each direction's screens on its board (compose with \`boardId\`), which the person is watching: ${boards.join(", ")}. Each board is on the direction's Look, holding its proposed tokens: ${withImages ? "where the images differ, change that Look" : "to change a colour, change that Look"} (set_theme { theme }, named in get_board), never the default theme.`
      : "",
    sketchbook.subject === "look" && !sketchbook.brief?.page.trim()
      ? "The brief names no page: design the product's main page in it, unless the person said which."
      : "",
    "Record each screen as you compose it: update_sketchbook { outputs: [{ screen, direction }] }, adding `image` when it mostly follows one mock; this is how the board leads back here.",
    sketchbook.buildNotes ? `The person added: "${sketchbook.buildNotes}"` : "",
    sketchbook.agentDecides && sketchbook.generateImages !== false
      ? capLeft(sketchbook.agentDecides) > 0
        ? "Draw the photographs and illustrations the page needs with generate_asset { boardId: its board }, within the credits left, and author simple art with upload_asset for the rest."
        : "No credits are left to draw with: author simple art with upload_asset or leave clear placeholders."
      : sketchbook.generateImages === true
        ? "They allowed paid images: draw the photographs and illustrations the images show with generate_asset, and relay the cost."
        : sketchbook.generateImages === false
          ? "They declined paid images: author simple art with upload_asset or leave clear placeholders."
          : "Ask before drawing any image with generate_asset: it costs credits.",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Rebuild a screen from its direction's newest image of the kind it was built
 * from: the composition may change, the copy and node ids stay wherever the
 * same element is still there.
 */
export function recomposeStep(
  id: string,
  sketchbook: SketchbookFile,
  output: Pick<SketchbookOutput, "screen" | "direction" | "image" | "at">,
): string {
  const image = outputStatus(sketchbook, output).newer ?? output.image ?? "the direction's words";
  const title = sketchbook.directions.find((d) => d.id === output.direction)?.title;
  return [
    `Recompose screen ${output.screen} from ${image}, the newest image of ${title ? `"${title}"` : `direction ${output.direction}`} in the sketchbook "${sketchbookName(sketchbook)}" (id ${id})${image === output.image ? "" : `; it was built from ${output.image}`}.`,
    'Open the image (its `file` in get_sketchbook) and look at it closely, read the screen (get_screen { mode: "jsx" }), and rebuild it in the image\'s composition with compose { mode: "replace" }: keep its copy, and the node ids of every element that is still there. It is inspiration, not a spec, as before.',
    `Screenshot it beside the image, then record it: update_sketchbook { id: "${id}", outputs: [{ screen: "${output.screen}", image: "${image}" }] }.`,
  ].join(" ");
}

/**
 * Restyle a screen with its board's Look: what it says and how it is
 * arranged stay; only how it looks moves to the Look's tokens, rules and imagery.
 */
export function restyleStep(
  screen: { id: string; name: string },
  look: string,
  boardId: string,
): string {
  const pass = look === "default" ? "" : ` { theme: "${look}" }`;
  return [
    `Restyle screen "${screen.name}" (${screen.id}) with the Look "${look}" its board (${boardId}) uses.`,
    `Read the Look (get_theme${pass}: its tokens, images, rules and imagery note; get_board { boardId: "${boardId}" } carries the rules too) and look at its images.`,
    'Keep the screen\'s structure, its node ids and its copy exactly; change only how it looks — colours to the Look\'s tokens, type, spacing and corners to its rules, photographs and illustrations to its imagery note — with batch update_props, or get_screen { mode: "jsx" } and compose { mode: "replace" } with the same ids.',
    "Screenshot it and compare it with the Look's images.",
  ].join(" ");
}

/**
 * A new screen in a Look the person put its board on: the Look's images are
 * the picture to match and its rules the constraints, as a sketchbook's
 * chosen images are for the screens it builds.
 */
export function lookScreenStep(board: { id: string; name: string }, look: string): string {
  const pass = look === "default" ? "" : ` { theme: "${look}" }`;
  return [
    `Design a new screen on board "${board.name}" (${board.id}) in the Look "${look}", which the person just put the board on.`,
    `Read the Look first (get_theme${pass}: its tokens, images, rules and imagery note) and open its images: the screen should look like it belongs with them, and follow the Look's rules.`,
    `Compose it on a new screenId with compose { mode: "replace", boardId: "${board.id}" } so it lands on that board. If the person didn't say what the screen is, ask them in one question before composing.`,
    "Photographs and illustrations follow the imagery note; ask before drawing any with generate_asset, since it costs credits. Screenshot it and compare it with the Look's images.",
  ].join(" ");
}
