import type { ErrorOf } from "@velloo/protocol";
import { err, type Result } from "@velloo/result";
import { isArchived } from "@velloo/schema";
import { isAgentWrite } from "../activity.ts";
import type { MutationContext } from "./context.ts";
import { boardArchived, type MutationError } from "./errors.ts";

/** What a write touches, for the archived-board check. */
export interface WriteScope {
  /** Boards the write changes directly: its frames, notes, edges or metadata. */
  boardIds?: readonly string[];
  /** A screen whose tree or metadata the write changes. */
  screenId?: string;
}

/**
 * An archived board is the person's filing cabinet: an agent may not change
 * it, nor a screen that only archived boards show, until the person brings
 * the board back. The canvas and the CLI are not held to this — the person
 * archived it, so the person may still edit it.
 */
function archivedRefusal(
  ctx: Pick<MutationContext, "folder">,
  scope: WriteScope,
): ErrorOf<MutationError, "BoardArchived"> | null {
  if (!isAgentWrite()) return null;
  for (const boardId of scope.boardIds ?? []) {
    const board = ctx.folder.boards.get(boardId);
    if (board && isArchived(board)) return boardArchived(board.id, board.name);
  }
  if (scope.screenId !== undefined) {
    const hosts = [...ctx.folder.boards.values()].filter((board) =>
      board.frames.some((frame) => frame.screen === scope.screenId),
    );
    const [first] = hosts;
    if (first && hosts.every(isArchived)) {
      return boardArchived(first.id, first.name, `Screen "${scope.screenId}"`);
    }
  }
  return null;
}

/** Runs `run` unless {@link archivedRefusal} refuses the write. */
export async function unlessArchived<T>(
  ctx: Pick<MutationContext, "folder">,
  scope: WriteScope,
  run: () => Promise<Result<T, MutationError>>,
): Promise<Result<T, MutationError>> {
  const refused = archivedRefusal(ctx, scope);
  return refused ? err(refused) : run();
}
