import type { Result } from "@velloo/result";
import { tracked } from "../../activity.ts";
import { unlessArchived } from "../archived.ts";
import {
  type AddBoardArgs,
  type AddBoardResult,
  addBoard as addBoardImpl,
  type RemoveBoardArgs,
  type RemoveBoardResult,
  type ReorderBoardsArgs,
  type ReorderBoardsResult,
  removeBoard as removeBoardImpl,
  reorderBoards as reorderBoardsImpl,
  type UpdateBoardArgs,
  type UpdateBoardResult,
  updateBoard as updateBoardImpl,
} from "../boards.ts";
import type { MutationContext } from "../context.ts";
import { withBoardLock } from "../context.ts";
import type { MutationError } from "../errors.ts";

export function addBoard(
  ctx: MutationContext,
  args: AddBoardArgs,
): Promise<Result<AddBoardResult, MutationError>> {
  return tracked(
    ctx,
    "add_board",
    (v) => ({ boardId: v.boardId }),
    () => addBoardImpl(ctx, args),
  );
}
export function updateBoard(
  ctx: MutationContext,
  args: UpdateBoardArgs,
): Promise<Result<UpdateBoardResult, MutationError>> {
  return tracked(ctx, "update_board", { boardId: args.boardId }, () =>
    // Bringing a board back is the one change an archived board takes.
    unlessArchived(ctx, args.patch.archived === false ? {} : { boardIds: [args.boardId] }, () =>
      withBoardLock(ctx.folder, args.boardId, () => updateBoardImpl(ctx, args)),
    ),
  );
}
export function removeBoard(
  ctx: MutationContext,
  args: RemoveBoardArgs,
): Promise<Result<RemoveBoardResult, MutationError>> {
  return tracked(ctx, "remove_board", { boardId: args.boardId }, () =>
    unlessArchived(ctx, { boardIds: [args.boardId] }, () =>
      withBoardLock(ctx.folder, args.boardId, () => removeBoardImpl(ctx, args)),
    ),
  );
}
// Reorder writes folder config (not a single board file), so a per-board
// lock wouldn't serialize it against anything. Mirrors addBoard.
export function reorderBoards(
  ctx: MutationContext,
  args: ReorderBoardsArgs,
): Promise<Result<ReorderBoardsResult, MutationError>> {
  return tracked(ctx, "reorder_boards", {}, () => reorderBoardsImpl(ctx, args));
}

export type {
  AddBoardArgs,
  AddBoardResult,
  RemoveBoardArgs,
  RemoveBoardResult,
  ReorderBoardsArgs,
  ReorderBoardsResult,
  UpdateBoardArgs,
  UpdateBoardResult,
};
