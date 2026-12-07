import { SKETCHBOOK_LIMITS, sketchbookMax } from "@velloo/protocol";
import type { SketchbookBrief } from "@velloo/schema";
import { ImageIcon, Pencil } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toastError } from "../../toast.ts";
import { Button } from "../ui/button.tsx";
import { Textarea } from "../ui/textarea.tsx";

/**
 * The brief as a reader takes it in: the product and the page beside the
 * page's copy, set out the way the agent wrote it. A line that is only a
 * bracketed name ("[HERO]") starts a section; "[Image: …]" is a picture the
 * page shows; any other bracket is a note about the copy, not copy.
 */

type Block =
  | { kind: "section"; text: string }
  | { kind: "image"; text: string }
  | { kind: "note"; text: string }
  | { kind: "line"; text: string }
  | { kind: "gap" };

const SECTION = /^\[([A-Z0-9][A-Z0-9 &/,'’-]*)\]$/;
const PICTURE =
  /^\[(?:image|photo|photograph|illustration|picture|figure|video|logo)\s*:\s*(.+)\]$/i;
const NOTE = /^\[(.+)\]$/;

function blocks(content: string): Block[] {
  const out: Block[] = [];
  for (const raw of content.split("\n")) {
    const line = raw.trim();
    if (!line) {
      if (out.length > 0 && out.at(-1)?.kind !== "gap") out.push({ kind: "gap" });
      continue;
    }
    const section = SECTION.exec(line);
    if (section) {
      out.push({ kind: "section", text: section[1] ?? line });
      continue;
    }
    const picture = PICTURE.exec(line);
    if (picture) {
      out.push({ kind: "image", text: picture[1] ?? line });
      continue;
    }
    const note = NOTE.exec(line);
    out.push(note ? { kind: "note", text: note[1] ?? line } : { kind: "line", text: line });
  }
  return out;
}

/** Brackets inside a line of copy ("Vitrine [existing logo]") read as notes. */
function withNotes(text: string): ReactNode[] {
  return text.split(/(\[[^\]]+\])/).map((part, i) =>
    /^\[[^\]]+\]$/.test(part) ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one line, in a fixed order.
      <span key={i} className="rounded bg-primary/10 px-1 py-px text-[0.9em] text-primary">
        {part.slice(1, -1)}
      </span>
    ) : (
      part
    ),
  );
}

function BlockView({ block }: { block: Block }) {
  switch (block.kind) {
    case "section":
      return (
        <h3 className="mt-5 flex items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-primary first:mt-0">
          {block.text}
          <span aria-hidden className="h-px flex-1 bg-border" />
        </h3>
      );
    case "image":
      return (
        <figure className="my-1 flex items-start gap-2 rounded-md border border-dashed bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          <ImageIcon className="mt-px size-3.5 shrink-0" aria-hidden />
          <figcaption>{block.text}</figcaption>
        </figure>
      );
    case "note":
      return <p className="mt-2 text-xs font-medium text-primary">{block.text}</p>;
    case "line":
      return <p>{withNotes(block.text)}</p>;
    case "gap":
      return <div aria-hidden className="h-2" />;
  }
}

function Copy({ content }: { content: string }) {
  return (
    <div className="flex flex-col gap-1 text-sm leading-relaxed">
      {blocks(content).map((block, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: blocks of one text, in order.
        <BlockView key={i} block={block} />
      ))}
    </div>
  );
}

function Label({ children }: { children: ReactNode }) {
  return (
    <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
      {children}
    </div>
  );
}

/** "1,520 of 1,450" once a field is past what every image model takes whole. */
function Over({ field, value }: { field: keyof typeof SKETCHBOOK_LIMITS; value: string }) {
  const limit = SKETCHBOOK_LIMITS[field];
  if (value.length <= limit) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {value.length.toLocaleString()} of {limit.toLocaleString()} characters: a model that takes
      shorter prompts draws from it with its end cropped.
    </p>
  );
}

type BriefField = "product" | "page" | "content" | "notes";

/** Saves one field of the brief; absent where the brief is only shown. */
type SaveField = (field: BriefField, value: string) => Promise<void>;

/**
 * A field of the brief, edited where it is read: its words become a text box
 * in place, saved or let go, as a direction's are in its editor.
 */
function Editable({
  field,
  label,
  value,
  save,
  rows = 3,
  children,
}: {
  field: BriefField;
  label: string;
  value: string;
  save: SaveField | undefined;
  rows?: number;
  children: ReactNode;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const id = `brief-${field}`;
  if (draft === null) {
    return (
      <div className="group/field flex flex-col gap-1" data-brief-field={field}>
        <div className="flex items-center gap-2">
          <Label>{label}</Label>
          {save ? (
            <Button
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground opacity-60 group-hover/field:opacity-100 focus-visible:opacity-100"
              aria-label={`Edit ${label.toLowerCase()}`}
              onClick={() => setDraft(value)}
            >
              <Pencil />
            </Button>
          ) : null}
        </div>
        {children}
        <Over field={field} value={value} />
      </div>
    );
  }
  const limit = SKETCHBOOK_LIMITS[field];
  const commit = async () => {
    if (!save || draft === value || draft.length > sketchbookMax(field)) return;
    setSaving(true);
    try {
      await save(field, draft);
      setDraft(null);
    } catch (err) {
      toastError(err, "Could not save the brief");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="flex flex-col gap-1.5" data-brief-field={field}>
      <label htmlFor={id}>
        <Label>{label}</Label>
      </label>
      <Textarea
        id={id}
        rows={rows}
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setDraft(null);
          // A one-line field (the page's name) takes no line breaks: Enter saves it.
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey || rows === 1)) {
            e.preventDefault();
            void commit();
          }
        }}
        className="text-sm leading-relaxed"
      />
      <div className="flex items-center gap-2">
        <span
          className={`text-[11px] tabular-nums ${draft.length > limit ? "text-destructive" : "text-muted-foreground"}`}
        >
          {draft.length.toLocaleString()} / {limit.toLocaleString()}
        </span>
        <div className="flex-1" />
        <Button variant="ghost" size="xs" onClick={() => setDraft(null)} disabled={saving}>
          Cancel
        </Button>
        <Button
          size="xs"
          onClick={() => void commit()}
          disabled={saving || draft === value || draft.length > sketchbookMax(field)}
        >
          Save
        </Button>
      </div>
    </div>
  );
}

/** A Look's brief: no page and no copy, only the product and what the person asked for. */
function LookBriefView({ brief, save }: { brief: SketchbookBrief; save: SaveField | undefined }) {
  return (
    <div className="flex max-w-[70ch] flex-col gap-5 [overflow-wrap:anywhere]">
      <Editable field="product" label="The product" value={brief.product} save={save}>
        <p className="text-[15px] leading-relaxed">{brief.product}</p>
      </Editable>
      <Editable field="notes" label="What the look should be" value={brief.notes} save={save}>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {brief.notes.trim() || "Nothing asked for yet: the directions are your agent's."}
        </p>
      </Editable>
    </div>
  );
}

export function BriefView({
  brief,
  look,
  save,
}: {
  brief: SketchbookBrief;
  look?: boolean;
  /** Makes every field editable in place. */
  save?: SaveField | undefined;
}) {
  if (look) return <LookBriefView brief={brief} save={save} />;
  return (
    // Side by side once the step itself is wide enough: beside a wide Agent
    // tab the window is no guide to the room the copy has.
    <div className="@container">
      <div className="grid items-start gap-6 [overflow-wrap:anywhere] @3xl:grid-cols-[minmax(0,300px)_minmax(0,1fr)] @3xl:gap-8">
        <aside className="flex min-w-0 flex-col gap-5 @3xl:sticky @3xl:top-0">
          <Editable field="page" label="The page" value={brief.page} save={save} rows={1}>
            <p className="text-lg font-semibold leading-snug tracking-tight">{brief.page}</p>
          </Editable>
          <Editable field="product" label="The product" value={brief.product} save={save}>
            <p className="text-[15px] leading-relaxed">{brief.product}</p>
          </Editable>
          {brief.notes.trim() || save ? (
            <Editable field="notes" label="Notes" value={brief.notes} save={save}>
              <p className="text-sm leading-relaxed text-muted-foreground">
                {brief.notes.trim() || "Must-keeps and no-gos: none yet."}
              </p>
            </Editable>
          ) : null}
        </aside>
        <article className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-5 shadow-xs">
          <Editable
            field="content"
            label="Its copy, top to bottom"
            value={brief.content}
            save={save}
            rows={16}
          >
            {brief.content.trim() ? (
              <Copy content={brief.content} />
            ) : (
              <p className="text-sm text-muted-foreground">
                No copy yet: the mocks invent their own words until there is.
              </p>
            )}
          </Editable>
        </article>
      </div>
    </div>
  );
}
