import type { Frame as FrameT, ViewportPreset } from "@velloo/schema";
import { useMemo, useState } from "react";
import { type BoardMeta, mutate } from "../../api.ts";
import { useCanvas } from "../../store.ts";
import { pushToast, toastError } from "../../toast.ts";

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
  const [confirmRemove, setConfirmRemove] = useState(false);
  // Non-null while the "new board" dialog is open; holds the draft name.
  const [newBoardName, setNewBoardName] = useState<string | null>(null);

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

  const doRemove = () => {
    setConfirmRemove(false);
    void mutate
      .removeFrame({ boardId, frameId: frame.id })
      .catch((err) => toastError(err, "Could not remove frame"));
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

  // The frame leaves the board you're looking at, so the toast is the only
  // trace of where it went — and the way back to it.
  const reportMove = (toBoardId: string, boardName: string) => {
    pushToast({
      kind: "info",
      message: `Moved "${frameLabel}" to "${boardName}"`,
      action: {
        label: "Open board",
        onClick: () => void useCanvas.getState().selectBoard(toBoardId),
      },
    });
  };

  const onMoveToBoard = (toBoardId: string) => {
    const name = moveTargets.find((b) => b.id === toBoardId)?.name ?? toBoardId;
    void mutate
      .moveFrame({ boardId, frameId: frame.id, toBoardId })
      .then(() => reportMove(toBoardId, name))
      .catch((err) => toastError(err, "Could not move frame"));
  };

  const submitNewBoard = async () => {
    const name = newBoardName?.trim();
    if (!name) return;
    setNewBoardName(null);
    try {
      const { boardId: toBoardId } = await mutate.addBoard({ name });
      await mutate.moveFrame({ boardId, frameId: frame.id, toBoardId });
      // The new board only reaches the sidebar through the summary.
      await useCanvas.getState().refreshDesignSummary();
      reportMove(toBoardId, name);
    } catch (err) {
      toastError(err, "Could not move frame to a new board");
    }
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
    confirmRemove,
    requestRemove: () => setConfirmRemove(true),
    cancelRemove: () => setConfirmRemove(false),
    doRemove,
    newBoardName,
    setNewBoardName,
    submitNewBoard,
  };
}
