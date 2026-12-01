import type { Result } from "@velloo/result";
import { tracked } from "../../activity.ts";
import { type AddFrameArgs, type AddFrameResult, addFrame as addFrameImpl } from "../add-frame.ts";
import { unlessArchived } from "../archived.ts";
import type { MutationContext } from "../context.ts";
import { withBoardLock, withBoardLocks } from "../context.ts";
import type { MutationError } from "../errors.ts";
import {
  type ConnectFramesArgs,
  type ConnectFramesResult,
  connectFrames as connectFramesImpl,
} from "../flow-edges.ts";
import {
  type MoveFrameArgs,
  type MoveFrameResult,
  moveFrame as moveFrameImpl,
} from "../move-frame.ts";
import {
  type RemoveFrameArgs,
  type RemoveFrameResult,
  removeFrame as removeFrameImpl,
} from "../remove-frame.ts";
import {
  type UpdateFramesArgs,
  type UpdateFramesResult,
  updateFrames as updateFramesImpl,
} from "../update-frame.ts";

export function addFrame(
  ctx: MutationContext,
  args: AddFrameArgs,
): Promise<Result<AddFrameResult, MutationError>> {
  return tracked(
    ctx,
    "add_frame",
    (v) => ({ boardId: args.boardId, frameId: v.frame.id, screenId: v.frame.screen }),
    () =>
      unlessArchived(ctx, { boardIds: [args.boardId] }, () =>
        withBoardLock(ctx.folder, args.boardId, () => addFrameImpl(ctx, args)),
      ),
  );
}
export async function updateFrames(
  ctx: MutationContext,
  args: UpdateFramesArgs,
): Promise<Result<UpdateFramesResult, MutationError>> {
  const result = await tracked(ctx, "update_frame", { boardId: args.boardId }, () =>
    unlessArchived(ctx, { boardIds: [args.boardId] }, () =>
      withBoardLock(ctx.folder, args.boardId, () => updateFramesImpl(ctx, args)),
    ),
  );
  if (result.ok) {
    // A frame that follows its screen and was given a new width, or has just
    // started following, has a height nobody has measured yet. (A patch that
    // carries a height is either someone sizing the frame or the fitter itself.)
    for (const { frameId, patch } of args.patches) {
      if (patch.h !== undefined || (patch.w === undefined && patch.fit !== "content")) continue;
      const frame = result.value.frames.find((candidate) => candidate.id === frameId);
      if (frame?.fit === "content") ctx.frames?.later(frame.screen, true);
    }
  }
  return result;
}
export function removeFrame(
  ctx: MutationContext,
  args: RemoveFrameArgs,
): Promise<Result<RemoveFrameResult, MutationError>> {
  return tracked(ctx, "remove_frame", { boardId: args.boardId, frameId: args.frameId }, () =>
    unlessArchived(ctx, { boardIds: [args.boardId] }, () =>
      withBoardLock(ctx.folder, args.boardId, () => removeFrameImpl(ctx, args)),
    ),
  );
}
export function moveFrame(
  ctx: MutationContext,
  args: MoveFrameArgs,
): Promise<Result<MoveFrameResult, MutationError>> {
  // Both boards are written as one act, so both locks are held for the whole
  // move — the target can't be mutated between the add and the removal.
  return tracked(
    ctx,
    "move_frame",
    (v) => ({ boardId: v.toBoardId, frameId: v.frame.id, screenId: v.frame.screen }),
    () =>
      unlessArchived(ctx, { boardIds: [args.boardId, args.toBoardId] }, () =>
        withBoardLocks(ctx.folder, [args.boardId, args.toBoardId], () => moveFrameImpl(ctx, args)),
      ),
  );
}
export function connectFrames(
  ctx: MutationContext,
  args: ConnectFramesArgs,
): Promise<Result<ConnectFramesResult, MutationError>> {
  return tracked(ctx, "connect_frames", { boardId: args.boardId }, () =>
    unlessArchived(ctx, { boardIds: [args.boardId] }, () =>
      withBoardLock(ctx.folder, args.boardId, () => connectFramesImpl(ctx, args)),
    ),
  );
}

export type {
  AddFrameArgs,
  AddFrameResult,
  MoveFrameArgs,
  MoveFrameResult,
  RemoveFrameArgs,
  RemoveFrameResult,
  UpdateFramesArgs,
  UpdateFramesResult,
};
