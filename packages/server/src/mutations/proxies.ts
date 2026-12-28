import { err, ok, type Result } from "@velloo/result";
import { type Node, repoKey, type Screen } from "@velloo/schema";
import {
  broadcastTreeChange,
  type MutationContext,
  withScreenLock,
  withSnippetLock,
} from "./context.ts";
import { badRequest, type MutationError } from "./errors.ts";
import { persistScreen, persistSnippet } from "./persist.ts";
import { appElementsIn, mapProxies } from "./proxy-nodes.ts";

/**
 * Snippets that stand in for the app's own components (`Snippet.proxyFor`).
 * A node names its proxy itself, so a share and the canvas read one tree and
 * nothing else; these keep the nodes in step with what the snippets declare.
 */

/** The key `proxyFor` is stored as, from a component id or an exact `repo:` key. */
export async function proxyTarget(
  ctx: MutationContext,
  component: string,
  tree: Node,
): Promise<Result<string, MutationError>> {
  const catalog = await ctx.repo?.catalog().catch(() => null);
  const entry =
    catalog?.byId.get(component) ??
    catalog?.byKey.get(component) ??
    (await ctx.repo?.resolveName(component).catch(() => null));
  if (!entry) {
    return err(
      badRequest(
        `\`proxyFor\` names one of the app's own components, by its id in list_components' Repo shelves; "${component}" is not one.`,
      ),
    );
  }
  const key = repoKey(entry.identity);
  if (appElementsIn(tree, ctx.folder.snippets).some((element) => element.key === key)) {
    return err(
      badRequest(
        `A proxy for ${component} can't be drawn with ${component}: compose it from the library and plain elements.`,
      ),
    );
  }
  return ok(key);
}

/**
 * Bring the design's elements in step with a snippet's new `proxyFor`: every
 * element of that component draws it, and an element of the one it stood in for
 * before no longer does. Call it once the snippet's own lock is released: it
 * takes each screen's and snippet's in turn.
 */
export async function applyProxy(
  ctx: MutationContext,
  snippetId: string,
  previous: string | undefined,
): Promise<{ screenIds: string[] }> {
  const { folder } = ctx;
  const target = folder.snippets.get(snippetId)?.proxyFor;
  if (target === previous) return { screenIds: [] };
  const proxyOf = (key: string, current: string | undefined) =>
    key === target ? snippetId : key === previous && current === snippetId ? undefined : current;
  for (const id of [...folder.snippets.keys()]) {
    if (id === snippetId) continue;
    await withSnippetLock(folder, id, async () => {
      const snippet = folder.snippets.get(id);
      if (!snippet) return;
      let next = mapProxies(snippet, proxyOf);
      // One proxy per component: the newest declaration is the one that counts.
      if (target && next.proxyFor === target) {
        const { proxyFor: _replaced, ...rest } = next;
        next = rest;
      }
      if (next === snippet) return;
      await persistSnippet(folder, id, next);
      ctx.broadcast({ type: "snippet-changed", snippetId: id });
    });
  }
  const screenIds: string[] = [];
  for (const id of [...folder.screens.keys()]) {
    await withScreenLock(folder, id, async () => {
      const screen = folder.screens.get(id);
      const next = screen && mapProxies(screen, proxyOf);
      if (!next || next === screen) return;
      await persistScreen(folder, id, next);
      broadcastTreeChange(ctx, id);
      screenIds.push(id);
    });
  }
  return { screenIds };
}

/**
 * The app's components under these roots that a mount has found can't render,
 * and that nothing stands in for: a share of them would be refused. Only what
 * has been found out: a component no frame has mounted yet isn't listed.
 */
export function componentsNeedingProxy(ctx: MutationContext, roots: readonly unknown[]): string[] {
  const elements = roots
    .flatMap((root) => appElementsIn(root, ctx.folder.snippets))
    .filter((element) => !element.proxied);
  const broken = new Set(
    (ctx.canvasBundler?.runtimeForComponents(elements.map((element) => element.key)) ?? [])
      .filter((entry) => entry.status === "unavailable")
      .map((entry) => entry.id),
  );
  for (const { key } of elements) if (ctx.cantRender?.has(key)) broken.add(key);
  return [...new Set(elements.filter((e) => broken.has(e.key)).map((e) => e.name))].sort();
}

const checked = new WeakMap<object, number>();

/**
 * What an agent is told when a share of these screens would be refused, or
 * null. A screen holding a component nothing has drawn yet is drawn first: in
 * a fresh session nobody has looked, and silence would read as a yes. With
 * `confirm` so is one holding a known failure, which may have been another
 * screen's props: a verdict that stops a publish has to be about this one.
 */
export async function shareAdvice(
  ctx: MutationContext,
  screens: readonly (Screen | undefined)[],
  { confirm = false }: { confirm?: boolean } = {},
): Promise<{ browserMissing: boolean; message: string } | null> {
  const open = screens.flatMap((screen) => {
    if (!screen) return [];
    const elements = appElementsIn(screen, ctx.folder.snippets).filter((e) => !e.proxied);
    return elements.length > 0 ? [{ screen, elements }] : [];
  });
  if (open.length === 0) return null;
  const { screenCheck, canvasBundler } = ctx;
  if (screenCheck && !(await screenCheck.browserInstalled())) {
    const names = new Set(open.flatMap(({ elements }) => elements.map((e) => e.name)));
    return {
      browserMissing: true,
      message: browserAdvice([...names].sort(), screenCheck.installCommand),
    };
  }
  const failing = await Promise.all(
    open.map(async ({ screen, elements }) => {
      const known = () => componentsNeedingProxy(ctx, [screen]);
      if (!screenCheck || !canvasBundler) return known();
      const seen = canvasBundler.runtimeForComponents(elements.map((e) => e.key)).length;
      const unseen = seen < elements.length && checked.get(screen.tree) !== canvasBundler.version;
      if (!unseen && !(confirm && known().length > 0)) return known();
      checked.set(screen.tree, canvasBundler.version);
      const failed = await screenCheck.run(screen);
      return failed ? elements.filter((e) => failed.includes(e.key)).map((e) => e.name) : known();
    }),
  );
  const names = [...new Set(failing.flat())].sort();
  return names.length > 0 ? { browserMissing: false, message: proxyAdvice(names) } : null;
}

const listed = (names: readonly string[]): string =>
  names.slice(0, 8).join(", ") + (names.length > 8 ? ` and ${names.length - 8} more` : "");

function browserAdvice(names: readonly string[], installCommand: string): string {
  const it = names.length === 1 ? "it" : "them";
  return `Velloo's browser isn't installed, so nothing here has checked that ${listed(names)} can render, and a share showing ${it} is refused even if the user's canvas looks right. Ask the user to run \`${installCommand}\`, or to let you: a one-time download.`;
}

function proxyAdvice(names: readonly string[]): string {
  return `${listed(names)} can't render outside the app here, so a share showing ${names.length === 1 ? "it" : "them"} is refused. component_status says why: fix that (usually the preview entry), or stand in for ${names.length === 1 ? "it" : "each"} with add_snippet { proxyFor: "${names[0]}" }.`;
}
