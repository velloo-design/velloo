import { relative, sep } from "node:path";
import type { Screen } from "@velloo/schema";
import { hasAppToMatch, type WizardAnswers } from "./answers.ts";

/**
 * Stands in for the screen list in the handoff prompt so the human-facing
 * text stays short; `expandHandoffPrompt` swaps in the real list right
 * before the prompt is sent to the agent.
 */
export const SCREENS_PLACEHOLDER = "{{screens}}";

function appContext(answers: WizardAnswers): string[] {
  const appRels = [
    ...new Set((answers.selectedRoutes ?? []).map((r) => r.appRel).filter(Boolean)),
  ] as string[];
  if (appRels.length > 1) {
    return [
      `It's a monorepo with ${appRels.length} apps (${appRels.map((r) => `\`${r}\``).join(", ")}), one board each.`,
    ];
  }
  const uiRel = relative(answers.appRoot, answers.scanRoot).split(sep).join("/");
  return uiRel && !uiRel.startsWith("..") ? [`The app lives in \`${uiRel}/\`.`] : [];
}

/**
 * The first step wherever there is an app: the design is matched to it (theme,
 * fonts, the components it has) before anything is drawn. Said in the words
 * the `velloo-setup` skill answers to; the parenthesis is for an agent that
 * has no skills and only this sentence to go on.
 */
const SETUP = "Set Velloo up for my app (theme, fonts, components) before anything else.";

/** The setup as the whole task, when that is the start that was picked. */
const SETUP_ONLY =
  "Set Velloo up for my app (theme, fonts, components): get its own components rendering on the canvas, check every one of them, then propose its design language for me to review.";

/**
 * The number is a floor, not the goal: told only "faithfully", agents compared
 * once and stopped at whatever they had; told "until it scores 0.9", they
 * stopped at 0.91. Agents also read "use the velloo tools" as "no shell" and
 * waited for Velloo to start the app, which it never does. How to reach the
 * bar — theme import, fonts, login walls — is in the MCP instructions.
 */
const RECREATE_BAR =
  "keep fixing `compare_to_url`'s top mismatches and don't stop below 0.9. Start the app yourself.";

/**
 * A step of its own, because with the steps run together in one sentence an
 * agent went straight to the alternatives and never recreated the page.
 */
const ALTERNATIVES = "Explore a few different directions beside it on the same board.";

/** The steps, numbered, opening with the setup wherever there is an app to set up for. */
function steps(answers: WizardAnswers, ...rest: string[]): string[] {
  return [...(hasAppToMatch(answers) ? [SETUP] : []), ...rest].map(
    (step, i) => `${i + 1}. ${step}`,
  );
}

/** What a sketchbook in an app is for, as its start line names it, with what may change. */
function sketchbookSubject(answers: WizardAnswers): string {
  const page = answers.sketchbookPage;
  // One numbered step: a request typed in paragraphs is said on one line.
  const request = answers.sketchbookRequest?.replace(/\s+/g, " ").trim();
  const component = answers.sketchbookComponent?.trim();
  const subject = request
    ? `something new in this app: ${request}`
    : component
      ? `the component ${component}${page ? ` on ${page.label}` : ""}`
      : answers.captured?.length
        ? `the page I captured (\`list_captures\`): ${answers.captured[0]}`
        : answers.captureUrl
          ? `a page of ${answers.captureUrl}, once I capture it`
          : page
            ? page.new
              ? `a new page, ${page.label}`
              : `the page ${page.label}`
            : "this app";
  if (answers.sketchbookScope === "layout") return `${subject}, keeping my palette and type`;
  const changes = answers.sketchbookChanges?.trim();
  if (answers.sketchbookScope === "custom" && changes) return `${subject}, changing: ${changes}`;
  return subject;
}

/** Whether this init mode should offer an agent handoff prompt. */
export function wantsHandoff(answers: WizardAnswers): boolean {
  switch (answers.initialContent) {
    case "scan":
    case "redesign-screen":
    case "component":
    case "custom":
    case "sketchbook":
      return true;
    default:
      return false;
  }
}

/**
 * The copy-paste prompt that starts the user's agent on the goal chosen at
 * init. It states the goal and nothing else: how to work in Velloo ships in
 * the MCP instructions every session already receives.
 */
export function buildHandoffPrompt(answers: WizardAnswers, screens: Screen[]): string {
  return [...goalLines(answers, screens), ...appContext(answers)].join("\n");
}

function goalLines(answers: WizardAnswers, screens: Screen[]): string[] {
  switch (answers.initialContent) {
    case "redesign-screen": {
      const name =
        answers.screenName?.trim() || screens[0]?.name || screens[0]?.id || "the chosen screen";
      return [
        `Use Velloo to redesign **${name}**:`,
        ...steps(
          answers,
          `Recreate the whole real page on its scaffolded screen — ${RECREATE_BAR}`,
          ALTERNATIVES,
        ),
      ];
    }
    case "component": {
      const target = answers.componentDescription?.trim() || "the component";
      return [
        `Use Velloo to redesign **${target}**:`,
        ...steps(answers, `Recreate it on the scaffolded board — ${RECREATE_BAR}`, ALTERNATIVES),
      ];
    }
    case "custom": {
      const request = answers.customRequest?.trim() || "the design I described";
      return [
        "Use Velloo to design this:",
        "",
        request,
        "",
        ...steps(
          answers,
          ...(answers.captured?.length
            ? [`Recreate the pages I captured (\`list_captures\`): ${answers.captured.join(", ")}.`]
            : answers.captureUrl
              ? [
                  `Capture ${answers.captureUrl} with \`start_capture_session\` — I'll sign in if needed.`,
                ]
              : []),
          "Design it, with alternative directions side by side on the board.",
        ),
      ];
    }
    case "sketchbook": {
      // What to do with it is in the sketchbook itself, which init has
      // written: get_sketchbook says the rest.
      const next = "`get_sketchbook` says what to do next.";
      if (!hasAppToMatch(answers)) return [`Start a Velloo sketchbook for something new: ${next}`];
      return steps(answers, `Start a Velloo sketchbook for ${sketchbookSubject(answers)}: ${next}`);
    }
    default:
      return [
        `Use Velloo to recreate my app's pages, ${
          screens.length > 0 ? "one scaffolded screen each:" : "one screen per route:"
        }`,
        ...(screens.length > 0 ? [SCREENS_PLACEHOLDER] : []),
        ...steps(
          answers,
          `Recreate each page top to bottom, the most important first — ${RECREATE_BAR}`,
          "Each screen has a desktop and a mobile frame; make both hold up.",
        ),
      ];
  }
}

/**
 * Replace `{{screens}}` with the real screen list (one bullet per screen).
 * Must run before the prompt is handed to the agent; a no-op when the user
 * edited the placeholder away.
 */
export function expandHandoffPrompt(prompt: string, screens: Screen[]): string {
  if (!prompt.includes(SCREENS_PLACEHOLDER)) return prompt;
  const list = screens.map((s) => `  - ${s.name || s.id}`).join("\n");
  return prompt.split(SCREENS_PLACEHOLDER).join(list);
}

/**
 * What the agent is asked first in the canvas: the chosen start, which opens
 * with the setup wherever there is an app; just the setup for a start that has
 * no task of its own; nothing for the sample, which matches no app.
 */
export function firstPrompt(answers: WizardAnswers, screens: Screen[]): string | undefined {
  if (wantsHandoff(answers))
    return expandHandoffPrompt(buildHandoffPrompt(answers, screens), screens);
  return hasAppToMatch(answers) ? SETUP_ONLY : undefined;
}
