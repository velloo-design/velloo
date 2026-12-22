import { keepsLook, keptLook, type SketchbookDirection } from "@velloo/schema";
import { Frame, LayoutTemplate, MessageSquare, Pencil, Sparkles } from "lucide-react";
import { useState } from "react";
import { useCanvas } from "../../store.ts";
import { toastError } from "../../toast.ts";
import { EmptyState } from "../EmptyState.tsx";
import { themeLabel } from "../theme-label.ts";
import { Badge } from "../ui/badge.tsx";
import { Button } from "../ui/button.tsx";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "../ui/card.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog.tsx";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "../ui/field.tsx";
import { Input } from "../ui/input.tsx";
import { NativeSelect, NativeSelectOption } from "../ui/native-select.tsx";
import { Spinner } from "../ui/spinner.tsx";
import { Textarea } from "../ui/textarea.tsx";
import { HexText } from "./HexText.tsx";
import { InspirationPicker } from "./InspirationPicker.tsx";
import { ScreenPreview, SketchPending } from "./LayoutSketch.tsx";
import { ProposalPanel } from "./ProposalPanel.tsx";
import { proposeMore, reviseDirection } from "./prompts.ts";
import { DirectionReferences } from "./References.tsx";
import { SketchbookMark } from "./SketchbookMark.tsx";
import { KeepToggle, StepFrame, useMoveTo } from "./stage-parts.tsx";

/** Whether the open sketchbook keeps its look, so its directions are layouts. */
const useKeepsLook = () =>
  useCanvas((s) => (s.sketchbook ? keepsLook(s.sketchbook.sketchbook) : false));

/** Edit a direction's words: its name, its look, and its page. */
function DirectionEditor({
  direction,
  onClose,
}: {
  direction: SketchbookDirection;
  onClose: () => void;
}) {
  const update = useCanvas((s) => s.updateSketchbook);
  const [title, setTitle] = useState(direction.title);
  const [description, setDescription] = useState(direction.description);
  const [layout, setLayout] = useState(direction.layout);
  const look = useCanvas((s) => s.sketchbook?.sketchbook.subject === "look");
  const keeps = useKeepsLook();
  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Edit “{direction.title}”</DialogTitle>
          <DialogDescription>
            {keeps
              ? "The words your agent designs this layout from. Its sketch stays as it is: ask your agent to redraw it."
              : "Every image of this direction is drawn from these words. Its tokens stay as they are: ask your agent to revise them."}
          </DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="lb-dir-title">Name</FieldLabel>
            <Input id="lb-dir-title" value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor="lb-dir-desc">{keeps ? "What changes" : "The look"}</FieldLabel>
            <Textarea
              id="lb-dir-desc"
              rows={5}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
            <FieldDescription>
              {keeps
                ? "What leads, the hierarchy and the density, and what the page gets better at."
                : "Palette, type, texture, imagery and motifs: what the inspiration is drawn from."}
            </FieldDescription>
          </Field>
          {look ? null : (
            <Field>
              <FieldLabel htmlFor="lb-dir-layout">
                {keeps ? "Sections, top to bottom" : "The page in this look"}
              </FieldLabel>
              <Textarea
                id="lb-dir-layout"
                rows={3}
                value={layout}
                onChange={(e) => setLayout(e.target.value)}
              />
            </Field>
          )}
        </FieldGroup>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!title.trim() || !description.trim()}
            onClick={() =>
              void update({ directions: [{ id: direction.id, title, description, layout }] })
                .then(onClose)
                .catch((err) => toastError(err, "Could not save the direction"))
            }
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Ask the agent to revise a direction, its words and its tokens, in the person's words. */
function ReviseDirectionDialog({
  direction,
  onClose,
}: {
  direction: SketchbookDirection;
  onClose: () => void;
}) {
  const ask = useCanvas((s) => s.askSketchbookAgent);
  const keeps = useKeepsLook();
  const [request, setRequest] = useState("");
  const [sending, setSending] = useState(false);
  const send = () => {
    if (!request.trim() || sending) return;
    setSending(true);
    void ask(reviseDirection(direction.title, request))
      .then(onClose)
      .catch((err) => toastError(err, "Could not ask the agent"))
      .finally(() => setSending(false));
  };
  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Revise “{direction.title}”</DialogTitle>
          <DialogDescription>
            Your agent rewrites the direction and its {keeps ? "sketch" : "tokens"} to match, and
            the card updates when it does.
          </DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="lb-dir-ask">What to change</FieldLabel>
          <Textarea
            id="lb-dir-ask"
            rows={3}
            autoFocus
            placeholder={
              keeps
                ? "Put the plans first and the FAQ in two columns"
                : "Warmer, and less like a magazine; a rounder sans for the body"
            }
            value={request}
            onChange={(e) => setRequest(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send();
            }}
          />
        </Field>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!request.trim() || sending} onClick={send}>
            <MessageSquare />
            Ask the agent
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Where a direction's tokens will be, while the agent is still proposing them. */
function TokensPending() {
  return (
    <div
      data-tokens-pending
      className="flex min-h-48 flex-col items-center justify-center gap-2 rounded-lg border border-dashed p-6 text-center"
    >
      <Spinner className="text-muted-foreground" />
      <p className="text-sm font-medium">Your agent is proposing tokens</p>
      <p className="max-w-xs text-xs text-muted-foreground">
        Colours for light and dark, corners and a font pairing, shown here on your own components
        once they land.
      </p>
    </div>
  );
}

/**
 * A layout direction's body: what changes and its sections, then its sketch
 * beside the page as it is, both in the Look the sketchbook keeps.
 */
function LayoutBody({ direction, kept }: { direction: SketchbookDirection; kept: boolean }) {
  const file = useCanvas((s) => s.sketchbook?.sketchbook);
  const before = useCanvas((s) => {
    const screen = s.sketchbook?.sketchbook.page?.screenId;
    return screen && s.design?.screens.some((x) => x.id === screen) ? screen : null;
  });
  const sketch = useCanvas((s) =>
    direction.sketch && s.design?.screens.some((x) => x.id === direction.sketch)
      ? direction.sketch
      : null,
  );
  if (!file) return null;
  const look = keptLook(file);
  return (
    // Laid out by the card's own width: the Agent pane beside it can leave it narrow.
    <CardContent className={`@container flex flex-col gap-4 ${kept ? "" : "opacity-60"}`}>
      <div className="grid gap-4 text-sm @3xl:grid-cols-2">
        <p className="leading-relaxed">{direction.description}</p>
        {direction.layout ? (
          <p className="leading-relaxed text-muted-foreground">{direction.layout}</p>
        ) : null}
      </div>
      <DirectionReferences direction={direction} />
      <div className="flex flex-col gap-4 @2xl:flex-row">
        {before ? (
          <ScreenPreview
            screenId={before}
            look={look}
            label="As it is"
            name={`${direction.title} — as it is`}
          />
        ) : null}
        {sketch ? (
          <ScreenPreview
            screenId={sketch}
            look={look}
            label="This layout"
            name={`${direction.title} — this layout`}
          />
        ) : (
          <SketchPending />
        )}
      </div>
    </CardContent>
  );
}

/** One direction: its words beside its tokens on the design's components, kept or dropped. */
function DirectionCard({ direction }: { direction: SketchbookDirection }) {
  const id = useCanvas((s) => s.sketchbookId);
  const version = useCanvas((s) => s.sketchbook?.sketchbook.updatedAt ?? "");
  const update = useCanvas((s) => s.updateSketchbook);
  const keeps = useKeepsLook();
  const [editing, setEditing] = useState<"words" | "revise" | null>(null);
  const kept = !direction.dropped && direction.picked;
  const keep = (on: boolean) =>
    void update({
      directions: [
        { id: direction.id, picked: on, ...(on && direction.dropped && { dropped: false }) },
      ],
    }).catch((err) => toastError(err, "Could not change the direction"));
  return (
    <Card data-direction={direction.id} data-kept={kept}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {direction.title}
          {kept ? null : <Badge variant="outline">Dropped</Badge>}
        </CardTitle>
      </CardHeader>
      {keeps ? (
        <LayoutBody direction={direction} kept={kept} />
      ) : (
        <CardContent
          className={`grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] ${kept ? "" : "opacity-60"}`}
        >
          <div className="flex min-w-0 flex-col gap-3 text-sm">
            <p className="leading-relaxed">
              <HexText
                text={direction.description}
                onChange={(description) =>
                  void update({ directions: [{ id: direction.id, description }] }).catch((err) =>
                    toastError(err, "Could not change the colour"),
                  )
                }
              />
            </p>
            {direction.layout ? <p className="text-muted-foreground">{direction.layout}</p> : null}
            <DirectionReferences direction={direction} />
          </div>
          {direction.proposal && id ? (
            <ProposalPanel
              sketchbookId={id}
              direction={direction.id}
              name={direction.title}
              proposal={direction.proposal}
              version={version}
            />
          ) : (
            <TokensPending />
          )}
        </CardContent>
      )}
      <CardFooter className="flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => setEditing("words")}>
          <Pencil />
          Edit words
        </Button>
        <Button variant="outline" size="sm" onClick={() => setEditing("revise")}>
          <MessageSquare />
          Ask to revise
        </Button>
        <div className="flex-1" />
        <KeepToggle title={direction.title} kept={kept} onChange={keep} />
      </CardFooter>
      {editing === "words" ? (
        <DirectionEditor direction={direction} onClose={() => setEditing(null)} />
      ) : editing === "revise" ? (
        <ReviseDirectionDialog direction={direction} onClose={() => setEditing(null)} />
      ) : null}
    </Card>
  );
}

/**
 * Where a layout sketchbook goes from its directions: straight to the screens,
 * since the sketches already show the page in its look, or to mocks first.
 */
function LayoutsFooter() {
  const moveTo = useMoveTo();
  const kept = useCanvas(
    (s) => s.sketchbook?.sketchbook.directions.filter((d) => !d.dropped && d.picked).length ?? 0,
  );
  return (
    <div className="flex w-full flex-wrap items-center gap-2" data-layouts-footer>
      <span className="text-sm text-muted-foreground">
        {kept === 0
          ? "Keep a layout to continue"
          : `${kept} kept ${kept === 1 ? "layout" : "layouts"}`}
      </span>
      <div className="flex-1" />
      <Button
        variant="outline"
        size="sm"
        disabled={kept === 0}
        title="Image models draw the kept layouts as finished pages first"
        onClick={() => moveTo("mocks")}
      >
        <LayoutTemplate />
        Draw mocks first
      </Button>
      <Button size="sm" disabled={kept === 0} onClick={() => moveTo("screens")}>
        <Frame />
        Design screens
      </Button>
    </div>
  );
}

function ProposeMore() {
  const ask = useCanvas((s) => s.askSketchbookAgent);
  const keeps = useKeepsLook();
  const [count, setCount] = useState(2);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed p-3">
      <span className="text-sm">Propose</span>
      <NativeSelect
        size="sm"
        aria-label="How many"
        value={String(count)}
        onChange={(e) => setCount(Number(e.target.value))}
      >
        {[1, 2, 3].map((n) => (
          <NativeSelectOption key={n} value={String(n)}>
            {n} more
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <Input
        className="h-7 flex-1 min-w-48"
        placeholder={
          keeps
            ? "Anything they should be (optional): denser, plans first, closer to the second one"
            : "Anything they should be (optional): darker, more playful, closer to the second one"
        }
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <Button
        size="sm"
        variant="outline"
        disabled={sending}
        onClick={() => {
          setSending(true);
          void ask(proposeMore(count, note))
            .then(() => setNote(""))
            .catch((err) => toastError(err, "Could not ask the agent"))
            .finally(() => setSending(false));
        }}
      >
        <Sparkles />
        Ask the agent
      </Button>
    </div>
  );
}

/**
 * The directions with their tokens, one card each, kept or dropped; the
 * footer picks the inspiration to draw for the kept ones, or skips on.
 */
export function DirectionsStep() {
  const sketchbook = useCanvas((s) => s.sketchbook?.sketchbook);
  if (!sketchbook) return null;
  const keeps = keepsLook(sketchbook);
  const look = themeLabel(keptLook(sketchbook));
  return (
    <StepFrame
      title={keeps ? "Layouts" : "Directions"}
      ask={
        keeps
          ? `Each direction is another way to lay the page out in “${look}”, sketched with your components beside the page as it is. Keep the ones worth designing.`
          : "Each direction in words and in your components. Keep the ones worth exploring."
      }
      footer={keeps ? <LayoutsFooter /> : <InspirationPicker />}
    >
      {sketchbook.directions.length === 0 ? (
        <EmptyState
          title={keeps ? "Your agent is proposing layouts" : "Your agent is proposing directions"}
          hint={
            keeps
              ? `Different ways to lay the page out, each sketched with your components in “${look}”. They show here as they land.`
              : "Theme looks that differ from each other and from what you have, each with its tokens. They show here as they land."
          }
          media={<SketchbookMark animated className="size-20" />}
        />
      ) : (
        <div className="flex flex-col gap-4">
          {sketchbook.directions.map((d) => (
            <DirectionCard key={d.id} direction={d} />
          ))}
        </div>
      )}
      <ProposeMore />
    </StepFrame>
  );
}
