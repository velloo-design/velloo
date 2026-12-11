import type { ProposalCheck } from "@velloo/protocol";
import type { SketchbookProposal } from "@velloo/schema";
import { CircleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { proposalSpecimenSrc, sketchbook as sketchbookApi } from "../../api/sketchbook.ts";
import { useRenderOrigin } from "../../render-origin.ts";
import { useCanvas } from "../../store.ts";
import { SpecimenFrame } from "../DesignLanguage/SpecimenPreview.tsx";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group.tsx";
import { ContrastSummary } from "./ContrastSummary.tsx";

/**
 * A direction's proposed tokens on the design's own components: the specimen
 * drawn with the proposal over the theme on screen (in memory, nothing
 * written), and its colour pairs scored as `score_theme_contrast` scores a
 * theme, the ones under AA flagged.
 */
export function ProposalPanel({
  sketchbookId,
  direction,
  name,
  proposal,
  version,
}: {
  sketchbookId: string;
  direction: string;
  /** The direction's name, the title of its specimen opened full screen. */
  name: string;
  proposal: SketchbookProposal;
  /** When the sketchbook last changed: a new proposal re-renders and re-scores. */
  version: string;
}) {
  const themeName = useCanvas((s) => s.themeName);
  const themeVersion = useCanvas((s) => s.themeVersion);
  const [scheme, setScheme] = useState<"light" | "dark">("light");
  const [check, setCheck] = useState<ProposalCheck | null>(null);
  const rev = `${version}.${themeVersion}`;

  // `rev` is what changes when the proposal or the theme beneath it does.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-scored on every new version
  useEffect(() => {
    let live = true;
    void sketchbookApi
      .proposal(sketchbookId, direction, themeName)
      .then((c) => live && setCheck(c))
      .catch(
        (err: unknown) =>
          live &&
          setCheck({ contrast: [], problem: err instanceof Error ? err.message : String(err) }),
      );
    return () => {
      live = false;
    };
  }, [sketchbookId, direction, themeName, rev]);

  const faces = proposal.fonts.map((f) => `${f.family} (${f.role})`);

  // Redraw with the real URL once the render origin is known, or moves.
  useRenderOrigin();
  return (
    <div className="flex min-w-0 flex-col gap-3" data-proposal={direction}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium">Specimen with these tokens</span>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          className="ml-auto"
          value={scheme}
          onValueChange={(v) => (v === "light" || v === "dark" ? setScheme(v) : null)}
        >
          <ToggleGroupItem value="light" className="text-xs">
            Light
          </ToggleGroupItem>
          <ToggleGroupItem value="dark" className="text-xs">
            Dark
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      {check?.problem ? (
        <p className="flex items-start gap-1.5 text-xs text-destructive">
          <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
          {check.problem}
        </p>
      ) : (
        <div className="flex h-[460px]">
          <SpecimenFrame
            key={scheme}
            scheme={scheme}
            src={proposalSpecimenSrc(sketchbookId, direction, themeName, scheme, rev)}
            rev={themeVersion}
            expand={`${name} — specimen, ${scheme}`}
          />
        </div>
      )}
      {faces.length > 0 ? (
        <p className="text-xs text-muted-foreground">Type: {faces.join(", ")}</p>
      ) : null}
      {check?.problem ? null : (
        <ContrastSummary pairs={check ? check.contrast : null} scheme={scheme} />
      )}
    </div>
  );
}
