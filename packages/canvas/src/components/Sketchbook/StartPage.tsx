import type { SketchbookPage, SketchbookScope, SketchbookSubject } from "@velloo/schema";
import { ChevronLeft, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useCanvas } from "../../store.ts";
import { toastError } from "../../toast.ts";
import {
  changesSaid,
  existingThing,
  START_KINDS,
  type StartKind,
  type StartRequest,
  startKindsFor,
  startTitle,
} from "../start-kinds.ts";
import { ScopeChoice } from "../start-options.tsx";
import { Button } from "../ui/button.tsx";
import { Field, FieldDescription, FieldLabel } from "../ui/field.tsx";
import { Input } from "../ui/input.tsx";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "../ui/item.tsx";
import { Textarea } from "../ui/textarea.tsx";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group.tsx";
import { AgentChoices } from "./AgentChoices.tsx";
import { ChoiceCards } from "./ChoiceCards.tsx";
import { followCandidate, sketchBoards, useFollowBoard } from "./follow.ts";
import { PagePicker, useHasApp } from "./PagePicker.tsx";
import { startPrompt } from "./prompts.ts";
import { type DraftReference, DraftReferences, draftPatches } from "./References.tsx";
import { SketchbookMark } from "./SketchbookMark.tsx";

type Origin = "existing" | "new";

const EMPTY_BOARDS: never[] = [];

/** The goal choice that opens a box for the person's own words. */
const OTHER = "other";
/** The goal goes to the agent in its first message, never into an image prompt. */
const GOAL_MAX = 600;

const PAGE_INTRO =
  "Your agent writes a brief for you to correct, then the directions you ask for, each with its colours and type. You narrow them down while image models draw inspiration and full-page mocks you can revise in words. The ones you choose inspire the screens your agent designs, with your components and your design's rules.";

/** A page or something new that keeps a board's look: its directions are layouts. */
const FOLLOW_INTRO: Partial<Record<StartKind, string>> = {
  page: "Your agent writes a brief for you to correct, then the layouts you ask for, each sketched with your components in the look you're keeping, beside the page as it is. Keep the ones worth designing, and your agent finishes them as screens on that board.",
  new: "Your agent asks what it must say and writes a brief for you to correct, then the layouts you ask for, each sketched with your components in the look you're keeping. Keep the ones worth designing, and your agent finishes them as screens on that board.",
};

const INTRO: Record<StartKind, string> = {
  page: PAGE_INTRO,
  new: "Your agent asks what it must say, a few questions at a time, and writes a brief for you to correct. Then you narrow its directions down while image models draw them, and the ones you choose inspire the screens it designs.",
  component:
    "Your agent reads the component from the code and writes a brief for you to correct, then tries it several ways in the page around it. The rest of the page stays as it is.",
  capture:
    "Your agent reads the captured page, its real copy top to bottom, and writes a brief for you to correct. A page not captured yet, your agent captures first; sign in when the browser asks.",
  look: "Your agent proposes the directions you ask for, each a palette and a type pairing, in light and dark. You keep the ones you like, see them drawn as inspiration and mocks, and keep one as a theme look your screens are designed with.",
};

/** The goals offered beside a start, as a first line for the agent; none for a start that already says it. */
const GOALS: Partial<Record<StartKind, { label: string; goals: string[]; placeholder: string }>> = {
  page: {
    label: "What should the page do better?",
    goals: [
      "Make it clearer what we do",
      "Make it feel more premium",
      "Get more people to sign up",
    ],
    placeholder:
      "Make the pricing page feel calmer and more premium, and make the plans easier to compare.",
  },
  capture: {
    label: "What should the page do better?",
    goals: [
      "Make it clearer what we do",
      "Make it feel more premium",
      "Get more people to sign up",
    ],
    placeholder: "Make it calmer, and make the main action easier to find.",
  },
  look: {
    label: "What should it feel like?",
    goals: ["Calmer and more refined", "Warmer and more human", "Bolder and more distinctive"],
    placeholder: "Like a print magazine, but still easy to read on a phone.",
  },
};

const LOOK_ORIGINS: Record<Origin, { title: string; body: string }> = {
  existing: {
    title: "A theme look for this app",
    body: "Your agent reads the app's theme and pages, and proposes where to take them.",
  },
  new: {
    title: "A theme look for something new",
    body: "Your agent asks what you're building and who it's for, then proposes theme looks for it.",
  },
};

/** A captured page, or one still to capture at a URL the agent opens. */
const CAPTURE_TYPING = {
  label: "Capture a URL",
  placeholder: "http://localhost:3000/pricing",
  hint: "Your agent opens it in a browser and captures it before writing the brief.",
  as: (text: string): SketchbookPage | null =>
    /^https?:\/\/\S+$/.test(text) && text.length <= 2000
      ? { label: text.slice(0, 200), captureUrl: text }
      : null,
};

/** Whether an entry point's page is one this start can use: a capture start needs a captured page. */
const usesPage = (kind: StartKind, page: SketchbookPage): boolean =>
  kind === "page" ||
  kind === "component" ||
  (kind === "capture" && Boolean(page.captureId || page.captureUrl));

/** A page an entry point already picked: shown as picked, with a way to pick another. */
function KnownPage({ page, onClear }: { page: SketchbookPage; onClear: () => void }) {
  return (
    <Field>
      <FieldLabel>The page to redesign</FieldLabel>
      <Item variant="outline" size="sm" data-start-known-page>
        <ItemContent className="min-w-0">
          <ItemTitle>{page.label}</ItemTitle>
          {page.route && page.route !== page.label ? (
            <ItemDescription className="text-xs">{page.route}</ItemDescription>
          ) : null}
        </ItemContent>
        <ItemActions>
          <Button variant="ghost" size="xs" onClick={onClear}>
            <X />
            Pick another
          </Button>
        </ItemActions>
      </Item>
    </Field>
  );
}

/** What a start still needs before an agent can run it, said in a few words; null once it has it. */
function missing(
  kind: StartKind,
  fields: { page: SketchbookPage | null; component: string; request: string },
  scope: { asked: boolean; scope: SketchbookScope; changes: string },
): string | null {
  if (kind === "new" && !fields.request.trim()) return "Say what it should design first.";
  if (kind === "component" && !fields.component.trim()) return "Name the component first.";
  if (kind === "capture" && !fields.page) return "Pick a captured page or enter its URL first.";
  if (scope.asked && !changesSaid(scope.scope, scope.changes))
    return "Say what should change first.";
  return null;
}

/**
 * Where a sketchbook starts: what it is for — a page of the app or a new one,
 * something new in the person's words, a component, a captured page, or a
 * Look — and, for something the app has, what may change. Then the agent
 * that runs it. Nothing is created until they pick the agent. How many
 * directions is not asked: that comes once the brief is written.
 */
export function StartPage({ start }: { start: StartRequest }) {
  const begin = useCanvas((s) => s.beginSketchbook);
  const home = useCanvas((s) => s.openSketchbook);
  const restart = useCanvas((s) => s.startSketchbook);
  const kind = start.kind;
  const hasApp = useHasApp();
  const [known, setKnown] = useState<SketchbookPage | null>(
    start.page && usesPage(kind, start.page) ? start.page : null,
  );
  const [picked, setPicked] = useState<SketchbookPage | null>(null);
  const [newPage, setNewPage] = useState(false);
  const [lookOrigin, setLookOrigin] = useState<Origin>("existing");
  const [component, setComponent] = useState(start.component ?? "");
  const [request, setRequest] = useState(start.request ?? "");
  const [scope, setScopeState] = useState<SketchbookScope>("all");
  // Once the person picks, the default stops following what the start resolves.
  const [scopeTouched, setScopeTouched] = useState(false);
  const setScope = (next: SketchbookScope) => {
    setScopeTouched(true);
    setScopeState(next);
  };
  const [followPicked, setFollowPicked] = useState<string | null>(null);
  const boards = useCanvas((s) => s.design?.boards ?? EMPTY_BOARDS);
  const sketchbooks = useCanvas((s) => s.sketchbooks);
  const loadSketchbooks = useCanvas((s) => s.loadSketchbooks);
  // A sketchbook's layouts board is never one to follow: the list says which
  // those are, so the start waits for it (or for it to fail).
  const [listRead, setListRead] = useState(sketchbooks !== null);
  useEffect(() => {
    if (sketchbooks !== null) {
      setListRead(true);
      return;
    }
    let alive = true;
    void loadSketchbooks()
      .catch(() => undefined)
      .finally(() => alive && setListRead(true));
    return () => {
      alive = false;
    };
  }, [sketchbooks, loadSketchbooks]);
  const sketchBoardIds = sketchBoards(sketchbooks);
  const [changes, setChanges] = useState("");
  // One of the goals, or OTHER for the person's own words; null for none yet.
  const [choice, setChoice] = useState<string | null>(null);
  const [own, setOwn] = useState("");
  const [references, setReferences] = useState<DraftReference[]>([]);
  // A design with no app has nothing of its own to start from.
  useEffect(() => {
    if (hasApp === false) setLookOrigin("new");
  }, [hasApp]);
  const onPage = useCallback((page: SketchbookPage | null) => setPicked(page), []);

  const page = known ?? picked;
  const follow = useFollowBoard(followPicked ?? followCandidate(start.board, page));
  const subject: SketchbookSubject = kind === "look" ? "look" : "page";
  const origin: Origin =
    kind === "look" ? lookOrigin : kind === "new" ? (hasApp ? "existing" : "new") : "existing";
  const existing = existingThing({ kind, newPage: page?.new ?? newPage });
  // Something new asks only whether to follow a board; with none, it starts fresh.
  const askScope = kind !== "look" && (existing || Boolean(follow));
  // A start with a board to follow keeps that board's look unless the person says otherwise.
  useEffect(() => {
    if (scopeTouched || follow === undefined) return;
    setScopeState(follow ? "layout" : "all");
  }, [follow, scopeTouched]);
  // What the person asks to change keeps the rest of this board's look too.
  const following = askScope && scope !== "all" && follow ? follow : null;
  const goals = GOALS[kind];
  const goalPicked = choice === OTHER || (choice && goals?.goals.includes(choice)) ? choice : null;
  const goal = goalPicked === OTHER ? own : (goalPicked ?? "");
  const text = startPrompt(subject, origin, goal);
  // Until the board's look is read, the scope hasn't settled on following it.
  const blocked =
    follow === undefined || !listRead
      ? "Reading the board's look…"
      : missing(kind, { page, component, request }, { asked: askScope, scope, changes });

  return (
    <div className="flex-1 overflow-y-auto p-10" data-sketchbook-start={kind}>
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2 self-start text-muted-foreground"
          onClick={() =>
            void home(null).catch((err) => toastError(err, "Could not open the sketchbook"))
          }
        >
          <ChevronLeft />
          Sketchbook
        </Button>
        <div className="flex flex-col gap-3">
          <SketchbookMark className="size-10" />
          <h1 className="text-2xl font-semibold tracking-tight">{startTitle(kind)}</h1>
          <p className="text-sm text-muted-foreground">
            {(following ? FOLLOW_INTRO[kind] : undefined) ?? INTRO[kind]}
          </p>
        </div>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          spacing={2}
          className="w-full flex-wrap"
          aria-label="Start"
          value={kind}
          onValueChange={(next) =>
            next && next !== kind
              ? void restart({
                  ...start,
                  kind: next as StartKind,
                  ...(page && !page.new ? { page } : {}),
                  ...(component.trim() ? { component } : {}),
                  ...(request.trim() ? { request } : {}),
                }).catch((err) => toastError(err, "Could not start a sketchbook"))
              : null
          }
        >
          {START_KINDS.filter(
            (s) => s.kind === kind || startKindsFor(hasApp).some((k) => k.kind === s.kind),
          ).map((s) => (
            <ToggleGroupItem key={s.kind} value={s.kind} data-start-kind={s.kind}>
              <s.Icon />
              {s.title}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>

        {kind === "look" ? (
          <ChoiceCards
            label="What it's for"
            className="grid gap-3 sm:grid-cols-2"
            value={lookOrigin}
            options={(["existing", "new"] as const).map((value) => ({
              value,
              ...LOOK_ORIGINS[value],
            }))}
            onChange={setLookOrigin}
          />
        ) : null}

        {kind === "new" ? (
          <Field>
            <FieldLabel htmlFor="sketchbook-request">What should it design?</FieldLabel>
            <Textarea
              id="sketchbook-request"
              rows={3}
              autoFocus={!request}
              maxLength={10_000}
              placeholder="e.g. a pricing page with three tiers and a FAQ"
              value={request}
              onChange={(e) => setRequest(e.target.value)}
            />
          </Field>
        ) : null}

        {kind === "component" ? (
          <Field>
            <FieldLabel htmlFor="sketchbook-component">Component</FieldLabel>
            <Input
              id="sketchbook-component"
              autoFocus={!component}
              maxLength={2000}
              placeholder="e.g. sidebar, pricing card, filter chip row"
              value={component}
              onChange={(e) => setComponent(e.target.value)}
            />
            <FieldDescription>
              Whatever you'd call it in a code review — the agent finds it.
            </FieldDescription>
          </Field>
        ) : null}

        {known ? (
          <KnownPage page={known} onClear={() => setKnown(null)} />
        ) : kind === "page" ? (
          <PagePicker onChange={onPage} allowNew onMode={(mode) => setNewPage(mode === "new")} />
        ) : kind === "component" ? (
          <PagePicker
            onChange={onPage}
            label="The page it's on"
            hint="Optional: your agent finds it in the code either way."
          />
        ) : kind === "capture" ? (
          <PagePicker
            onChange={onPage}
            label="The page"
            only={["capture"]}
            hint="Your agent reads the capture, its real copy top to bottom."
            typing={CAPTURE_TYPING}
          />
        ) : null}

        {askScope ? (
          <ScopeChoice
            id="sketchbook-changes"
            scope={scope}
            onScope={setScope}
            changes={changes}
            onChanges={setChanges}
            fresh={!existing}
            follow={
              follow
                ? {
                    board: follow,
                    boards: boards.filter((b) => !b.archivedAt && !sketchBoardIds.has(b.id)),
                    onBoard: setFollowPicked,
                  }
                : undefined
            }
          />
        ) : null}

        {goals ? (
          <Field>
            <FieldLabel id="sketchbook-goal-label">{goals.label}</FieldLabel>
            <ToggleGroup
              type="single"
              variant="outline"
              spacing={2}
              className="w-full flex-wrap"
              aria-labelledby="sketchbook-goal-label"
              value={goalPicked ?? ""}
              onValueChange={(v) => setChoice(v || null)}
            >
              {goals.goals.map((g) => (
                <ToggleGroupItem key={g} value={g} data-sketchbook-goal={g}>
                  {g}
                </ToggleGroupItem>
              ))}
              <ToggleGroupItem value={OTHER} data-sketchbook-goal={OTHER}>
                Something else…
              </ToggleGroupItem>
            </ToggleGroup>
            {goalPicked === OTHER ? (
              <Textarea
                id="sketchbook-goal"
                rows={3}
                autoFocus
                aria-labelledby="sketchbook-goal-label"
                maxLength={GOAL_MAX}
                placeholder={goals.placeholder}
                value={own}
                onChange={(e) => setOwn(e.target.value)}
              />
            ) : null}
            <FieldDescription>
              {goalPicked === OTHER
                ? "In your own words."
                : "Pick one or say it yourself; pick none and your agent asks."}
            </FieldDescription>
          </Field>
        ) : null}
        <DraftReferences value={references} onChange={setReferences} />
        <div className="flex flex-col gap-2">
          <h2 className="text-sm font-medium">Run it with</h2>
          <AgentChoices
            prompt={text}
            blocked={blocked}
            onPick={(agentStart) =>
              begin(
                {
                  subject,
                  origin,
                  page: kind === "look" || kind === "new" ? null : page,
                  ...(askScope ? { scope, ...(scope === "custom" ? { changes } : {}) } : {}),
                  ...(following ? { board: following.id, look: following.look } : {}),
                  ...(kind === "new" ? { request } : {}),
                  ...(kind === "component" ? { component } : {}),
                },
                text,
                agentStart,
                draftPatches(references),
              )
            }
          />
        </div>
      </div>
    </div>
  );
}
