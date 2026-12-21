import { ok, type Result } from "@velloo/result";
import { isComponentNode, isSnippetInstance, isTextNode, type Node, nodeId } from "@velloo/schema";
import type { MutationContext } from "./context.ts";
import type { MutationError } from "./errors.ts";
import { getScreen } from "./lookup.ts";

/**
 * Read-only tree query. Agents repeatedly need "where is the Chart on
 * this screen" / "every Icon whose name is X" before they can call
 * update_props — without this they re-fetch the whole tree and walk it
 * themselves. Filters AND together.
 */
export interface FindNodesArgs {
  /** Absent searches every screen, and each match then names its own. */
  screenId?: string | undefined;
  /** Exact `$ref` (component id) match. */
  ref?: string | undefined;
  /** Exact `$snippet` (snippet instance) match. */
  snippetId?: string | undefined;
  /** Exact `$id` match. */
  id?: string | undefined;
  /** Substring match on `props.className`. */
  classContains?: string | undefined;
  /**
   * Case-insensitive substring of the node's own text: a string `children`,
   * or a snippet instance's string arguments. How an agent finds "the cell
   * that says Cedar & Co" without knowing its path — the text nests under the
   * innermost node, so that is the one returned.
   */
  text?: string | undefined;
  /** Prop key that must be present (e.g. "name"). */
  prop?: string | undefined;
  /** With `prop`: the value must also strictly equal this. */
  propValue?: unknown;
  /** Max matches returned. Default 50. */
  limit?: number | undefined;
}

interface FoundNode {
  /** The screen it is on, when the search covered them all. */
  screenId?: string | undefined;
  path: number[];
  kind: "component" | "snippet" | "param" | "text";
  /** `$ref` for components, `$snippet` for snippet instances. */
  ref?: string | undefined;
  id?: string | undefined;
  className?: string | undefined;
  /** First 80 chars of a string `children` prop, or of a text node's text. */
  textPreview?: string | undefined;
  childCount: number;
}

export interface FindNodesResult {
  matches: FoundNode[];
  /** Total matches before `limit` was applied. */
  total: number;
}

function summarize(node: Node, path: number[]): FoundNode {
  if (isComponentNode(node)) {
    const props = node.props ?? {};
    const children = props.children;
    return {
      path,
      kind: "component",
      ref: node.$ref,
      ...(nodeId(node) ? { id: nodeId(node) } : {}),
      ...(typeof props.className === "string" ? { className: props.className } : {}),
      ...(typeof children === "string" ? { textPreview: children.slice(0, 80) } : {}),
      childCount: node.children?.length ?? 0,
    };
  }
  if (isSnippetInstance(node)) {
    return {
      path,
      kind: "snippet",
      ref: node.$snippet,
      ...(nodeId(node) ? { id: nodeId(node) } : {}),
      childCount: 0,
    };
  }
  if (isTextNode(node)) {
    return { path, kind: "text", textPreview: node.$text.slice(0, 80), childCount: 0 };
  }
  return { path, kind: "param", childCount: 0 };
}

/** The text a node itself carries, lower-cased, for `text` matching. */
function ownText(node: Node): string {
  const values = isComponentNode(node)
    ? [node.props?.children]
    : isSnippetInstance(node)
      ? Object.values(node.args ?? {})
      : isTextNode(node)
        ? [node.$text]
        : [];
  return values
    .filter((value): value is string => typeof value === "string")
    .join(" ")
    .toLowerCase();
}

export async function findNodes(
  ctx: MutationContext,
  args: FindNodesArgs,
): Promise<Result<FindNodesResult, MutationError>> {
  const named = args.screenId === undefined ? undefined : getScreen(ctx, args.screenId);
  if (named && !named.ok) return named;
  const limit = args.limit ?? 50;

  const matches: FoundNode[] = [];
  let total = 0;

  function consider(node: Node, path: number[], screenId: string | undefined): void {
    const props = isComponentNode(node) ? (node.props ?? {}) : {};
    if (args.ref !== undefined && (!isComponentNode(node) || node.$ref !== args.ref)) return;
    if (
      args.snippetId !== undefined &&
      (!isSnippetInstance(node) || node.$snippet !== args.snippetId)
    ) {
      return;
    }
    if (args.id !== undefined && nodeId(node) !== args.id) return;
    if (args.classContains !== undefined) {
      const cls = props.className;
      if (typeof cls !== "string" || !cls.includes(args.classContains)) return;
    }
    if (args.text !== undefined && !ownText(node).includes(args.text.toLowerCase())) return;
    if (args.prop !== undefined) {
      if (!(args.prop in props)) return;
      if (args.propValue !== undefined && props[args.prop] !== args.propValue) return;
    }
    total += 1;
    if (matches.length < limit) {
      matches.push({ ...(screenId !== undefined ? { screenId } : {}), ...summarize(node, path) });
    }
  }

  function walk(node: Node, path: number[], screenId?: string): void {
    consider(node, path, screenId);
    if (isComponentNode(node) && node.children) {
      node.children.forEach((child, i) => {
        walk(child, [...path, i], screenId);
      });
    }
  }

  if (named) walk(named.value.tree, []);
  else for (const screen of ctx.folder.screens.values()) walk(screen.tree, [], screen.id);
  return ok({ matches, total });
}
