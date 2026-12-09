import { previewRenderSrc } from "../../frame-render-src.ts";
import { useRenderOrigin } from "../../render-origin.ts";
import { useCanvas } from "../../store.ts";
import { ExpandButton, SpecimenFrame } from "../DesignLanguage/SpecimenPreview.tsx";
import { Spinner } from "../ui/spinner.tsx";

/** Tall enough to show a page's first few sections; the frame scrolls for the rest. */
const SKETCH_HEIGHT = 1600;

/**
 * One screen of the design, scaled into a box, in the Look a sketchbook
 * keeps: a direction's layout sketch, or the page as it is beside it.
 * Re-rendered whenever the screen or the theme changes.
 */
export function ScreenPreview({
  screenId,
  look,
  label,
  name,
}: {
  screenId: string;
  look: string;
  /** What it is, above it ("As it is"). */
  label: string;
  /** What it is called opened full screen ("Split view — This layout"). */
  name: string;
}) {
  useRenderOrigin();
  const designMode = useCanvas((s) => s.designMode);
  const themeVersion = useCanvas((s) => s.themeVersion);
  const screenRevision = useCanvas((s) => s.screenVersions[screenId] ?? 0);
  const src = previewRenderSrc({
    screenId,
    width: 1120,
    height: SKETCH_HEIGHT,
    ...(look === "default" ? {} : { boardTheme: look }),
    canvasDefault: designMode,
    screenRevision,
    themeVersion,
  });
  return (
    <figure className="flex min-w-0 flex-1 flex-col gap-1.5" data-screen-preview={screenId}>
      <figcaption className="text-xs font-medium text-muted-foreground">{label}</figcaption>
      <div className="relative flex h-[420px]">
        <SpecimenFrame scheme={designMode} src={src} rev={screenRevision + themeVersion} />
        <ExpandButton
          onClick={() =>
            useCanvas.getState().setPreviewTarget({
              screenId,
              name,
              ...(look === "default" ? {} : { boardTheme: look }),
              w: 1120,
            })
          }
        />
      </div>
    </figure>
  );
}

/** Where a direction's layout sketch will be, while the agent is still composing it. */
export function SketchPending() {
  return (
    <figure className="flex min-w-0 flex-1 flex-col gap-1.5" data-sketch-pending>
      <figcaption className="text-xs font-medium text-muted-foreground">This layout</figcaption>
      <div className="flex h-[420px] flex-col items-center justify-center gap-2 rounded-md border border-dashed p-6 text-center">
        <Spinner className="text-muted-foreground" />
        <p className="text-sm font-medium">Your agent is sketching this layout</p>
        <p className="max-w-xs text-xs text-muted-foreground">
          The page laid out this way with your own components, in the look you're keeping.
        </p>
      </div>
    </figure>
  );
}
