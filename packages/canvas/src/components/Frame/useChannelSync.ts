import type { Frame as FrameT } from "@velloo/schema";
import { type RefObject, useEffect } from "react";
import type { IframeChannel } from "../../iframe-channel.ts";
import { useCanvas } from "../../store.ts";

const CHROME_SCALE_SETTLE_MS = 120;

/**
 * Push canvas state into the frame's iframe as it changes: selection and
 * hover highlights, snippet focus, forced pseudo-states, reveal scrolls,
 * agent-activity flashes, and the rect/computed-style requests the parent
 * chrome anchors on. The reload-time replay of the same state lives in the
 * channel's `onReady`.
 */
export function useChannelSync(
  channelRef: RefObject<IframeChannel | null>,
  frame: FrameT,
  anchoredPaths: string[],
  snippetPaths: string[],
): void {
  const selected = useCanvas((s) => frameHighlight(s.selection, s.snippetFocus, frame.screen));
  const snippetFocus = useCanvas((s) => s.snippetFocus);
  // What this frame lights up under the cursor, as one comparable value: a
  // hover anywhere else on the board must not re-render every frame.
  const hover = useCanvas((s) => frameHighlight(s.hover, s.snippetFocus, frame.screen));
  const reveal = useCanvas((s) => s.reveal);
  const nodeState = useCanvas((s) => s.nodeState);
  const screenVersion = useCanvas((s) => s.screenVersion);
  const activityFlash = useCanvas((s) => s.activityFlash[frame.screen]);
  const rectProbe = useCanvas((s) => s.rectProbe);
  const clearNodeRects = useCanvas((s) => s.clearNodeRects);

  useEffect(() => {
    const channel = channelRef.current;
    if (!channel) return;
    if (selected === null) channel.send({ type: "clearHighlight" });
    else if (selected.startsWith(SNIPPET)) {
      // A definition path lights up in every instance at once.
      channel.send({
        type: "applyHighlight",
        path: "",
        snippetPath: selected.slice(SNIPPET.length),
      });
    } else channel.send({ type: "applyHighlight", path: selected.slice(SCREEN.length) });
  }, [channelRef, selected]);

  // Scope the screen to one snippet — everything else dims and clicks inside
  // instances start addressing the definition.
  useEffect(() => {
    channelRef.current?.send({ type: "applySnippetFocus", snippetId: snippetFocus });
  }, [channelRef, snippetFocus]);

  // Search jumps: scroll the revealed node into view inside the iframe (the
  // regular highlight effect above never scrolls — click selection is
  // already visible). Keyed on the reveal nonce so re-jumping to the same
  // node scrolls again after the user wandered off.
  useEffect(() => {
    const channel = channelRef.current;
    if (!channel || !reveal || reveal.screenId !== frame.screen) return;
    channel.send({ type: "applyHighlight", path: reveal.path, scroll: true });
  }, [channelRef, reveal, frame.screen]);

  // Agent-activity node flash: a node an agent just touched pulses in
  // every frame showing that screen — no scroll, and the user's selection
  // highlight is restored (never stolen) when the pulse ends. The nonce
  // coalesces bursts: each bump extends the pulse instead of strobing.
  useEffect(() => {
    const channel = channelRef.current;
    if (!channel || !activityFlash || activityFlash.path === null) return;
    channel.send({ type: "applyHighlight", path: activityFlash.path });
    const timer = setTimeout(() => {
      const sel = useCanvas.getState().selection;
      if (sel?.screenId === frame.screen) {
        channel.send({ type: "applyHighlight", path: sel.path });
      } else {
        channel.send({ type: "clearHighlight" });
      }
    }, 1100);
    return () => clearTimeout(timer);
  }, [channelRef, activityFlash, frame.screen]);

  // One-shot geometry probe for fly-to-node navigation: answer with the
  // probed path's rect (plus the comment paths, since a rects response
  // replaces this frame's whole registry entry).
  useEffect(() => {
    const channel = channelRef.current;
    if (!channel || !rectProbe || rectProbe.frameId !== frame.id) return;
    channel.send({
      type: "requestRects",
      paths: [...new Set([rectProbe.path, ...anchoredPaths])],
      snippetPaths,
      // locateNode dropped its copy of this rect and is waiting on the answer;
      // without this an unchanged layout is answered with silence.
      force: true,
    });
  }, [channelRef, rectProbe, frame.id, anchoredPaths, snippetPaths]);

  useEffect(() => {
    const channel = channelRef.current;
    if (!channel) return;
    if (hover === null) channel.send({ type: "clearHover" });
    else if (hover.startsWith(SNIPPET)) {
      channel.send({ type: "applyHover", path: "", snippetPath: hover.slice(SNIPPET.length) });
    } else channel.send({ type: "applyHover", path: hover.slice(SCREEN.length) });
  }, [channelRef, hover]);

  // Force-state preview: when a node on this screen is selected and the
  // Inspector's State dropdown is off "default", drive the iframe to pin that
  // pseudo-state (the runtime sets [data-velloo-state], styled by the snapshot
  // CSS). Clears when nothing on this screen is selected or state is default.
  useEffect(() => {
    const channel = channelRef.current;
    if (!channel) return;
    const path = selected?.startsWith(SCREEN) ? selected.slice(SCREEN.length) : null;
    channel.send({ type: "applyVelloState", path, state: path ? nodeState : "default" });
  }, [channelRef, nodeState, selected]);

  // Ask the iframe to report rects for every comment path in this
  // screen. The channel buffers until handshake completes; once the
  // iframe re-renders (screenVersion bump), we re-request so the rects
  // stay fresh after edits. AnnotationsLayer reads what comes back and
  // anchors each pin to the actual node geometry.
  useEffect(() => {
    void screenVersion;
    const channel = channelRef.current;
    if (!channel) return;
    if (anchoredPaths.length === 0 && snippetPaths.length === 0) {
      clearNodeRects(frame.id);
      // The runtime has to forget its last report too: it stays quiet about a
      // repeat, so reselecting the same node would never get its box back.
      channel.send({ type: "requestRects", paths: [], snippetPaths: [] });
      return;
    }
    channel.send({ type: "requestRects", paths: anchoredPaths, snippetPaths });
  }, [channelRef, anchoredPaths, snippetPaths, frame.id, screenVersion, clearNodeRects]);

  // The selection ring is drawn in iframe pixels and the iframe is scaled by
  // the board, so without this a 2px ring becomes a 10px slab at 500% and
  // swallows the parent's zoom-constant resize grips. Sent once a zoom gesture
  // settles, through a store subscription rather than a render: a board of
  // hundreds of frames re-rendering and posting to every iframe on each wheel
  // tick is what made zooming stall. The ring is briefly off mid-gesture.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = useCanvas.subscribe((s, prev) => {
      if (s.canvasZoom === prev.canvasZoom) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        channelRef.current?.send({
          type: "setChromeScale",
          scale: useCanvas.getState().canvasZoom,
        });
      }, CHROME_SCALE_SETTLE_MS);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [channelRef]);

  // What the selected node's unset slots actually resolve to. Re-asked on every
  // screen version because an edit is exactly what changes the answer.
  useEffect(() => {
    void screenVersion;
    const channel = channelRef.current;
    if (!channel || !selected?.startsWith(SCREEN)) return;
    channel.send({ type: "requestComputed", path: selected.slice(SCREEN.length) });
  }, [channelRef, selected, screenVersion]);
}

const SCREEN = "screen:";
const SNIPPET = "snippet:";

/**
 * The node a frame showing `screen` should mark for `target` — a path in its
 * screen, or a definition path inside the focused snippet's instances — as a
 * prefixed string, so equal answers compare equal. Null when it marks nothing.
 */
export function frameHighlight(
  target: { screenId: string; path: string } | null,
  snippetFocus: string | null,
  screen: string,
): string | null {
  if (target === null) return null;
  if (target.screenId === screen) return SCREEN + target.path;
  if (snippetFocus !== null && target.screenId === `snippet:${snippetFocus}`) {
    return SNIPPET + target.path;
  }
  return null;
}
