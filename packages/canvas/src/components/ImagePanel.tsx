import { assetPathFromSrc } from "@velloo/schema";
import { PencilLine, RotateCcw, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  deleteAsset,
  fetchIntents,
  type GeneratedAsset,
  type GenerateRequest,
  generateAsset,
  type IntentPrice,
  mutate,
} from "../api.ts";
import { submitOnModEnter } from "../keys.ts";
import { pathFromString } from "../path.ts";
import { useCanvas } from "../store.ts";
import { pushToast, toastError } from "../toast.ts";
import { Credits } from "./Credits.tsx";
import { ImageReferences, takesAsReference } from "./ImageReferences.tsx";
import { Button } from "./ui/button.tsx";
import { Field, FieldLabel } from "./ui/field.tsx";
import { Label } from "./ui/label.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select.tsx";
import { Textarea } from "./ui/textarea.tsx";

/**
 * The image panel: what a generated image knows about itself, and how to
 * re-roll it without leaving the canvas.
 *
 * A generated image is the only asset whose *source* is invisible once it's on
 * the board — the prompt that made it lived in an agent transcript. Selecting
 * one here shows that prompt, lets it be rewritten, and regenerates in place.
 * An image velloo didn't generate gets the same panel with an empty prompt, so
 * "replace this placeholder with real art" is one action rather than a trip
 * through the agent.
 *
 * Regenerating writes a NEW asset and repoints the node's `src` through the
 * normal prop mutation. Overwriting the file in place would be undoable only
 * outside velloo's history and would leave every other node using that asset
 * silently changed; this way a re-roll is one undo away and touches one node.
 *
 * The same holds for working FROM the image on the node: editing it with an
 * instruction, or the one-click intents that need a source (cut out, upscale).
 * Each sends this image as the run's `reference` and lands as a new version,
 * so the original is one restore away in the history below.
 */

/**
 * Shapes to match an existing image against when seeding the picker. Which
 * shapes an intent actually takes is the cloud's (`aspects` in its intent list).
 */
const ASPECTS = ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"] as const;

/**
 * The intent the cloud lists for an instruction-driven change to a source
 * image. The other intents that require a reference take nothing but the
 * image, so they're one click each.
 */
const EDIT_INTENT = "edit";

/** "cutout" → "Cutout", for a cloud from before the intent list carried labels. */
const labelOf = (p: IntentPrice | undefined, id: string): string =>
  p?.label ?? id.charAt(0).toUpperCase() + id.slice(1);

/** Aspect whose shape best matches a generated raster's real dimensions. */
function aspectForSize(width?: number, height?: number): string | undefined {
  if (!width || !height) return undefined;
  const ratio = width / height;
  let best: string | undefined;
  let bestDelta = Number.POSITIVE_INFINITY;
  for (const a of ASPECTS) {
    const [w, h] = a.split(":").map(Number) as [number, number];
    const delta = Math.abs(ratio - w / h);
    if (delta < bestDelta) {
      bestDelta = delta;
      best = a;
    }
  }
  return best;
}

/**
 * `<Image aspect>` accepts a narrower set than the generator does. An aspect
 * outside this map (21/9, or a generation-only 3:2) has no counterpart, and
 * the two directions are used to keep the panel's aspect and the node's layout
 * aspect in agreement — see `nodeAspect` on the props.
 */
const IMAGE_ASPECT_PROP: Record<string, string> = {
  "1:1": "1/1",
  "4:3": "4/3",
  "3:4": "3/4",
  "16:9": "16/9",
};
const ASPECT_FROM_PROP: Record<string, string> = Object.fromEntries(
  Object.entries(IMAGE_ASPECT_PROP).map(([a, p]) => [p, a]),
);

/**
 * The aspect the control should show: what actually generated the image, else
 * the shape the node lays out at, else the pixels, else square.
 */
function seedAspect(
  rec: { aspect?: string; width?: number; height?: number } | undefined,
  nodeAspect: string | undefined,
): string {
  return (
    rec?.aspect ??
    ASPECT_FROM_PROP[nodeAspect ?? ""] ??
    aspectForSize(rec?.width, rec?.height) ??
    "1:1"
  );
}

/**
 * Every other version of this image, newest first.
 *
 * Provenance links each generation to the one it replaced, so the versions of
 * an image form a chain — but restoring an older one and re-rolling from there
 * branches it. Walking the `replaces` edges as an UNDIRECTED graph keeps the
 * whole family reachable from whichever member is currently on the node;
 * following the chain backwards only would make everything newer than the
 * current pick vanish the moment you restored an older one.
 *
 * The far end of the chain is usually an asset with no record of its own — the
 * uploaded image the first generation replaced. It belongs in the list: going
 * back to the original is the most likely reason to open this at all.
 */
function lineageOf(records: Record<string, GeneratedAsset>, current: string): string[] {
  const edges = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (!edges.has(a)) edges.set(a, new Set());
    if (!edges.has(b)) edges.set(b, new Set());
    edges.get(a)?.add(b);
    edges.get(b)?.add(a);
  };
  for (const [path, rec] of Object.entries(records)) if (rec.replaces) link(path, rec.replaces);

  const seen = new Set([current]);
  const queue = [current];
  while (queue.length > 0) {
    const next = queue.shift() as string;
    for (const neighbour of edges.get(next) ?? []) {
      if (!seen.has(neighbour)) {
        seen.add(neighbour);
        queue.push(neighbour);
      }
    }
  }
  seen.delete(current);
  return [...seen].sort((a, b) =>
    (records[b]?.generatedAt ?? "").localeCompare(records[a]?.generatedAt ?? ""),
  );
}

function relativeAge(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const mins = Math.round(ms / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

interface Props {
  screenId: string;
  path: string;
  /** The node's current `src` prop. */
  src: string;
  /**
   * The node's `aspect` prop, if any. It seeds the aspect control so the shape
   * we generate matches the shape the node lays out at: otherwise a user who
   * picks 16:9 on a node styled `1/1` gets a wide image silently cropped
   * square, with nothing on screen explaining why.
   */
  nodeAspect?: string | undefined;
}

export function ImagePanel({ screenId, path, src, nodeAspect }: Props) {
  const generatedAssets = useCanvas((s) => s.generatedAssets);
  const loadGeneratedAssets = useCanvas((s) => s.loadGeneratedAssets);

  const assetPath = assetPathFromSrc(src);
  const record = assetPath ? generatedAssets[assetPath] : undefined;

  const [prompt, setPrompt] = useState(record?.prompt ?? "");
  const [intent, setIntent] = useState<string>(record?.intent ?? "illustration");
  const [aspect, setAspect] = useState<string>(() => seedAspect(record, nodeAspect));
  const [busy, setBusy] = useState(false);
  // Priced live from the cloud on every mount, so a repricing on the server
  // reaches the picker on the next image you select rather than the next
  // velloo release. An empty list simply means no prices to show.
  const [prices, setPrices] = useState<IntentPrice[]>([]);
  // A non-generated image starts collapsed: most selections are just "what is
  // this node", and an unbidden prompt box would imply the image is editable
  // when it isn't yet.
  const [composing, setComposing] = useState(false);
  // What a regenerate sends as `reference`: what made this image, as its
  // provenance recorded it, plus whatever the person adds.
  const [references, setReferences] = useState<string[]>(record?.reference ?? []);
  // Editing the image on the node with an instruction: its own draft and its
  // own extra references, so opening it doesn't disturb the prompt above.
  const [editing, setEditing] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [editRefs, setEditRefs] = useState<string[]>([]);
  /** Which intent is running, so only its button says so. */
  const [running, setRunning] = useState<string | null>(null);

  /**
   * Which asset the draft above belongs to. Generating repoints `src`, and the
   * new asset's provenance and the node's new src arrive from two independent
   * sources (the assets fetch and the screen's WS refresh) — so a plain
   * "re-seed whenever the record changes" effect would briefly see a new src
   * with no record yet and collapse the panel back to "not generated", right
   * after the user watched it generate.
   */
  const seededFrom = useRef<string | null>(assetPath);

  useEffect(() => {
    const key = assetPath ?? "";
    const rec = key ? generatedAssets[key] : undefined;
    if (seededFrom.current !== key) {
      // The selection moved to a different image — adopt its prompt.
      seededFrom.current = key;
      setPrompt(rec?.prompt ?? "");
      setIntent(rec?.intent ?? "illustration");
      setAspect(seedAspect(rec, nodeAspect));
      setReferences(rec?.reference ?? []);
      setComposing(false);
      setEditing(false);
      setInstruction("");
      setEditRefs([]);
    } else if (rec && prompt === "") {
      // Provenance is fetched async, so it can land after the panel mounts.
      // Fill an untouched prompt rather than leaving a generated image
      // presenting itself as an uploaded one.
      setPrompt(rec.prompt);
      setIntent(rec.intent);
      setAspect(seedAspect(rec, nodeAspect));
      // Unless the person has already added some of their own.
      setReferences((r) => (r.length > 0 ? r : (rec.reference ?? [])));
    }
  }, [assetPath, generatedAssets, prompt, nodeAspect]);

  useEffect(() => {
    let live = true;
    fetchIntents()
      .then((list) => live && setPrices(list))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  // The intents, their labels, shapes, limits and prices are the cloud's, so a
  // new or withdrawn intent reaches this pane without a velloo release. Those
  // that need a source image are actions on the image below rather than picks
  // here — except the one that made this image, so a re-roll can say what it is.
  const offered = prices.filter((p) => p.reference !== "required" || p.intent === record?.intent);
  const fromImage = prices.filter((p) => p.reference === "required");
  const editIntent = fromImage.find((p) => p.intent === EDIT_INTENT);
  const oneClick = fromImage.filter((p) => p.intent !== EDIT_INTENT);
  const current = prices.find((p) => p.intent === intent);
  const takesReferences = current?.reference !== "forbidden";
  // Re-rolling a cut-out with its source removed would only be refused by the cloud.
  const needsSource = current?.reference === "required" && references.length === 0;
  const intentLabel = labelOf(current, intent);
  const aspects = current?.aspects.length ? current.aspects : ASPECTS;

  const svgIntent = current ? current.output === "svg" : intent === "vector" || intent === "mark";

  /**
   * Run one generation and put its result on the node. `req.prompt` and
   * `req.reference` become the new version's provenance, so the pane adopts
   * them as the draft for the image it now shows.
   */
  const generateOnto = async (req: GenerateRequest, after?: () => void) => {
    if (busy) return;
    setBusy(true);
    setRunning(req.intent);
    try {
      const result = await generateAsset({
        ...req,
        ...(assetPath ? { replaces: assetPath } : {}),
      });
      const runSvg = prices.find((p) => p.intent === req.intent)?.output === "svg";
      const propPatch: Record<string, unknown> = { src: result.url };
      // Point the node at the new file AND size it: `<Image>` fills its parent,
      // so a src swap alone can leave the image laying out at zero height.
      // The control was seeded from the node's own aspect, so writing it back
      // is a no-op unless the user deliberately changed the shape — except
      // when the node carries an aspect we can't represent (21/9), where the
      // author's layout choice stands.
      const nodeAspectIsOurs = !nodeAspect || nodeAspect in ASPECT_FROM_PROP;
      const imageAspect =
        IMAGE_ASPECT_PROP[aspectForSize(result.width, result.height) ?? ""] ??
        (runSvg || !req.aspect ? undefined : IMAGE_ASPECT_PROP[req.aspect]);
      if (nodeAspectIsOurs && imageAspect) propPatch.aspect = imageAspect;
      // Claim the new asset before its src or provenance can reach the store,
      // so the re-seed effect treats this draft as already belonging to it.
      seededFrom.current = result.assetPath;
      setPrompt(req.prompt);
      setIntent(req.intent);
      setReferences(req.reference ?? []);
      after?.();
      await mutate.updateProps({ screenId, path: pathFromString(path), propPatch });
      await loadGeneratedAssets();
      pushToast({ kind: "success", title: "Image generated", message: result.cost });
    } catch (err) {
      toastError(err, "Could not generate the image");
    } finally {
      setBusy(false);
      setRunning(null);
    }
  };

  const run = () => {
    const trimmed = prompt.trim();
    if (!trimmed || needsSource) return;
    const refs = takesReferences ? references.slice(0, current?.maxReferences) : [];
    return generateOnto({
      prompt: trimmed,
      intent,
      // SVG intents render at their own viewBox; sending an aspect would be
      // a knob the catalogue ignores for `mark` anyway.
      ...(svgIntent ? {} : { aspect }),
      ...(refs.length > 0 ? { reference: refs } : {}),
    });
  };

  /** The image on the node is always the first reference of anything run from it. */
  const fromThis = (p: IntentPrice, extra: string[] = []): string[] => {
    if (!assetPath) return [];
    const others = extra.filter((r) => r !== assetPath);
    return [assetPath, ...others].slice(0, p.maxReferences ?? 1 + others.length);
  };

  const runEdit = () => {
    const trimmed = instruction.trim();
    if (!trimmed || !editIntent) return;
    return generateOnto(
      { prompt: trimmed, intent: editIntent.intent, reference: fromThis(editIntent, editRefs) },
      () => {
        setEditing(false);
        setInstruction("");
        setEditRefs([]);
      },
    );
  };

  /**
   * The cloud takes these on the image alone, but every run carries a prompt:
   * the image's own, when velloo made it, keeps the new version's provenance
   * saying what it shows; else the intent's own summary of what it does.
   */
  const runOneClick = (p: IntentPrice) =>
    generateOnto({
      prompt: (record?.prompt || p.summary || labelOf(p, p.intent)).slice(0, p.maxPromptChars),
      intent: p.intent,
      reference: fromThis(p),
    });

  /** Point the node back at an earlier version. Undoable like any prop edit. */
  const restore = async (version: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const rec = generatedAssets[version];
      const propPatch: Record<string, unknown> = { src: `/${version}` };
      const restoredAspect = IMAGE_ASPECT_PROP[aspectForSize(rec?.width, rec?.height) ?? ""];
      // Sizing follows the image being restored — an older version at a
      // different shape would otherwise be cropped to the current one's.
      if (restoredAspect && (!nodeAspect || nodeAspect in ASPECT_FROM_PROP)) {
        propPatch.aspect = restoredAspect;
      }
      // Claim it before the src reaches the store, exactly as generating does,
      // so the re-seed effect adopts this draft rather than resetting it.
      seededFrom.current = version;
      setPrompt(rec?.prompt ?? "");
      setIntent(rec?.intent ?? "illustration");
      setComposing(false);
      await mutate.updateProps({ screenId, path: pathFromString(path), propPatch });
    } catch (err) {
      toastError(err, "Could not restore that version");
    } finally {
      setBusy(false);
    }
  };

  /** Delete a version for good. The server refuses while anything still uses it. */
  const forget = async (version: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await deleteAsset(version);
      await loadGeneratedAssets();
      pushToast({ kind: "success", message: `Deleted ${version.replace("assets/", "")}.` });
    } catch (err) {
      toastError(err, "Could not delete that image");
    } finally {
      setBusy(false);
    }
  };

  // An image pointing outside assets/ (a remote URL, a host-app path) can't be
  // regenerated in place — say so rather than offering a button that would
  // silently repoint it.
  if (!assetPath) {
    return (
      <section className="flex flex-col gap-1.5">
        <div className="text-xs uppercase tracking-wider text-muted-foreground">Image</div>
        <p className="text-xs text-muted-foreground">
          This image isn't in the folder's <code>assets/</code> store, so it has no velloo
          provenance. Point <code>src</code> at an asset to generate a replacement.
        </p>
      </section>
    );
  }

  const collapsed = !record && !composing;
  // The daemon sends a reference only as a raster it can read from the folder.
  const canWorkFrom = fromImage.length > 0 && takesAsReference(assetPath);
  const versions = lineageOf(generatedAssets, assetPath);

  return (
    <section className="flex flex-col gap-2" data-testid="image-panel">
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs uppercase tracking-wider text-muted-foreground">Image</div>
        {record ? (
          <span
            className="text-[10px] uppercase tracking-wider text-muted-foreground"
            data-testid="image-panel-badge"
          >
            generated by velloo
          </span>
        ) : (
          <span
            className="text-[10px] uppercase tracking-wider text-muted-foreground"
            data-testid="image-panel-badge"
          >
            not generated
          </span>
        )}
      </div>

      {collapsed ? (
        <>
          <p className="text-xs text-muted-foreground">
            velloo didn't generate this image, so there's no prompt to show.
          </p>
          <Button
            variant="outline"
            size="sm"
            className="text-xs"
            data-testid="image-panel-compose"
            onClick={() => setComposing(true)}
          >
            Replace with a generated image
          </Button>
        </>
      ) : (
        <>
          <Label htmlFor="image-prompt" className="text-xs font-medium text-muted-foreground">
            prompt
          </Label>
          <Textarea
            id="image-prompt"
            data-testid="image-panel-prompt"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={4}
            maxLength={current?.maxPromptChars}
            placeholder="Describe subject, style, lighting and mood — these models reward detail."
            className="min-h-0 text-xs"
            onKeyDown={submitOnModEnter(() => void run())}
          />

          <div className="flex gap-2">
            <div className="flex-1 flex flex-col gap-1.5">
              <Label htmlFor="image-intent" className="text-xs font-medium text-muted-foreground">
                intent
              </Label>
              <Select value={intent} onValueChange={setIntent}>
                <SelectTrigger id="image-intent" size="sm" className="text-xs">
                  {/* Children override the selected item's text: the price
                      belongs in the list, where you're comparing options, not
                      in the trigger, where it's just noise on every render. */}
                  <SelectValue>{intentLabel}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {offered.map((i) => {
                    return (
                      // Radix wraps an item's children in an ItemText span,
                      // which is a shrink-to-fit flex item — so `w-full`
                      // inside it measures the text, not the row. Letting
                      // that span grow is what puts the prices in a column
                      // down the right edge instead of trailing each label.
                      <SelectItem
                        key={i.intent}
                        value={i.intent}
                        disabled={i.locked}
                        className="[&>span:last-child]:flex-1"
                      >
                        <span className="flex flex-1 items-center justify-between gap-4">
                          <span>{labelOf(i, i.intent)}</span>
                          {/* Locked is said rather than hidden: a first
                              purchase is the way in, and the reason to. */}
                          <span className="text-muted-foreground tabular-nums">
                            {i.locked ? "Pro: add credits" : <Credits micros={i.priceMicros} />}
                          </span>
                        </span>
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>
            {svgIntent ? null : (
              <div className="w-24 flex flex-col gap-1.5">
                <Label htmlFor="image-aspect" className="text-xs font-medium text-muted-foreground">
                  aspect
                </Label>
                <Select value={aspect} onValueChange={setAspect}>
                  <SelectTrigger id="image-aspect" size="sm" className="text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {aspects.map((a) => (
                      <SelectItem key={a} value={a}>
                        {a}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>

          {takesReferences ? (
            <ImageReferences
              id="image-panel"
              value={references}
              onChange={setReferences}
              max={current?.maxReferences}
              disabled={busy}
            />
          ) : null}

          <Button
            size="sm"
            className="text-xs"
            data-testid="image-panel-generate"
            disabled={busy || prompt.trim().length === 0 || needsSource}
            onClick={() => void run()}
          >
            {running === intent ? "Generating…" : record ? "Regenerate" : "Generate"}
          </Button>

          <p className="text-[10px] text-muted-foreground leading-relaxed">
            {record ? (
              <>
                {/* The intent, never the model: which checkpoint serves an
                    intent is the cloud's to change, and naming it here would
                    invite depending on it. */}
                {record.intent}
                {` · ${relativeAge(record.generatedAt)}`}
                {record.width && record.height ? ` · ${record.width}×${record.height}` : null}
                <br />
              </>
            ) : null}
            Charged against your velloo-cloud credits. Each run makes a new asset and repoints this
            node.
          </p>
        </>
      )}

      {canWorkFrom ? (
        <div className="flex flex-col gap-1.5 pt-1" data-testid="image-panel-from-image">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
            From this image
          </div>
          <div className="flex flex-wrap gap-1.5">
            {editIntent ? (
              <ActionButton
                intent={editIntent}
                running={running}
                disabled={busy || editIntent.locked === true}
                pressed={editing}
                onClick={() => setEditing((e) => !e)}
                icon={<PencilLine className="size-3" />}
              />
            ) : null}
            {oneClick.map((p) => (
              <ActionButton
                key={p.intent}
                intent={p}
                running={running}
                disabled={busy || p.locked === true}
                onClick={() => void runOneClick(p)}
              />
            ))}
          </div>

          {editing && editIntent ? (
            <div className="flex flex-col gap-1.5" data-testid="image-panel-edit">
              <Field className="gap-1.5">
                <FieldLabel
                  htmlFor="image-instruction"
                  className="text-xs font-medium text-muted-foreground"
                >
                  instruction
                </FieldLabel>
                <Textarea
                  id="image-instruction"
                  data-testid="image-panel-instruction"
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  rows={3}
                  maxLength={editIntent.maxPromptChars}
                  placeholder="Say what to change and what to keep: “make the sky dusk, keep the person as they are”."
                  className="min-h-0 text-xs"
                  onKeyDown={submitOnModEnter(() => void runEdit())}
                />
              </Field>
              {/* The image itself is the first of the edit's references, so
                  the extras get one fewer than the intent takes. */}
              {editIntent.maxReferences === undefined || editIntent.maxReferences > 1 ? (
                <ImageReferences
                  id="image-panel-edit"
                  value={editRefs}
                  onChange={setEditRefs}
                  max={
                    editIntent.maxReferences === undefined
                      ? undefined
                      : editIntent.maxReferences - 1
                  }
                  exclude={[assetPath]}
                  disabled={busy}
                />
              ) : null}
              <Button
                size="sm"
                className="text-xs"
                data-testid="image-panel-edit-run"
                disabled={busy || instruction.trim().length === 0}
                onClick={() => void runEdit()}
              >
                {running === editIntent.intent ? "Editing…" : "Edit this image"}
                <Credits micros={editIntent.priceMicros} className="opacity-80" />
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {versions.length > 0 ? (
        <div className="flex flex-col gap-1.5 pt-1" data-testid="image-panel-history">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
            Previous versions
          </div>
          {versions.map((version) => {
            const rec = generatedAssets[version];
            return (
              <div
                key={version}
                className="flex items-center gap-2"
                data-testid="image-panel-version"
                data-version={version}
              >
                <img
                  src={`/${version}`}
                  alt=""
                  width={32}
                  height={32}
                  className="size-8 shrink-0 rounded border object-cover"
                />
                <span className="min-w-0 flex-1 truncate text-[10px] text-muted-foreground">
                  {rec ? `${rec.intent} · ${relativeAge(rec.generatedAt)}` : "original"}
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6"
                  title="Put this version back on the node"
                  data-testid="image-panel-restore"
                  disabled={busy}
                  onClick={() => void restore(version)}
                >
                  <RotateCcw className="size-3" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 text-muted-foreground hover:text-destructive"
                  title="Delete this version for good"
                  data-testid="image-panel-delete"
                  disabled={busy}
                  onClick={() => void forget(version)}
                >
                  <Trash2 className="size-3" />
                </Button>
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

/**
 * One action on the image, under the cloud's label and price. A locked pro
 * intent says how it unlocks, as the intent picker does.
 */
function ActionButton({
  intent,
  running,
  disabled,
  pressed,
  onClick,
  icon,
}: {
  intent: IntentPrice;
  running: string | null;
  disabled: boolean;
  pressed?: boolean;
  onClick: () => void;
  icon?: ReactNode;
}) {
  return (
    <Button
      variant={pressed ? "secondary" : "outline"}
      size="sm"
      className="h-7 gap-1.5 text-xs"
      data-testid="image-panel-action"
      data-intent={intent.intent}
      title={intent.summary || undefined}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    >
      {icon}
      {running === intent.intent ? "Working…" : labelOf(intent, intent.intent)}
      <span className="text-muted-foreground">
        {intent.locked ? "Pro: add credits" : <Credits micros={intent.priceMicros} />}
      </span>
    </Button>
  );
}
