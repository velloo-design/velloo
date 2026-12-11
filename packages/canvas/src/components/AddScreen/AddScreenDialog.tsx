import type { SketchbookPage } from "@velloo/schema";
import { Copy, LayoutTemplate, PenLine } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { mutate } from "../../api.ts";
import { useCanvas } from "../../store.ts";
import { toastError } from "../../toast.ts";
import { useViewportPresets } from "../../viewport-presets.ts";
import { Choices } from "../Choices.tsx";
import { AgentChoices } from "../Sketchbook/AgentChoices.tsx";
import { StartRow } from "../Sketchbook/flows.tsx";
import { PagePicker, useHasApp } from "../Sketchbook/PagePicker.tsx";
import { SketchbookMark } from "../Sketchbook/SketchbookMark.tsx";
import { START_KINDS, startKindsFor } from "../start-kinds.ts";
import { themeLabel } from "../theme-label.ts";
import { Button } from "../ui/button.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog.tsx";
import { Field, FieldDescription, FieldLabel, FieldLegend, FieldSet } from "../ui/field.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select.tsx";
import { Textarea } from "../ui/textarea.tsx";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group.tsx";
import {
  boardLook,
  boardPage,
  designNewScreen,
  looksToStartFrom,
  newScreenAsk,
  PORTABLE,
  type ScreenStart,
  sketchbookFromBoard,
} from "./ways.ts";

interface Props {
  /** Board the screen goes on; null = closed. */
  boardId: string | null;
  /** The way it opens on. */
  start?: ScreenStart | undefined;
  onClose: () => void;
}

const WAYS: { value: ScreenStart; label: string; Icon: typeof Copy; says: string }[] = [
  {
    value: "existing",
    label: "Existing screen",
    Icon: Copy,
    says: "Show a screen this design already has, at another size or beside others.",
  },
  {
    value: "new",
    label: "New screen",
    Icon: PenLine,
    says: "Say what it should be, and your agent designs it here.",
  },
  {
    value: "sketchbook",
    label: "Sketchbook",
    Icon: SketchbookMark as typeof Copy,
    says: "Explore directions as mood boards and mocks before your agent designs it.",
  },
];

/**
 * A screen onto a board, three ways: a frame of a screen the design already
 * has, a new one an agent designs (described, or recreated from a page of the
 * app, in one of the design's Looks), or a sketchbook first. The agent work
 * names its agent here, before anything runs, the way init does.
 */
export function AddScreenDialog({ boardId, start, onClose }: Props) {
  // With no screens yet there is nothing to show again: a new one comes first.
  const hasScreens = useCanvas((s) => (s.design?.screens.length ?? 0) > 0);
  const opening = start ?? (hasScreens ? "existing" : "new");
  const [way, setWay] = useState<ScreenStart>(opening);
  const openingRef = useRef(opening);
  openingRef.current = opening;

  // Only on opening: a screen landing while it is open must not switch the tab under the person.
  useEffect(() => {
    if (boardId !== null) setWay(openingRef.current);
  }, [boardId]);

  return (
    <Dialog open={boardId !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg" data-add-screen>
        <DialogHeader>
          <DialogTitle>Add a screen</DialogTitle>
          <DialogDescription>{WAYS.find((w) => w.value === way)?.says}</DialogDescription>
        </DialogHeader>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={way}
          onValueChange={(next) => (next ? setWay(next as ScreenStart) : null)}
          className="self-start"
          aria-label="How to add the screen"
        >
          {WAYS.map((w) => (
            <ToggleGroupItem key={w.value} value={w.value} data-add-screen-way={w.value}>
              <w.Icon />
              {w.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {boardId === null ? null : way === "new" ? (
          <NewScreen boardId={boardId} onClose={onClose} />
        ) : way === "existing" ? (
          <ExistingScreen boardId={boardId} onClose={onClose} />
        ) : (
          <FromSketchbook boardId={boardId} onClose={onClose} />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Place a screen the design already has, at a viewport preset: the server positions the frame. */
function ExistingScreen({ boardId, onClose }: { boardId: string; onClose: () => void }) {
  const screens = useCanvas((s) => s.design?.screens ?? []);
  const presets = useViewportPresets();
  const [screenId, setScreenId] = useState(() => screens[0]?.id ?? "");
  const [presetName, setPresetName] = useState(() => presets[presets.length - 1]?.name ?? "");

  const submit = () => {
    const preset = presets.find((p) => p.name === presetName) ?? presets[0];
    if (!screenId || !preset) return;
    onClose();
    void mutate
      .addFrame({ boardId, screenId, w: preset.w, h: preset.h })
      .catch((err) => toastError(err, "Could not add frame"));
  };

  return (
    <>
      {screens.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          This design has no screens yet. Design a new one, or start with a sketchbook.
        </p>
      ) : (
        <div className="grid gap-4">
          <Field>
            <FieldLabel htmlFor="add-frame-screen">Screen</FieldLabel>
            <Select value={screenId} onValueChange={setScreenId}>
              <SelectTrigger id="add-frame-screen" className="w-full">
                <SelectValue placeholder="Pick a screen" />
              </SelectTrigger>
              <SelectContent>
                {screens.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldDescription>Edits show in every frame of it, on every board.</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="add-frame-size">Size</FieldLabel>
            <Select value={presetName} onValueChange={setPresetName}>
              <SelectTrigger id="add-frame-size" className="w-full">
                <SelectValue placeholder="Pick a size" />
              </SelectTrigger>
              <SelectContent>
                {presets.map((p) => (
                  <SelectItem key={p.name} value={p.name}>
                    {p.name} — {p.w}×{p.h}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="button" onClick={submit} disabled={!screenId || !presetName}>
          Add frame
        </Button>
      </DialogFooter>
    </>
  );
}

type From = "describe" | "page";

/**
 * What the new screen is — described, or a page of the app recreated — and
 * the Look it is designed in; then the agent that designs it, started at once.
 */
function NewScreen({ boardId, onClose }: { boardId: string; onClose: () => void }) {
  const hasApp = useHasApp();
  const looks = useCanvas((s) => s.looks);
  const refreshLooks = useCanvas((s) => s.refreshLooks);
  const [boardLookName, setBoardLookName] = useState<string | null>(null);
  const [from, setFrom] = useState<From>("describe");
  const [what, setWhat] = useState("");
  const [page, setPage] = useState<SketchbookPage | null>(null);
  const [look, setLook] = useState<string | null>(null);

  useEffect(() => {
    void refreshLooks().catch(() => {});
  }, [refreshLooks]);
  useEffect(() => {
    let alive = true;
    boardLook(boardId)
      .then((name) => alive && setBoardLookName(name))
      .catch(() => alive && setBoardLookName("default"));
    return () => {
      alive = false;
    };
  }, [boardId]);
  const currentLook = boardLookName ?? "default";

  const recreate = hasApp === true && from === "page";
  const screen = { what, page: recreate ? page : null, look: look ?? currentLook };
  const names = looksToStartFrom(looks).map((l) => l.name);
  const lookNames = names.includes(screen.look) ? names : [screen.look, ...names];
  const blocked = recreate
    ? page
      ? null
      : "Pick the page first."
    : what.trim()
      ? null
      : "Say what it should be first.";

  return (
    <div className="grid gap-5">
      {hasApp ? (
        <FieldSet>
          <FieldLegend variant="label">Start from</FieldLegend>
          <Choices<From>
            label="Start from"
            columns={2}
            value={from}
            onChange={setFrom}
            choices={[
              {
                value: "describe",
                label: "Something new",
                hint: "Describe it, and your agent designs it from your components",
                icon: <PenLine />,
              },
              {
                value: "page",
                label: "A page of your app",
                hint: "Your agent recreates it here from its code",
                icon: <LayoutTemplate />,
              },
            ]}
          />
        </FieldSet>
      ) : null}
      {recreate ? (
        <PagePicker
          onChange={setPage}
          label="The page"
          only={PORTABLE}
          hint="Your agent rebuilds it here from its code, with your components."
        />
      ) : (
        <Field>
          <FieldLabel htmlFor="add-screen-what">What should it be?</FieldLabel>
          <Textarea
            id="add-screen-what"
            rows={3}
            autoFocus
            maxLength={2000}
            value={what}
            onChange={(e) => setWhat(e.target.value)}
            placeholder="e.g. a pricing page with three plans and a FAQ"
          />
        </Field>
      )}
      <Field>
        <FieldLabel htmlFor="add-screen-look">Theme look</FieldLabel>
        <Select value={screen.look} onValueChange={setLook}>
          <SelectTrigger id="add-screen-look" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {lookNames.map((name) => (
              <SelectItem key={name} value={name}>
                {themeLabel(name)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <FieldDescription>
          {screen.look === currentLook
            ? "The board's look."
            : "The board is put on it, so its other screens show in it too."}
        </FieldDescription>
      </Field>
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">Design it with</h3>
        <AgentChoices
          prompt={newScreenAsk(boardId, screen).text}
          blocked={boardLookName === null ? "Reading the board…" : blocked}
          elsewhere={{
            suffix: `Use the velloo MCP server, on board ${boardId}.`,
            then: "the screen shows on this board as soon as it composes.",
          }}
          onPick={async (agent) => {
            onClose();
            await designNewScreen(boardId, screen, agent);
          }}
        />
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
      </DialogFooter>
    </div>
  );
}

/** The sketchbook's starts; one for a page or component opens on the board's page. */
function FromSketchbook({ boardId, onClose }: { boardId: string; onClose: () => void }) {
  const hasApp = useHasApp();
  const [page, setPage] = useState<SketchbookPage | null>(null);
  useEffect(() => {
    let alive = true;
    boardPage(boardId)
      .then((found) => alive && setPage(found))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [boardId]);
  // A screen on the board can be redesigned whether or not the design has an app.
  const starts = START_KINDS.filter(
    (s) => (s.kind === "page" && page) || startKindsFor(hasApp).some((k) => k.kind === s.kind),
  );
  return (
    <>
      <div className="grid gap-2" data-add-screen-sketchbook>
        {starts.map((s) => (
          <StartRow
            key={s.kind}
            kind={s.kind}
            body={
              page && (s.kind === "page" || s.kind === "component")
                ? `${s.kind === "page" ? "Starts" : "One part of it, starting"} from “${page.label}”, on this board.`
                : undefined
            }
            onPick={(kind) => {
              onClose();
              void sketchbookFromBoard(kind, page, boardId).catch((err) =>
                toastError(err, "Could not start a sketchbook"),
              );
            }}
          />
        ))}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
      </DialogFooter>
    </>
  );
}
