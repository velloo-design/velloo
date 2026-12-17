import { MAX_BOARD_NAME_LENGTH } from "@velloo/schema";
import { useEffect } from "react";
import { create } from "zustand";
import { mutate } from "../../api.ts";
import { useCanvas } from "../../store.ts";
import { pushToast, toastError } from "../../toast.ts";
import { ConfirmDialog } from "../ConfirmDialog.tsx";
import { NameDialog } from "../NameDialog.tsx";

/** The frame a dialog is about, as its menu asked. */
export interface FrameDialogRequest {
  kind: "remove" | "move-to-new-board";
  boardId: string;
  frameId: string;
  label: string;
}

const useFrameDialog = create<{
  /** The last request, kept after closing so the dialog keeps its text while it animates out. */
  current: FrameDialogRequest | null;
  open: boolean;
  /** The new board's name while the move dialog is open. */
  name: string;
}>(() => ({ current: null, open: false, name: "" }));

/**
 * Ask the board's one frame dialog to open. A board of hundreds of frames
 * used to mount two closed dialogs in every one of them.
 */
export function openFrameDialog(next: FrameDialogRequest): void {
  useFrameDialog.setState({ current: next, open: true, name: next.label });
}

/**
 * The frame leaves the board you're looking at, so the toast is the only trace
 * of where it went — and the way back to it.
 */
export function reportFrameMove(frameLabel: string, toBoardId: string, boardName: string): void {
  pushToast({
    kind: "info",
    message: `Moved "${frameLabel}" to "${boardName}"`,
    action: {
      label: "Open board",
      onClick: () => void useCanvas.getState().selectBoard(toBoardId),
    },
  });
}

/** The remove and move-to-a-new-board dialogs, once per board. */
export function FrameDialogs() {
  const current = useFrameDialog((s) => s.current);
  const open = useFrameDialog((s) => s.open);
  const name = useFrameDialog((s) => s.name);
  const setName = (next: string) => useFrameDialog.setState({ name: next });
  const close = () => useFrameDialog.setState({ open: false });

  // A request left open when the board goes away is about a frame no longer shown.
  useEffect(() => () => useFrameDialog.setState({ current: null, open: false }), []);

  const remove = () => {
    if (!open || current?.kind !== "remove") return;
    const { boardId, frameId } = current;
    close();
    void mutate
      .removeFrame({ boardId, frameId })
      .catch((err) => toastError(err, "Could not remove frame"));
  };

  const moveToNewBoard = async () => {
    const next = name.trim();
    if (!open || current?.kind !== "move-to-new-board" || !next) return;
    const { boardId, frameId, label } = current;
    close();
    try {
      const { boardId: toBoardId } = await mutate.addBoard({ name: next });
      await mutate.moveFrame({ boardId, frameId, toBoardId });
      // The new board only reaches the sidebar through the summary.
      await useCanvas.getState().refreshDesignSummary();
      reportFrameMove(label, toBoardId, next);
    } catch (err) {
      toastError(err, "Could not move frame to a new board");
    }
  };

  return (
    <>
      <ConfirmDialog
        open={open && current?.kind === "remove"}
        title="Remove frame"
        description={`Remove this placement of "${current?.label ?? ""}" from the board? The underlying screen stays — only this frame is removed. You can put it back with ⌘Z.`}
        confirmLabel="Remove"
        onConfirm={remove}
        onCancel={close}
      />
      <NameDialog
        open={open && current?.kind === "move-to-new-board"}
        title="Move to a new board"
        placeholder="Board name"
        submitLabel="Create and move"
        maxLength={MAX_BOARD_NAME_LENGTH}
        value={name}
        onValueChange={setName}
        onSubmit={() => void moveToNewBoard()}
        onCancel={close}
      />
    </>
  );
}
