import type { FlowEdge } from "@velloo/schema";
import { postMutate } from "./http.ts";

export interface AddedFrame {
  id: string;
  screen: string;
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
  group?: string;
}

export const mutate = {
  addFrame(args: {
    boardId: string;
    screenId: string;
    x?: number;
    y?: number;
    w: number;
    h: number;
    label?: string;
    group?: string;
    id?: string;
  }) {
    return postMutate<{ frame: AddedFrame }>("add_frame", args);
  },
  updateFrame(args: {
    boardId: string;
    frameId: string;
    patch: {
      x?: number;
      y?: number;
      w?: number;
      h?: number;
      label?: string | null;
      group?: string | null;
      scheme?: "light" | "dark" | null;
      /** `"content"`: the height follows the screen. null: it stays where it is. */
      fit?: "content" | null;
    };
  }) {
    const { boardId, frameId, patch } = args;
    return postMutate<{ frames: unknown[] }>("update_frame", {
      boardId,
      patches: [{ frameId, patch }],
    });
  },
  /** The screen's id stays, so every frame and link to it follows the new name. */
  updateScreen(args: { screenId: string; patch: { name?: string } }) {
    return postMutate<{ screen: unknown }>("update_screen", args);
  },
  removeFrame(args: { boardId: string; frameId: string }) {
    return postMutate<{ removedFrameId: string }>("remove_frame", args);
  },
  /** The target board auto-places the frame, and may rename it on a collision. */
  moveFrame(args: { boardId: string; frameId: string; toBoardId: string }) {
    return postMutate<{ frame: AddedFrame; fromBoardId: string; toBoardId: string }>(
      "move_frame",
      args,
    );
  },
  /** Draw, edit (`null` clears a field) or erase the arrows between a board's frames. */
  connectFrames(args: {
    boardId: string;
    edges: Array<{
      from: string;
      to: string;
      label?: string | null;
      state?: string | null;
      labelAt?: number | null;
      remove?: boolean;
    }>;
  }) {
    return postMutate<{
      edges: FlowEdge[];
      readAsTransitions?: Array<{ from: string; to: string; state: string }>;
    }>("connect_frames", args);
  },
  addBoard(args: { name: string; id?: string; group?: string; theme?: string }) {
    return postMutate<{ boardId: string; board: unknown }>("add_board", args);
  },
  updateBoard(args: {
    boardId: string;
    patch: { name?: string; theme?: string | null; archived?: boolean; group?: string | null };
  }) {
    return postMutate<{ board: unknown }>("update_board", args);
  },
  removeBoard(args: { boardId: string }) {
    return postMutate<{
      removedBoardId: string;
      removedScreenIds: string[];
      removedSnippetIds: string[];
    }>("remove_board", args);
  },
  reorderBoards(args: { order: string[] }) {
    return postMutate<{ order: string[] }>("reorder_boards", args);
  },
  addBoardGroup(args: { name: string; color?: string }) {
    return postMutate<{ group: { id: string; name: string; color?: string } }>(
      "add_board_group",
      args,
    );
  },
  updateBoardGroup(args: { groupId: string; patch: { name?: string; color?: string | null } }) {
    return postMutate<{ group: { id: string; name: string; color?: string } }>(
      "update_board_group",
      args,
    );
  },
  removeBoardGroup(args: { groupId: string }) {
    return postMutate<{ removedGroupId: string; ungroupedBoardIds: string[] }>(
      "remove_board_group",
      args,
    );
  },
  reorderBoardGroups(args: { order: string[] }) {
    return postMutate<{ order: string[] }>("reorder_board_groups", args);
  },
  updateProps(args: {
    screenId: string;
    path: number[];
    propPatch: Record<string, unknown>;
    /** See the protocol's `gesture`: one drag, one undo step. */
    gesture?: string | undefined;
  }) {
    const { screenId, path, propPatch, gesture } = args;
    return postMutate<{ paths: number[][] }>("update_props", {
      screenId,
      patches: [{ path, propPatch }],
      ...(gesture ? { gesture } : {}),
    });
  },
  applyClasses(args: {
    screenId: string;
    path: number[];
    classes: string;
    gesture?: string | undefined;
  }) {
    return postMutate<{ path: number[] }>("apply_classes", args);
  },
  setNodeId(args: {
    screenId: string;
    path: number[] | string;
    /** Pass null to clear. */
    id: string | null;
  }) {
    return postMutate<{ path: number[]; id: string | null }>("set_node_id", args);
  },
  /** `removedRef` names what went, for the toast that offers the undo. */
  removeNode(args: { screenId: string; path: number[] }) {
    return postMutate<{ removedRef: string }>("remove_node", args);
  },
  updateSnippetArgs(args: {
    screenId: string;
    path: number[];
    argPatch: Record<string, unknown>;
    gesture?: string | undefined;
  }) {
    return postMutate<{ path: number[] }>("update_snippet_args", args);
  },
};
