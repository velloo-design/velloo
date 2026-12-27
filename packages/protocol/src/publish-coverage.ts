/**
 * Which of the app's own components a share would draw as a stand-in.
 *
 * A repository component only renders where the app's code runs. A share shows
 * one through a frozen copy of its screen, or through the node's proxy snippet;
 * with neither, the viewer is left with a dashed frame naming a component —
 * a page that shows nobody anything. So a bundle with one is never published:
 * the CLI refuses to upload it and the cloud refuses to store it, by this one
 * rule.
 *
 * Dependency-free on purpose, like `publish-meta.ts`: velloo-cloud's server
 * carries this file into a container with no velloo checkout. That is also why
 * it reads the bundle as `unknown` instead of importing its types.
 */

/** A component a share would stand a frame in for, and the screen it is on. */
export interface UncoveredComponent {
  screenId: string;
  screenName: string;
  component: string;
  /**
   * `not-captured`: the share has no frozen copy of the screen in some theme or
   * scheme it can be shown in. `did-not-render`: it has one, and the component
   * failed to render in it.
   */
  reason: "not-captured" | "did-not-render";
}

/** One theme and scheme a share can show a screen in. */
export interface ShownVariant {
  /** As a board names it; undefined is the design's own theme. */
  themeName: string | undefined;
  /** The theme's own name, which `frozenVariantKey` is made of. */
  theme: string;
  scheme: "light" | "dark";
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const objectOf = (value: unknown): Json => (isObject(value) ? value : {});
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const stringOf = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;
const own = (record: Json, key: string): unknown =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/**
 * Every theme and scheme a share can show a screen in: the design's theme and
 * each theme a board that places it is pinned to, light always, dark where a
 * viewer can get to it. That is the share viewer's own rule — its dark switch
 * is offered only for a theme with a dark palette, and otherwise a screen is
 * dark only in a frame pinned dark.
 */
export function shownVariants(
  screenId: string,
  design: { theme: unknown; themes: unknown; boards: readonly unknown[] },
): ShownVariant[] {
  const themes = new Map<string, { themeName: string | undefined; dark: boolean }>();
  const named = objectOf(design.themes);
  const see = (themeName: string | undefined, pinnedDark: boolean): void => {
    const theme = objectOf((themeName ? own(named, themeName) : undefined) ?? design.theme);
    const name = stringOf(theme.name) ?? "";
    const seen = themes.get(name);
    themes.set(name, {
      themeName: seen ? seen.themeName : themeName,
      dark: Boolean(seen?.dark) || pinnedDark || Boolean(theme.colorsDark),
    });
  };
  see(undefined, false);
  for (const board of design.boards) {
    const { frames, theme } = objectOf(board);
    for (const frame of listOf(frames)) {
      const { screen, scheme } = objectOf(frame);
      if (screen === screenId) see(stringOf(theme), scheme === "dark");
    }
  }
  return [...themes].flatMap(([theme, { themeName, dark }]) =>
    (dark ? (["light", "dark"] as const) : (["light"] as const)).map((scheme) => ({
      themeName,
      theme,
      scheme,
    })),
  );
}

/** A component's key in a kit: `repoKey` from `@velloo/schema`, which this file can't import. */
function componentKey(repo: Json): string {
  const member = stringOf(repo.member);
  return `repo:${encodeURIComponent(stringOf(repo.app) ?? "")}:${stringOf(repo.importPath) ?? ""}#${stringOf(repo.exportName) ?? ""}${member ? `.${member}` : ""}`;
}

/**
 * The stand-ins the renderer would draw for a tree, by the names they show.
 * A snippet is read once however many screens and snippets use it: the bundle
 * comes from outside, and nested snippets multiply.
 */
function standInReader(
  snippets: readonly unknown[],
  drawsLive: (key: string) => boolean,
): (tree: unknown) => ReadonlySet<string> {
  const byId = new Map<string, Json>();
  for (const snippet of snippets) {
    const id = stringOf(objectOf(snippet).id);
    if (id) byId.set(id, objectOf(snippet));
  }
  const read = new Map<string, ReadonlySet<string>>();
  const reading = new Set<string>();

  const readSnippet = (id: string): ReadonlySet<string> => {
    const known = read.get(id);
    if (known) return known;
    const snippet = byId.get(id);
    const found = new Set<string>();
    if (!snippet || reading.has(id)) return found;
    reading.add(id);
    collect(snippet.tree, found);
    // A param's default can be a node.
    collect(snippet.params, found);
    reading.delete(id);
    read.set(id, found);
    return found;
  };

  const collect = (root: unknown, found: Set<string>): void => {
    const pending: unknown[] = [root];
    while (pending.length > 0) {
      const value = pending.pop();
      if (Array.isArray(value)) {
        for (const item of value) pending.push(item);
        continue;
      }
      if (!isObject(value)) continue;
      const snippetId = stringOf(value.$snippet);
      if (snippetId) for (const name of readSnippet(snippetId)) found.add(name);
      const ref = snippetId ? undefined : stringOf(value.$ref);
      if (ref && isObject(value.$repo) && !drawsLive(componentKey(value.$repo))) {
        const proxyId = stringOf(value.$repo.proxy);
        const proxy = proxyId ? byId.get(proxyId) : undefined;
        if (!proxyId || !proxy || reading.has(proxyId)) {
          found.add(ref);
          pending.push(value.children);
          continue;
        }
        for (const name of readSnippet(proxyId)) found.add(name);
        // The proxy draws only what its params name.
        const props = objectOf(value.props);
        for (const param of listOf(proxy.params)) {
          const name = stringOf(objectOf(param).name);
          if (!name) continue;
          if (name === "children") pending.push(value.children);
          pending.push(own(props, name));
        }
        continue;
      }
      for (const [key, item] of Object.entries(value)) {
        // A component passed as a value (`as={Link}`) is not an element.
        if (key !== "$type" && key !== "$repo") pending.push(item);
      }
    }
  };

  return (tree) => {
    const found = new Set<string>();
    collect(tree, found);
    return found;
  };
}

/** The frame both the server render and the canvas mount draw for a component that isn't there. */
const STAND_IN = /<div\b[^<>]*\sdata-velloo-repo="([^"]*)"/g;

/** The components a frozen screen's markup shows only a frame for. */
export function standInsInMarkup(markup: string): string[] {
  return [...new Set([...markup.matchAll(STAND_IN)].map((match) => match[1] ?? ""))];
}

/**
 * The app's components `bundle` (a parsed `design.json`) would show as
 * stand-ins. `readFile` answers with a shipped file's text by its path in the
 * bundle, or undefined when the bundle does not carry it. `drawsLive` answers
 * for the components a cloud design's kit runs in the viewer, by their key.
 */
export function uncoveredComponents(
  bundle: unknown,
  readFile: (path: string) => string | undefined,
  drawsLive: (key: string) => boolean = () => false,
): UncoveredComponent[] {
  const doc = objectOf(bundle);
  const boards = listOf(doc.boards);
  const frozenScreens = objectOf(doc.frozenScreens);
  const standInsOf = standInReader(listOf(doc.snippets), drawsLive);
  const bodies = new Map<string, string[] | undefined>();

  /** What a frozen file stands in for; undefined when the viewer could not show it. */
  const frozenStandIns = (path: string | undefined): string[] | undefined => {
    if (!path) return undefined;
    if (bodies.has(path)) return bodies.get(path);
    let found: string[] | undefined;
    try {
      const { body } = objectOf(JSON.parse(readFile(path) ?? "null"));
      if (typeof body === "string") found = standInsInMarkup(body);
    } catch {
      // Not a page a viewer can be shown, so the tree is what it would draw.
    }
    bodies.set(path, found);
    return found;
  };

  const uncovered: UncoveredComponent[] = [];
  for (const entry of listOf(doc.screens)) {
    const screen = objectOf(entry);
    const id = stringOf(screen.id);
    if (!id) continue;
    const inTree = standInsOf(screen.tree);
    const frozen = objectOf(own(frozenScreens, id));
    const reasons = new Map<string, UncoveredComponent["reason"]>();
    for (const { theme, scheme } of shownVariants(id, {
      theme: doc.theme,
      themes: doc.themes,
      boards,
    })) {
      // Format 2 named one file per variant, format 3 a shell and a body.
      const variant = own(frozen, `${theme}/${scheme}`);
      const rendered = frozenStandIns(stringOf(variant) ?? stringOf(objectOf(variant).body));
      if (rendered) for (const name of rendered) reasons.set(name, "did-not-render");
      else for (const name of inTree) if (!reasons.has(name)) reasons.set(name, "not-captured");
    }
    for (const [component, reason] of reasons) {
      uncovered.push({
        screenId: id,
        screenName: stringOf(screen.name) ?? id,
        component,
        reason,
      });
    }
  }
  return uncovered;
}

const MOST_NAMED = 8;

/** The refusal both ends give: which components, on which screens. The next step is the caller's. */
export function describeUncovered(uncovered: readonly UncoveredComponent[]): string {
  const screensOf = new Map<string, Set<string>>();
  for (const { component, screenName } of uncovered) {
    const on = screensOf.get(component) ?? new Set<string>();
    on.add(screenName);
    screensOf.set(component, on);
  }
  const clip = (names: string[], most: number): string =>
    names.length > most
      ? `${names.slice(0, most).join(", ")} and ${names.length - most} more`
      : names.join(", ");
  const named = [...screensOf].map(
    ([component, on]) =>
      `${component.slice(0, 80)} (on ${clip(
        [...on].map((name) => name.slice(0, 80)),
        3,
      )})`,
  );
  return screensOf.size === 1
    ? `the share would show an empty frame in place of one of the app's components: ${named[0]}`
    : `the share would show empty frames in place of ${screensOf.size} of the app's components: ${clip(named, MOST_NAMED)}`;
}
