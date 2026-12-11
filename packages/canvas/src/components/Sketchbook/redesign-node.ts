import { isRepoNode, type Node, nodeId } from "@velloo/schema";
import { useCanvas } from "../../store.ts";
import type { StartRequest } from "../start-kinds.ts";

/**
 * The sketchbook start for a selected node: the whole screen when it is the
 * root, else that component on its page, named the way a person would look
 * for it in the code — its export, and its id when it has one.
 */
export function nodeStart(selection: { screenId: string; path: string }, node: Node): StartRequest {
  const s = useCanvas.getState();
  const screen = s.design?.screens.find((x) => x.id === selection.screenId);
  const route = s.screens[selection.screenId]?.route;
  const page = {
    label: screen?.name ?? selection.screenId,
    screenId: selection.screenId,
    ...(route ? { route } : {}),
  };
  const board = s.currentBoardId ?? undefined;
  if (selection.path === "") return { kind: "page", page, board };
  const name = isRepoNode(node) ? node.$repo.exportName : "$ref" in node ? String(node.$ref) : "";
  const id = nodeId(node);
  const component = [name, id && id !== name ? `“${id}”` : ""].filter(Boolean).join(" ");
  return { kind: "component", page, component, board };
}
