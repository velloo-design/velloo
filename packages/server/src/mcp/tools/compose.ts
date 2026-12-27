import { resolve } from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import {
  isComponentNode,
  isSnippetInstance,
  type Node,
  ResourceIdSchema,
  type Screen,
} from "@velloo/schema";
import { z } from "zod";
import type { FrameFitter } from "../../frame-fit.ts";
import { qualifyAppComponents } from "../../mutations/component-refs.ts";
import { boardArchived, boardNotFound, invalidPath, nearestRefs } from "../../mutations/errors.ts";
import {
  addBoard,
  addFrame,
  addNode,
  addScreen,
  instantiateSnippet,
  type MutationContext,
  setScreenTree,
} from "../../mutations/index.ts";
import { propWarningsForTree } from "../../mutations/prop-warnings.ts";
import { componentsNeedingProxy, proxyAdvice } from "../../mutations/proxies.ts";
import { resolveLocator } from "../../path.ts";
import type { TailwindJit } from "../../styles/tailwind-jit.ts";
import { diagnosticsForScreen } from "../diagnostics.ts";
import {
  compileRestrictedJsx,
  compileRestrictedJsxRoots,
  hostRootOf,
  type JsxIssue,
  readHostSource,
} from "../restricted-jsx.ts";
import { errorResult, jsonResult, type McpResult, toMcp } from "./result.ts";
import { PathSchema } from "./schemas.ts";
import { defaultViewport } from "./screen-placement.ts";

function sourceError(message: string, issues: JsxIssue[]) {
  return errorResult({ kind: "BadRequest", message, issues });
}

export function registerComposeTool(
  mcp: McpServer,
  ctx: MutationContext,
  jit?: TailwindJit,
  frames: FrameFitter | undefined = ctx.frames,
): void {
  mcp.registerTool(
    "compose",
    {
      description:
        "Write JSX onto a screen: append subtrees (a fragment's roots become siblings), replace the whole tree (framing a new or unframed screen, on `boardId` if given), or replace one node (`path`). Send the JSX you would write for the app, or the `file` that holds it: `const` data, `.map`, `cond && <X />`, `cn(...)`, components defined in the source, a whole page file. It is read as data and written out as elements; nothing executes — handlers are dropped and reported, data imported from the app's files is read from them, anything else (a fetch) is refused by name. Tags resolve across the screen's library, extensions, PascalCase snippet names, the app's own components (list_components' repo catalog, e.g. `Tabs.List`) and lowercase HTML. Use `vellooId` for a stable @id. `get_screen { mode: \"jsx\" }` returns this form to edit and send back. Missing host-app packages never block design.",
      inputSchema: {
        screenId: z.string(),
        mode: z.enum(["append", "replace"]),
        jsx: z.string().min(1).optional(),
        file: z
          .string()
          .min(1)
          .optional()
          .describe("An app file to read the JSX from, relative to the app root"),
        parentPath: PathSchema.optional().describe("append only; default [] (the root node)"),
        index: z.number().int().nonnegative().optional().describe("append only"),
        path: PathSchema.optional().describe(
          'replace only: the node to replace (a path or "@id"); default the whole tree',
        ),
        boardId: z.string().optional(),
      },
    },
    async ({ screenId, mode, jsx: sent, file, parentPath, index, path, boardId }) => {
      if ((sent === undefined) === (file === undefined)) {
        return sourceError("compose takes the JSX itself or a file to read it from", [
          { message: "Pass exactly one of `jsx` and `file`", offset: 0, line: 1, column: 1 },
        ]);
      }
      const read =
        file === undefined ? null : readHostSource(hostRootOf(ctx), resolve(hostRootOf(ctx), file));
      if (file !== undefined && read === null) {
        return sourceError(`compose could not read "${file}"`, [
          {
            message:
              "`file` is a .jsx/.tsx/.js/.ts file inside the app, given relative to the app root",
            offset: 0,
            line: 1,
            column: 1,
          },
        ]);
      }
      const jsx = read?.source ?? sent ?? "";
      const from = read ? { file: read.file } : {};
      const existing = ctx.folder.screens.get(screenId);
      // Replacing the whole tree of a screen that isn't there yet is making
      // the screen: one call puts a page on the canvas, where it used to take
      // add_board, add_screen and add_frame before the first compose.
      const toMake =
        !existing && mode === "replace" && path === undefined ? screenToMake(ctx, screenId) : null;
      if (toMake && "error" in toMake) return toMake.error;
      if (!existing && !toMake) return errorResult({ kind: "ScreenNotFound", screenId });
      // A screen add_screen made has no frame, so nobody sees it: writing its
      // whole tree places it, as writing a new one would.
      const toPlace =
        toMake !== null ||
        (mode === "replace" &&
          path === undefined &&
          ![...ctx.folder.boards.values()].some((board) =>
            board.frames.some((frame) => frame.screen === screenId),
          ));
      const live = boardId === undefined ? undefined : ctx.folder.boards.get(boardId);
      if (toPlace && boardId !== undefined && !live) return errorResult(boardNotFound(boardId));
      if (toPlace && live?.archivedAt) {
        return errorResult(boardArchived(live.id, live.name));
      }
      if (mode === "replace" && (parentPath !== undefined || index !== undefined)) {
        return sourceError("compose replace does not accept parentPath or index", [
          {
            message: "Remove append-only arguments; to replace one node, name it with `path`",
            offset: 0,
            line: 1,
            column: 1,
          },
        ]);
      }
      if (mode === "append" && path !== undefined) {
        return sourceError("compose append takes parentPath, not path", [
          { message: "`path` names the node a replace swaps out", offset: 0, line: 1, column: 1 },
        ]);
      }
      // The JSX compiles against the screen as it will be, before there is
      // one: a compose that is refused leaves no empty screen and frame behind.
      const draft: Screen = existing ?? {
        id: screenId,
        name: toMake?.name ?? screenId,
        tree: { $ref: "Box" },
      };
      const target = path === undefined ? [] : resolveLocator(draft.tree, path);
      if (target === null) {
        return errorResult(
          invalidPath(`No node at ${JSON.stringify(path)} in screen "${screenId}".`),
        );
      }
      const compiled =
        mode === "replace"
          ? await compileRestrictedJsx(ctx, draft, jsx, from).then((r) =>
              r.ok ? { ok: true as const, nodes: [r.node], notes: r.notes } : r,
            )
          : await compileRestrictedJsxRoots(ctx, draft, jsx, from);
      if (!compiled.ok)
        return sourceError("compose could not compile the restricted JSX", compiled.issues);
      const made = toMake ? await makeScreen(ctx, screenId, toMake.name) : null;
      if (made && "error" in made) return made.error;
      const screen = made?.screen ?? draft;
      const placed = toPlace ? await placeScreen(ctx, screenId, boardId) : null;
      if (placed && "error" in placed) return placed.error;

      type Written =
        Awaited<ReturnType<typeof addNode>> | Awaited<ReturnType<typeof instantiateSnippet>>;
      const append = async (node: Node, at: number | undefined): Promise<Written | null> => {
        if (isComponentNode(node)) {
          return addNode(ctx, {
            screenId,
            parentPath: parentPath ?? [],
            componentRef: node.$ref,
            ...(node.$id ? { id: node.$id } : {}),
            ...(node.props ? { props: node.props } : {}),
            ...(node.children ? { children: node.children } : {}),
            ...(node.$repo ? { repo: node.$repo } : {}),
            ...(at !== undefined ? { index: at } : {}),
          });
        }
        if (isSnippetInstance(node)) {
          return instantiateSnippet(ctx, {
            screenId,
            parentPath: parentPath ?? [],
            snippetId: node.$snippet,
            ...(node.$id ? { id: node.$id } : {}),
            ...(node.args ? { args: node.args } : {}),
            ...(node.$extraClassName ? { extraClassName: node.$extraClassName } : {}),
            ...(at !== undefined ? { index: at } : {}),
          });
        }
        return null;
      };

      // A bare name given the app's props, where only one app component of
      // that name takes them: written as that component, and reported below.
      const { value: nodes, qualified } = await qualifyAppComponents(ctx, compiled.nodes, screen);
      const first = nodes[0] as Node;
      let mutationValue: Record<string, unknown>;
      if (mode === "replace") {
        // The node is located again under the screen's lock: a canvas edit
        // made while the JSX compiled is not written over.
        const replaced = await setScreenTree(ctx, {
          screenId,
          tree: first,
          ...(target.length > 0 && path !== undefined ? { at: path } : {}),
        });
        if (!replaced.ok) return toMcp(replaced);
        mutationValue =
          target.length === 0
            ? (replaced.value as unknown as Record<string, unknown>)
            : { screenId, path: target };
      } else {
        // Several roots land as consecutive siblings, in source order.
        const written: Record<string, unknown>[] = [];
        for (const [i, node] of nodes.entries()) {
          const result = await append(node, index === undefined ? undefined : index + i);
          if (result === null) {
            return sourceError("compose root must be a component or snippet", [
              {
                message: "Parameter references are only valid inside snippet definitions",
                offset: 0,
                line: 1,
                column: 1,
              },
            ]);
          }
          if (!result.ok) {
            if (written.length === 0) return toMcp(result);
            return errorResult({
              kind: "BadRequest",
              message: `compose added ${written.length} of ${nodes.length} roots, then failed; the first ${written.length} were kept.`,
              added: written,
              error: result.error,
            });
          }
          written.push(result.value as unknown as Record<string, unknown>);
        }
        mutationValue =
          written.length === 1 ? (written[0] as Record<string, unknown>) : { added: written };
      }
      const resulting = ctx.folder.screens.get(screenId);
      // The frames that follow this screen, sized to what it now renders. A
      // whole tree is worth waiting for; a smaller write is fitted afterwards.
      const refit =
        mode === "replace" && target.length === 0 ? ((await frames?.fit(screenId)) ?? []) : [];
      const [propWarnings, diagnostics] = await Promise.all([
        resulting
          ? Promise.all(
              nodes
                .filter(isComponentNode)
                .map((node) => propWarningsForTree(ctx, resulting, node).catch(() => [])),
            ).then((lists) => lists.flat())
          : [],
        resulting ? diagnosticsForScreen(ctx, jit, resulting).catch(() => []) : [],
      ]);
      const needProxy = resulting ? componentsNeedingProxy(ctx, [resulting.tree]) : [];
      const rootOf = (node: Node) =>
        isComponentNode(node)
          ? { kind: "component", id: node.$ref }
          : isSnippetInstance(node)
            ? { kind: "snippet", id: node.$snippet }
            : { kind: "unknown" };
      // Where an append landed, in the markup's own words: an agent that
      // replaced the tree with its hero reads `into: <div class="hero">` and
      // sees at once that the page's sections went inside it.
      const firstPath = (written: unknown) => {
        const path = (written as { path?: unknown } | undefined)?.path;
        return Array.isArray(path) ? (path as number[]) : undefined;
      };
      const landed =
        mode === "append"
          ? (firstPath(mutationValue) ??
            firstPath((mutationValue as { added?: unknown[] }).added?.[0]))
          : undefined;
      const into = landed && resulting ? describeNodeAt(resulting.tree, landed.slice(0, -1)) : null;
      return jsonResult({
        mode,
        ...mutationValue,
        // A screen this call made only ever held its placeholder root.
        ...(made ? { replacedRootRef: undefined } : {}),
        ...(placed
          ? {
              [made ? "created" : "placed"]: {
                screen: screenId,
                board: placed.board,
                frame: placed.frame,
                note: `"${screenId}" ${made ? "did not exist, so it was created and placed" : "was on no board, so it was placed"} on the board "${placed.board}", in a frame ${placed.w}×${refit[0]?.h ?? placed.h}${refit.length > 0 ? " sized to its content" : ""}.`,
              },
            }
          : refit.length > 0
            ? { framesFitted: refit.map(({ frame, h }) => ({ frame, h })) }
            : {}),
        ...(into ? { into } : {}),
        ...(nodes.length === 1 ? { root: rootOf(first) } : { roots: nodes.map(rootOf) }),
        ...(qualified.length > 0
          ? {
              appComponents: {
                note: "A bare name is Velloo's own component. These passed props only the app's same-named component takes, so they were written as the app's — write the qualified name to say so, or drop those props to keep Velloo's.",
                read: qualified,
              },
            }
          : {}),
        ...(compiled.notes.length > 0 ? { sourceNotes: compiled.notes } : {}),
        ...(needProxy.length > 0 ? { cantRender: proxyAdvice(needProxy) } : {}),
        ...(propWarnings.length > 0 ? { propWarnings } : {}),
        ...(diagnostics.length > 0 ? { diagnostics } : {}),
      });
    },
  );
}

/**
 * Whether a compose that names a screen the folder doesn't have makes it. Only
 * for an id already shaped like one, and not when it is a near miss of a screen
 * that exists — a typo should hear about it rather than quietly start a second
 * screen.
 */
function screenToMake(
  ctx: MutationContext,
  screenId: string,
): { name: string } | { error: McpResult } | null {
  // Any id a screen can have, as `add_screen` takes it: `home_focus` too.
  if (!ResourceIdSchema.safeParse(screenId).success) return null;
  // Ids that differ only in a number are a series (`reviews-v1`, `reviews-v2`),
  // which is how every agent names the variants it makes, not a typo.
  const numberless = (id: string) => id.replace(/\d+/g, "#");
  const near = nearestRefs(screenId, [...ctx.folder.screens.keys()], 1).filter(
    (id) =>
      Math.abs(id.length - screenId.length) <= 2 &&
      sharedPrefix(id, screenId) >= screenId.length - 2 &&
      numberless(id) !== numberless(screenId),
  );
  if (near.length > 0) {
    return {
      error: errorResult({
        kind: "ScreenNotFound",
        screenId,
        suggestions: near,
        hint: `Did you mean "${near[0]}"? A compose in mode "replace" creates a screen that doesn't exist; this id is one edit from an existing one, so nothing was created. Call add_screen to make it on purpose.`,
      }),
    };
  }
  const name = screenId
    .split(/[-_]/)
    .map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`)
    .join(" ");
  return { name };
}

/** Create `screenId`; `placeScreen` gives it its frame. */
async function makeScreen(
  ctx: MutationContext,
  screenId: string,
  name: string,
): Promise<{ screen: Screen } | { error: McpResult }> {
  const added = await addScreen(ctx, { name, id: screenId });
  if (!added.ok) return { error: toMcp(added) };
  return { screen: added.value.screen };
}

/** Give `screenId` a frame that follows its content, on `boardId` or the folder's default board. */
async function placeScreen(
  ctx: MutationContext,
  screenId: string,
  boardId: string | undefined,
): Promise<{ board: string; frame: string; w: number; h: number } | { error: McpResult }> {
  const live = [...ctx.folder.boards.values()].filter((board) => !board.archivedAt);
  let board =
    boardId ?? live.find((b) => b.id === ctx.folder.config.defaultBoard)?.id ?? live[0]?.id;
  if (board === undefined) {
    const made = await addBoard(ctx, { name: "Screens" });
    if (!made.ok) return { error: toMcp(made) };
    board = made.value.boardId;
  }
  const viewport = defaultViewport(ctx.folder);
  const frame = await addFrame(ctx, {
    boardId: board,
    screenId,
    w: viewport.w,
    h: viewport.h,
    fit: "content",
  });
  if (!frame.ok) return { error: toMcp(frame) };
  return { board, frame: frame.value.frame.id, w: viewport.w, h: viewport.h };
}

function sharedPrefix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return i;
}

/** `root` with the node at `path` (not the root itself) swapped for `node`. */
/** `<div class="hero">` for the node at `path` — its element and classes, nothing else. */
function describeNodeAt(root: Node, path: number[]): string | null {
  let node: Node | undefined = root;
  for (const index of path) {
    node = node && isComponentNode(node) ? node.children?.[index] : undefined;
  }
  if (!node) return null;
  if (!isComponentNode(node)) return isSnippetInstance(node) ? `<${node.$snippet}>` : null;
  const props = node.props ?? {};
  const tag = typeof props.as === "string" ? props.as : node.$ref;
  const classes = props.className ?? props.class;
  return typeof classes === "string" && classes.trim() !== ""
    ? `<${tag} class="${classes.trim()}">`
    : `<${tag}>`;
}
