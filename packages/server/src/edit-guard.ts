/**
 * The edit guard for a design held as versions (Velloo cloud).
 *
 * An edit is made against the version its author last read (`base`) and lands
 * on the newest one (`head`). It goes through unless something it changes was
 * also changed by someone else in between — the same rule the daemon applies
 * to an agent's stale write (`screen-reads.ts`), but checked between versions
 * rather than against a snapshot in memory, so it holds for people and agents
 * alike and across processes.
 *
 * Screens and snippets compare node by node: an edit to one card is not
 * refused because someone renamed another. Every other file — a board, a
 * theme, notes — compares whole.
 */

type Json = unknown;

/** Where a node sits in its tree, as child indices from the root. */
type NodePath = number[];

interface NodeChange {
  path: NodePath;
  /** Its own content changed, or its children were added, removed or reordered. */
  kind: "content" | "children";
}

export interface EditConflict {
  /** Design-folder path of the file. */
  path: string;
  /** The nodes involved, as `[0, 2]`-style paths; absent for a whole-file conflict. */
  nodes?: string[];
}

const isNode = (value: Json): value is Record<string, Json> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const childrenOf = (node: Record<string, Json>): Json[] =>
  Array.isArray(node.children) ? (node.children as Json[]) : [];

/** A node without its children, for comparing what is its own. */
function ownContent(node: Record<string, Json>): string {
  const { children: _children, ...rest } = node;
  return JSON.stringify(rest);
}

/** Every node that differs between two versions of a tree. */
function changedNodes(a: Json, b: Json, path: NodePath = [], out: NodeChange[] = []): NodeChange[] {
  if (!isNode(a) || !isNode(b)) {
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ path, kind: "content" });
    return out;
  }
  if (ownContent(a) !== ownContent(b)) out.push({ path, kind: "content" });
  const ac = childrenOf(a);
  const bc = childrenOf(b);
  if (ac.length !== bc.length) {
    // Children came or went: below here, paths no longer line up.
    out.push({ path, kind: "children" });
    return out;
  }
  for (let i = 0; i < ac.length; i++) changedNodes(ac[i], bc[i], [...path, i], out);
  return out;
}

const isPrefix = (p: NodePath, q: NodePath) =>
  p.length <= q.length && p.every((v, i) => v === q[i]);

/** Whether two changes, one each side, touch the same thing. */
function collides(theirs: NodeChange, mine: NodeChange): boolean {
  if (theirs.path.length === mine.path.length && isPrefix(theirs.path, mine.path)) return true;
  // They restructured a subtree I edited inside: my paths were read before it moved.
  if (theirs.kind === "children" && isPrefix(theirs.path, mine.path)) return true;
  // I restructured a subtree they edited inside.
  if (mine.kind === "children" && isPrefix(mine.path, theirs.path)) return true;
  return false;
}

const isTreeFile = (path: string) =>
  /^(screens|snippets)\/[^/]+\.json$/.test(path) && !path.endsWith(".annotations.json");

const treeOf = (text: string | null | undefined): Json => {
  if (text === null || text === undefined) return undefined;
  try {
    return (JSON.parse(text) as { tree?: Json }).tree;
  } catch {
    return undefined;
  }
};

/**
 * The conflicts an edit would cause. `changes` is the edit as a changeset
 * (path → new text, or null for a removal) made against `head`; `base` is the
 * version its author last read. Empty means it goes through.
 */
export function editConflicts(input: {
  base: ReadonlyMap<string, string>;
  head: ReadonlyMap<string, string>;
  changes: ReadonlyMap<string, string | null>;
}): EditConflict[] {
  const conflicts: EditConflict[] = [];
  for (const [path, next] of input.changes) {
    const before = input.base.get(path);
    const now = input.head.get(path);
    if (before === now) continue;
    if (!isTreeFile(path) || before === undefined || now === undefined || next === null) {
      conflicts.push({ path });
      continue;
    }
    const baseTree = treeOf(before);
    const headTree = treeOf(now);
    const theirs = changedNodes(baseTree, headTree);
    const mine = changedNodes(headTree, treeOf(next));
    // Fields beside the tree (a screen's name, a snippet's params) compare whole.
    const strip = (text: string) => {
      const { tree: _tree, ...rest } = JSON.parse(text) as Record<string, Json>;
      return JSON.stringify(rest);
    };
    const fieldsTheirs = strip(before) !== strip(now);
    const fieldsMine = strip(now) !== strip(next);
    const hits = new Set<string>();
    for (const t of theirs) {
      for (const m of mine) if (collides(t, m)) hits.add(JSON.stringify(m.path));
    }
    if (hits.size > 0 || (fieldsTheirs && fieldsMine)) {
      conflicts.push({ path, ...(hits.size > 0 ? { nodes: [...hits] } : {}) });
    }
  }
  return conflicts;
}
