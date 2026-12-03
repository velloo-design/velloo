import { type RefObject, useEffect, useRef } from "react";
import { fontDraftCss, fontDraftUrl } from "../../font-draft.ts";
import type { IframeChannel } from "../../iframe-channel.ts";
import { useCanvas } from "../../store.ts";
import { typesetDraftCss } from "../../typeset-draft.ts";

interface Options {
  /** The channel to the visible document; it changes with every buffer swap. */
  channelRef: RefObject<IframeChannel | null>;
  screenRev: number;
  /** The visible buffer shows the current src — no reload in flight. */
  frontIsCurrent: boolean;
}

type Override = { tag: "style" | "link"; value: string | null };

const CURSOR = "__velloo-comment-cursor";
const FONT_DRAFT = "__velloo-font-draft";
const THEME_DRAFT = "__velloo-theme-draft";

/**
 * Elements the canvas puts in a frame's `<head>`: parent CSS can't reach a
 * document on another origin, so they go over the channel. The returned
 * `replay` re-sends them on every handshake, since a fresh document — a reload,
 * a swapped buffer — starts without.
 */
export function useIframeOverrides({
  channelRef,
  screenRev,
  frontIsCurrent,
}: Options): (channel: IframeChannel) => void {
  const cursorMode = useCanvas((s) => s.cursorMode);
  const typesetDraft = useCanvas((s) => s.typesetDraft);
  const fontDraft = useCanvas((s) => s.fontDraft);

  // Live theme preview: while a rhythm control is being dragged or a family is
  // highlighted in the font browser, paint the uncommitted values straight into
  // this frame's document as CSS-variable overrides. Both the type ladder
  // and the font roles re-derive from those variables — the board re-rhythms or
  // re-faces continuously with no reload and no render.
  //
  // The override outlives the store draft by one document. A commit clears the
  // draft and bumps `themeVersion` in the same tick, and the reloaded document
  // takes a moment to arrive; dropping the override immediately would snap this
  // frame back to the pre-edit theme for exactly that long. So it is held while
  // a reload is in flight and released once the current document — which the
  // server rendered with the committed values — is the one on screen.
  const heldDraftRef = useRef<{ css: string; fontUrl: string | null } | null>(null);
  if (typesetDraft || fontDraft) {
    const css = [
      typesetDraft ? typesetDraftCss(typesetDraft) : "",
      fontDraft ? fontDraftCss(fontDraft) : "",
    ]
      .filter(Boolean)
      .join("\n");
    heldDraftRef.current = { css, fontUrl: fontDraft ? fontDraftUrl(fontDraft) : null };
  } else if (frontIsCurrent) {
    heldDraftRef.current = null;
  }
  const draft = heldDraftRef.current;

  // Comment and note mode need a pick-target cursor *inside* the frame, matching
  // the parent's so the reticle doesn't change as the pointer crosses into it.
  const cursor = cursorMode === "comment" ? "cell" : cursorMode === "note" ? "crosshair" : null;
  const wanted: Record<string, Override> = {
    [CURSOR]: {
      tag: "style",
      value: cursor ? `*, *::before, *::after { cursor: ${cursor} !important; }` : null,
    },
    // The webfont link goes in first: the override naming the family is inert
    // until the face is actually being fetched.
    [FONT_DRAFT]: { tag: "link", value: draft?.fontUrl ?? null },
    [THEME_DRAFT]: { tag: "style", value: draft?.css || null },
  };
  const wantedRef = useRef(wanted);
  wantedRef.current = wanted;

  const cursorValue = wanted[CURSOR]?.value;
  const fontValue = wanted[FONT_DRAFT]?.value;
  const themeValue = wanted[THEME_DRAFT]?.value;
  // biome-ignore lint/correctness/useExhaustiveDependencies: screenRev re-sends after a reload of the same buffer
  useEffect(() => {
    const channel = channelRef.current;
    if (!channel) return;
    for (const [id, o] of Object.entries(wantedRef.current)) {
      channel.send({ type: "setOverride", id, tag: o.tag, value: o.value });
    }
  }, [channelRef, cursorValue, fontValue, themeValue, screenRev]);

  const replay = useRef((channel: IframeChannel) => {
    for (const [id, o] of Object.entries(wantedRef.current)) {
      if (o.value !== null) channel.send({ type: "setOverride", id, tag: o.tag, value: o.value });
    }
  });
  return replay.current;
}
