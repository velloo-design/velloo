import type { Theme } from "@velloo/schema";
import {
  ArrowLeft,
  ArrowRight,
  Copy,
  ListChecks,
  type LucideIcon,
  Palette,
  SquareRoundCorner,
  SwatchBook,
  TriangleAlert,
  Type,
} from "lucide-react";
import { useState } from "react";
import { theme as themeApi } from "../../api.ts";
import { useCanvas } from "../../store.ts";
import { pushToast, toastError } from "../../toast.ts";
import { ConfirmDialog } from "../ConfirmDialog.tsx";
import { Loading } from "../Loading.tsx";
import { SketchbookStartMenu } from "../Sketchbook/SketchbookStartMenu.tsx";
import { themeLabel } from "../theme-label.ts";
import { FontBrowser } from "../typography/FontBrowser.tsx";
import { assignSpec, leadFamily } from "../typography/FontsSection.tsx";
import { Badge } from "../ui/badge.tsx";
import { Button } from "../ui/button.tsx";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "../ui/item.tsx";
import { Tabs, TabsList, TabsTrigger } from "../ui/tabs.tsx";
import { PROPOSE_LANGUAGE_PROMPT } from "./agent-prompt.ts";
import { markLanguageSet } from "./language-set.ts";
import { RulesStep } from "./RulesStep.tsx";
import { radiusLabel, radiusToPx } from "./radius.ts";
import { ShapeStep } from "./ShapeStep.tsx";
import { ColourControls, TypeControls, useContrastFailures } from "./ThemeControls.tsx";

type StepId = "colour" | "type" | "shape" | "rules";

const STEPS: ReadonlyArray<{ id: StepId; label: string; icon: LucideIcon; ask: string }> = [
  {
    id: "colour",
    label: "Colour",
    icon: Palette,
    ask: "Pick a direction or a colour of your own to start from, then change any role.",
  },
  {
    id: "type",
    label: "Type",
    icon: Type,
    ask: "Choose the faces and the rhythm. The specimen's ladder follows as you go.",
  },
  {
    id: "shape",
    label: "Shape",
    icon: SquareRoundCorner,
    ask: "How round the corners are, everywhere.",
  },
  {
    id: "rules",
    label: "Rules",
    icon: ListChecks,
    ask: "A few rules in plain words. Optional — but they are what your agent and reviews are held to.",
  },
];

function faceOf(theme: Theme, role: string | undefined): string {
  const stack = theme.typography.fontFamily?.[role ?? "sans"];
  return stack ? leadFamily(stack) : "System";
}

async function copyPrompt(): Promise<void> {
  try {
    await navigator.clipboard.writeText(PROPOSE_LANGUAGE_PROMPT);
    pushToast({ kind: "success", message: "Prompt copied — paste it to your coding agent." });
  } catch {
    pushToast({
      kind: "info",
      message: "Copy failed — ask your agent to propose a design language.",
    });
  }
}

/**
 * The design-language stage: colour, type, shape and rules, edited beside a
 * specimen of the design's own components.
 *
 * It has two shapes. Someone defining a language for the first time is walked
 * through it one decision at a time, and a step is only "done" once they have
 * been through it. Someone reviewing a language that exists — an agent's
 * proposal, or their own from last month — gets all four laid out to move
 * between, with nothing claiming to be finished or unfinished.
 *
 * Its subject is one theme — the one the board behind it uses, or one being
 * made. The rules are the exception: they are the whole design's, whichever
 * theme is open.
 *
 * Edits are live. Cancel is what undoes them: it puts the theme and rules back
 * as they stood when the stage opened, and a theme made for this visit goes.
 */
export function LanguageStage() {
  const theme = useCanvas((s) => s.theme);
  const themeName = useCanvas((s) => s.themeName);
  const rules = useCanvas((s) => s.languageRules);
  const mode = useCanvas((s) => s.languageMode);
  const baseline = useCanvas((s) => s.languageBaseline);
  const isNew = useCanvas((s) => s.languageThemeIsNew);
  const onBoard = useCanvas((s) => s.currentBoardId !== null);
  const themeCount = useCanvas((s) => s.folderConfig?.themes.length ?? 1);
  const folderId = useCanvas((s) => s.design?.folderId);
  const refreshTheme = useCanvas((s) => s.refreshTheme);
  const finishLanguage = useCanvas((s) => s.finishLanguage);
  const cancelLanguage = useCanvas((s) => s.cancelLanguage);
  const wsConnected = useCanvas((s) => s.wsConnected);
  const scheme = useCanvas((s) => s.languageScheme);
  const setScheme = useCanvas((s) => s.setLanguageScheme);
  const [step, setStep] = useState<StepId>("colour");
  // Guided only: the furthest step reached. Steps past it are not offered yet.
  const [reached, setReached] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [browsingRole, setBrowsingRole] = useState<string | null>(null);
  const failures = useContrastFailures();

  if (!theme || !rules || !baseline) {
    return (
      <aside className="w-[360px] shrink-0 border-r bg-card grid place-items-center">
        <Loading size={24} label="Opening the design language…" className="flex-col" />
      </aside>
    );
  }

  if (browsingRole !== null) {
    const stack = theme.typography.fontFamily?.[browsingRole];
    return (
      <aside className="w-[360px] shrink-0 border-r bg-card flex flex-col min-h-0">
        <FontBrowser
          role={browsingRole}
          current={stack ? leadFamily(stack) : undefined}
          onBack={() => setBrowsingRole(null)}
          onPick={(font) => {
            setBrowsingRole(null);
            void themeApi.setFonts(themeName, [assignSpec(browsingRole, font)]).catch((err) => {
              toastError(err, "Could not set the face");
              void refreshTheme();
            });
          }}
        />
      </aside>
    );
  }

  const dirty =
    JSON.stringify(theme) !== JSON.stringify(baseline.theme) ||
    rules.intent !== baseline.rules.intent ||
    JSON.stringify(rules.rules) !== JSON.stringify(baseline.rules.rules);

  const done = () => {
    // "Set" is about the design's own language; another theme does not settle it.
    if (themeName === "default") markLanguageSet(folderId);
    void finishLanguage().catch((err) => toastError(err, "Could not close"));
  };
  const discard = () => {
    setConfirming(false);
    void cancelLanguage().catch((err) => toastError(err, "Could not undo the changes"));
  };

  const index = STEPS.findIndex((s) => s.id === step);
  const current = STEPS[index] ?? STEPS[0];
  const next = STEPS[index + 1];
  const goTo = (target: number) => {
    const to = STEPS[target];
    if (!to) return;
    setStep(to.id);
    setReached((r) => Math.max(r, target));
  };

  const typeset = theme.typography.typesets?.default;
  const radius = radiusToPx(theme.radius.md ?? theme.radius.lg ?? theme.radius.sm);
  const dos = rules.rules.filter((r) => r.kind === "do").length;
  const summaries: Record<StepId, string> = {
    colour:
      failures > 0
        ? `${failures} text ${failures === 1 ? "pair fails" : "pairs fail"} contrast`
        : "Every text pair passes contrast",
    type: `${faceOf(theme, typeset?.fontHeading ?? typeset?.fontBody)} · ${faceOf(theme, typeset?.fontBody)}`,
    shape: radius === null ? "Custom radius" : `${radiusLabel(radius)} · ${radius}px corners`,
    rules:
      rules.rules.length === 0 ? "None stated" : `${dos} do · ${rules.rules.length - dos} don't`,
  };

  return (
    <aside
      data-language-stage={mode}
      className="w-[360px] shrink-0 border-r bg-card flex flex-col min-h-0"
      // Everything here edits the design — match the panes while the daemon is away.
      inert={!wsConnected}
    >
      <header className="flex items-start gap-2.5 border-b p-3">
        <div className="size-8 grid place-items-center rounded-lg bg-primary/10 text-primary shrink-0">
          <SwatchBook className="size-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">Design language</div>
          {/* Said only where it could be in doubt: a design with one theme has one language.
              On its own line, since beside the title it has no room next to Cancel and Done. */}
          {themeName !== "default" || themeCount > 1 ? (
            <Badge
              variant="secondary"
              className="my-0.5 max-w-full"
              data-language-theme={themeName}
            >
              <span className="truncate">{themeLabel(themeName)}</span>
            </Badge>
          ) : null}
          <p className="text-xs text-muted-foreground">
            {isNew
              ? onBoard
                ? "A new look. Done puts this board on it; Cancel discards it."
                : "A new look. Done keeps it and starts a board in it; Cancel discards it."
              : themeName === "default" && themeCount <= 1
                ? "Changes show at once, on every board. Cancel puts them back."
                : "Changes show at once, on the boards that use this look. Cancel puts them back."}
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            if (dirty) setConfirming(true);
            // A theme made for this visit has to be taken away again even
            // untouched; otherwise nothing changed, so there is nothing to
            // put back and no write to make.
            else if (isNew) discard();
            else void finishLanguage();
          }}
        >
          Cancel
        </Button>
        {mode === "review" ? (
          <Button size="sm" onClick={done}>
            Done
          </Button>
        ) : null}
      </header>

      {mode === "guided" ? (
        <div className="flex flex-col gap-2 border-b p-3">
          <Tabs value={step} onValueChange={(v) => setStep(v as StepId)}>
            <TabsList className="h-8 w-full">
              {STEPS.map((s, i) => (
                <TabsTrigger key={s.id} value={s.id} disabled={i > reached} className="text-xs">
                  {s.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <p className="text-xs text-muted-foreground">
            <span className="font-medium text-foreground">
              Step {index + 1} of {STEPS.length}.
            </span>{" "}
            {current?.ask}
          </p>
        </div>
      ) : (
        <nav aria-label="Design language" className="flex flex-col gap-0.5 border-b p-2">
          {STEPS.map(({ id, label, icon: Icon }) => (
            <Item
              key={id}
              asChild
              size="xs"
              variant={step === id ? "muted" : "default"}
              className="cursor-pointer text-left hover:bg-muted/50"
            >
              <button
                type="button"
                aria-current={step === id ? "page" : undefined}
                onClick={() => setStep(id)}
              >
                <ItemMedia>
                  <Icon
                    className={step === id ? "size-4 text-primary" : "size-4 text-muted-foreground"}
                  />
                </ItemMedia>
                <ItemContent className="gap-0">
                  <ItemTitle className="text-[13px]">{label}</ItemTitle>
                  <ItemDescription className="text-[11px]">{summaries[id]}</ItemDescription>
                </ItemContent>
                {id === "colour" && failures > 0 ? (
                  <ItemActions>
                    <TriangleAlert
                      className="size-3.5 text-destructive"
                      aria-label="Needs attention"
                    />
                  </ItemActions>
                ) : null}
              </button>
            </Item>
          ))}
        </nav>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto scroll-stable">
        {step === "colour" ? (
          <div className="p-4">
            <ColourControls
              theme={theme}
              startFirst={mode === "guided"}
              scheme={scheme}
              onSchemeChange={setScheme}
            />
          </div>
        ) : step === "type" ? (
          <div className="p-4">
            <TypeControls theme={theme} onBrowse={setBrowsingRole} baselineOnly />
          </div>
        ) : step === "shape" ? (
          <div className="p-4">
            <ShapeStep theme={theme} />
          </div>
        ) : (
          <>
            {themeName === "default" && themeCount <= 1 ? null : (
              <p className="border-b bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
                These rules belong to the whole design, every theme look included. A theme look's
                own rules are in its Theme looks rail.
              </p>
            )}
            <RulesStep state={rules} />
          </>
        )}
      </div>

      {mode === "guided" ? (
        <footer className="flex items-center justify-between gap-2 border-t p-2">
          <Button variant="ghost" size="sm" disabled={index === 0} onClick={() => goTo(index - 1)}>
            <ArrowLeft />
            Back
          </Button>
          {/* Leaving for a sketchbook keeps the stage's edits as Done does: never
              for a new theme still being defined, which only Done may pin. */}
          {isNew ? null : <SketchbookStartMenu className="ml-auto" />}
          {next ? (
            <Button size="sm" onClick={() => goTo(index + 1)}>
              Next: {next.label}
              <ArrowRight />
            </Button>
          ) : (
            <Button size="sm" onClick={done}>
              Done
            </Button>
          )}
        </footer>
      ) : (
        <footer className="flex flex-wrap items-center gap-2 border-t p-2">
          {/* An agent proposes the design's own language; another theme is a
              person's variation on it. */}
          {themeName === "default" ? (
            <Button variant="ghost" size="xs" onClick={() => void copyPrompt()}>
              <Copy />
              Copy a prompt to have your agent propose one
            </Button>
          ) : null}
          <SketchbookStartMenu />
        </footer>
      )}

      <ConfirmDialog
        open={confirming}
        title={isNew ? `Discard ${themeName}?` : "Discard these changes?"}
        description={
          isNew
            ? "The new theme look is removed, and the rules go back to how they were."
            : "The theme and the rules go back to how they were when you opened the design language."
        }
        confirmLabel="Discard"
        onConfirm={discard}
        onCancel={() => setConfirming(false)}
      />
    </aside>
  );
}
