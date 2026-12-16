import type { Frame as FrameT, ViewportPreset } from "@velloo/schema";
import { useMemo } from "react";
import { type BoardMeta, mutate } from "../../api.ts";
import { useCanvas } from "../../store.ts";
import { toastError } from "../../toast.ts";
import { openFrameDialog, reportFrameMove } from "./FrameDialogs.tsx";

/** Stable empty list so the summary-boards selector doesn't re-render every tick. */
const EMPTY_BOARDS: BoardMeta[] = [];

/** What the frame header's menu and the viewport presets do to a frame. */
export function useFrameActions({
  boardId,
  frame,
  frameLabel,
  boardTheme,
}: {
  boardId: string;
  frame: FrameT;
  frameLabel: string;
  boardTheme: string | undefined;
}) {
  // Move targets come from the summary (every live board), not `boards` — that
  // cache only holds boards the canvas has opened.
  const summaryBoards = useCanvas((s) => s.design?.boards ?? EMPTY_BOARDS);

  const updateFrame = (patch: Parameters<typeof mutate.updateFrame>[0]["patch"], what: string) => {
    void mutate
      .updateFrame({ boardId, frameId: frame.id, patch })
      .catch((err) => toastError(err, what));
  };

  const onPickPreset = (preset: ViewportPreset) => {
    // A frame that follows its screen takes the preset's width and keeps
    // following: the preset's height would be a height someone chose.
    if (frame.fit === "content") {
      if (preset.w === frame.w) return;
      updateFrame({ w: preset.w, fit: "content" }, "Could not resize frame");
      return;
    }
    if (preset.w === frame.w && preset.h === frame.h) return;
    updateFrame({ w: preset.w, h: preset.h }, "Could not resize frame");
  };

  const onResize = (patch: { w?: number; h?: number }) =>
    updateFrame(patch, "Could not resize frame");

  const onSchemeChange = (scheme: "light" | "dark" | null) =>
    updateFrame({ scheme }, "Could not update frame color scheme");

  const onFitChange = (fit: boolean) =>
    updateFrame({ fit: fit ? "content" : null }, "Could not change how the frame is sized");

  // A frame whose screen file is gone shows the screen's id; renaming the
  // screen would fail, so that frame gets a label of its own instead.
  const screenKnown = useCanvas(
    (s) =>
      frame.screen in s.screens || (s.design?.screens.some((m) => m.id === frame.screen) ?? false),
  );

  // The header shows the frame's own label when it has one, else its screen's
  // name, so Rename changes whichever of the two is on show. Resolves false
  // when the rename didn't happen, so the header can drop the name it showed.
  const onRename = async (name: string): Promise<boolean> => {
    const next = name.trim();
    if (!next || next === frameLabel) return false;
    try {
      if (frame.label !== undefined || !screenKnown) {
        await mutate.updateFrame({ boardId, frameId: frame.id, patch: { label: next } });
        return true;
      }
      await mutate.updateScreen({ screenId: frame.screen, patch: { name: next } });
      // The summary's screen list (search, Add a screen) carries the name too.
      await useCanvas.getState().refreshDesignSummary();
      return true;
    } catch (err) {
      toastError(
        err,
        frame.label !== undefined || !screenKnown
          ? "Could not rename frame"
          : "Could not rename screen",
      );
      return false;
    }
  };

  const onExport = () => {
    useCanvas.getState().setExportTarget({ kind: "frame", id: frame.id, name: frameLabel });
  };

  const onPreview = () => {
    useCanvas.getState().setPreviewTarget({
      screenId: frame.screen,
      name: frameLabel,
      ...(boardTheme ? { boardTheme } : {}),
      ...(frame.scheme ? { scheme: frame.scheme } : {}),
      w: frame.w,
    });
  };

  // Sibling frame of the same screen at a chosen size — auto-positioned by
  // the server (right of the rightmost frame). Multiple frames of one screen
  // edit-sync by design, so this is the "desktop/tablet/mobile side by side"
  // affordance.
  const onAddSibling = (size: { w: number; h: number }) => {
    void mutate
      .addFrame({ boardId, screenId: frame.screen, w: size.w, h: size.h })
      .catch((err) => toastError(err, "Could not add frame"));
  };

  const moveTargets = useMemo(
    () => summaryBoards.filter((b) => b.id !== boardId).map((b) => ({ id: b.id, name: b.name })),
    [summaryBoards, boardId],
  );

  const onMoveToBoard = (toBoardId: string) => {
    const name = moveTargets.find((b) => b.id === toBoardId)?.name ?? toBoardId;
    void mutate
      .moveFrame({ boardId, frameId: frame.id, toBoardId })
      .then(() => reportFrameMove(frameLabel, toBoardId, name))
      .catch((err) => toastError(err, "Could not move frame"));
  };

  return {
    onPickPreset,
    onResize,
    onSchemeChange,
    onFitChange,
    onRename,
    onExport,
    onPreview,
    onAddSibling,
    moveTargets,
    onMoveToBoard,
    requestRemove: () =>
      openFrameDialog({ kind: "remove", boardId, frameId: frame.id, label: frameLabel }),
    requestMoveToNewBoard: () =>
      openFrameDialog({
        kind: "move-to-new-board",
        boardId,
        frameId: frame.id,
        label: frameLabel,
      }),
  };
}
