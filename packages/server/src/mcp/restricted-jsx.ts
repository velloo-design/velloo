import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { ELEMENT_TAG } from "@velloo/helpers";
import { type ComponentProvider, type FrameworkAdapter, styleChannelOf } from "@velloo/provider";
import type {
  ComponentNode,
  ComponentType,
  Node,
  RepoComponentRef,
  Screen,
  Snippet,
  SnippetInstance,
} from "@velloo/schema";
import { parseRepoKey, pascalizeIconName, repoKey, styleObjectFromCss } from "@velloo/schema";
import { resolveInHost } from "../host-resolve.ts";
import { hostAppRootFrom } from "../live/bundle-core.ts";
import type { MutationContext } from "../mutations/context.ts";
import { nearestRefs } from "../mutations/errors.ts";
import { providerForScreen, registryForScreen } from "../mutations/lookup.ts";
import { isExecutableReactAttribute } from "../mutations/snippet-params.ts";
import { iconSources, type RepoCatalog } from "../repo/catalog.ts";
import { packageOf } from "../repo/discover.ts";
import {
  ElementValue,
  type ModuleLoader,
  readJsxSource,
  type SourceAttribute,
  type SourceElement,
  SourceFailure,
  type SourceText,
  TypeValue,
} from "./jsx-source.ts";

export interface JsxIssue {
  message: string;
  offset: number;
  line: number;
  column: number;
}

export type CompileJsxResult =
  | { ok: true; node: Node; notes: string[] }
  | { ok: false; issues: JsxIssue[] };

type Attribute = SourceAttribute;
type Element = SourceElement;
type TextNode = SourceText;

function issueAt(source: string, offset: number, message: string): JsxIssue {
  const before = source.slice(0, offset);
  const lines = before.split("\n");
  return {
    message,
    offset,
    line: lines.length,
    column: (lines.at(-1)?.length ?? 0) + 1,
  };
}

/**
 * A JSX text child as React receives it (Babel's `cleanJSXElementLiteralChild`):
 * lines are trimmed where they meet a line break, blank lines vanish, and the
 * rest join with one space. Whitespace on a single line is content.
 */
function jsxText(node: TextNode): string {
  if (node.literal) return node.text;
  const lines = node.text.split(/\r\n|\n|\r/);
  let lastNonEmpty = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/[^ \t]/.test(lines[i] ?? "")) lastNonEmpty = i;
  }
  let out = "";
  for (let i = 0; i < lines.length; i++) {
    let line = (lines[i] ?? "").replace(/\t/g, " ");
    if (i !== 0) line = line.replace(/^ +/, "");
    if (i !== lines.length - 1) line = line.replace(/ +$/, "");
    if (!line) continue;
    out += i === lastNonEmpty ? line : `${line} `;
  }
  return out;
}

/** Elements whose own box is inline: whitespace between two of them is a word space. */
const INLINE_TAG =
  /^(?:a|abbr|b|bdi|bdo|cite|code|data|dfn|em|i|kbd|label|mark|q|s|samp|small|span|strong|sub|sup|time|u|var)$/;

/**
 * What an element holds, as the design tree stores it: text alone (which
 * becomes `props.children`), or its children in order — elements, and the text
 * runs between them, each of which becomes a text node.
 *
 * `<Button><Icon />Rewards</Button>` and `<li>Remote <a>Apply</a></li>` are how
 * every React codebase writes text beside an element. A text run is kept as
 * text rather than wrapped in a `<span>` of Velloo's making, so the design's
 * DOM is the app's and no selector in its stylesheet (`.jobs li span`) can
 * tell them apart.
 *
 * JSX's own rule decides which whitespace is formatting (see `jsxText`). What
 * it keeps between two elements on one line is kept here only where it can be
 * a word space — the author spelled it (`{" "}`), the parent has text of its
 * own, or a neighbour is an inline element. Between two blocks or components
 * it is how the line was typed, and a tree addressed by child index is better
 * off without a node nobody can see.
 */
function contentOf(children: Array<Element | TextNode>): {
  text?: string;
  elements: Element[];
  mixed: Array<Element | string>;
} {
  const elements = children.filter((child): child is Element => "tag" in child);
  if (elements.length === 0) {
    const text = children.map((child) => jsxText(child as TextNode)).join("");
    return { ...(text ? { text } : {}), elements, mixed: [] };
  }
  // By now `<span>` is the element component with `as="span"`.
  const inline = (child: Element | TextNode | undefined): boolean => {
    if (child === undefined || !("tag" in child)) return false;
    const as = child.attributes.find((attr) => attr.name === "as")?.value;
    const tag = typeof as === "string" ? as : child.tag;
    return tag !== null && INLINE_TAG.test(tag);
  };
  const hasWords = children.some((child) => !("tag" in child) && jsxText(child).trim() !== "");
  const mixed: Array<Element | string> = [];
  children.forEach((child, at) => {
    if ("tag" in child) {
      mixed.push(child);
      return;
    }
    const text = jsxText(child);
    if (text === "") return;
    const wordSpace =
      text.trim() !== "" ||
      child.literal === true ||
      (at > 0 &&
        at < children.length - 1 &&
        (hasWords || inline(children[at - 1]) || inline(children[at + 1])));
    if (!wordSpace) return;
    const last = mixed.at(-1);
    // `Book{" "}now` is three pieces of one run.
    if (typeof last === "string") mixed[mixed.length - 1] = last + text;
    else mixed.push(text);
  });
  return { elements, mixed: mixed.some((item) => typeof item === "string") ? mixed : [] };
}

export function snippetJsxTags(snippet: Snippet): string[] {
  const pascal = (value: string): string =>
    value
      .split(/[^A-Za-z0-9]+/)
      .filter(Boolean)
      .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`)
      .join("");
  return [...new Set([snippet.id, snippet.name].map(pascal).filter(Boolean))];
}

interface CompileContext {
  source: string;
  components: Set<string>;
  catalog: Set<string>;
  snippets: Map<string, Snippet[]>;
  /** Repository components by catalog id — the app's own and its packages'. */
  repo: Map<string, RepoTag>;
  /** The same components by what the app imports them as (`repoKey`). */
  repoByImport: Map<string, RepoTag>;
  /**
   * Velloo `<Icon name>` names the app's own icon pack also exports, as that
   * pack's icon: the app's import emits, and the canvas draws its glyph.
   */
  icons: Map<string, RepoTag>;
  /** The screen styles with Tailwind classes, so a string `style` is a class list. */
  tailwind: boolean;
  /** What a lowercase HTML tag compiles to (the adapter's `elementComponent`). */
  element: string;
}

type RepoTag = { name: string; identity: RepoComponentRef; styleProps?: string[] };

type CompiledNode = { ok: true; node: Node } | { ok: false; issues: JsxIssue[] };

/**
 * The app's component a tag was imported as, when the source says where it
 * came from. A page read from the app imports `Stack` from "@mantine/core";
 * by name alone that is Velloo's `Stack`, and seven of them cost a port of
 * Mantine's sample page three points of fidelity.
 */
function importedRepoTag(element: Element, ctx: CompileContext): RepoTag | undefined {
  if (element.from === undefined || element.tag === null) return undefined;
  return ctx.repoByImport.get(importKey(element.tag, element.from));
}

/**
 * The app's own icon for a Velloo `<Icon name="Star">`, when its icon pack
 * exports one by that name. Agents writing JSX by hand reach for Velloo's
 * `Icon` where a page read from the app keeps `<Star />` from lucide-react, and
 * the emitted code then imports Velloo's icon instead of the app's.
 */
function appIcon(
  element: Element,
  attrs: Map<string, { value: unknown }>,
  ctx: CompileContext,
): RepoTag | undefined {
  if (element.tag !== "Icon" || element.from !== undefined) return undefined;
  const name = attrs.get("name")?.value;
  return typeof name === "string" ? ctx.icons.get(pascalizeIconName(name)) : undefined;
}

/** The literal names every `<Icon name="…">` in a tree asks for, PascalCased. */
function iconNamesIn(root: Element): Set<string> {
  const names = new Set<string>();
  const visit = (element: Element): void => {
    if (element.tag === "Icon" && element.from === undefined) {
      const name = element.attributes.find((attr) => attr.name === "name")?.value;
      if (typeof name === "string") names.add(pascalizeIconName(name));
    }
    for (const attr of element.attributes) {
      if (attr.value instanceof ElementValue) visit(attr.value.element);
    }
    for (const child of element.children) if ("attributes" in child) visit(child);
  };
  visit(root);
  return names;
}

/** What an imported name is keyed by in `repoByImport`: the module, the export and any member path. */
function importKey(name: string, from: { module: string; exportName: string }): string {
  const [, ...member] = name.split(".");
  return repoKey({
    importPath: from.module,
    exportName: from.exportName,
    ...(member.length > 0 ? { member: member.join(".") } : {}),
  });
}

/**
 * A component type a prop names (`component={ScrollArea}`), resolved the way a
 * tag of that name is: what the source imports it from first, then the
 * screen's own components, then the app's. A proxy is a stand-in for an
 * element, so a type carries none.
 */
function componentType(type: TypeValue, ctx: CompileContext): ComponentType | null {
  const repoEntry =
    (type.from ? ctx.repoByImport.get(importKey(type.name, type.from)) : undefined) ??
    (ctx.components.has(type.name) ? undefined : ctx.repo.get(type.name));
  if (repoEntry) {
    const { proxy: _proxy, ...identity } = repoEntry.identity;
    return { $type: { $ref: repoEntry.name, $repo: identity } };
  }
  return ctx.components.has(type.name) ? { $type: { $ref: type.name } } : null;
}

/** Every {@link TypeValue} in a prop's value compiled to a `$type`, or why one can't be. */
function compileTypes(
  value: unknown,
  prop: string,
  ctx: CompileContext,
): { value: unknown } | string {
  if (value instanceof TypeValue) {
    const type = componentType(value, ctx);
    if (type) return { value: type };
    const suggestions = nearestRefs(value.name, [...ctx.components, ...ctx.repo.keys()]);
    const named = value.from
      ? `${value.name} from "${value.from.module}", which`
      : `"${value.name}", which`;
    return `\`${prop}={${value.name}}\` names ${named} neither this screen's library nor the app's components have${suggestions.length ? `; did you mean ${suggestions.join(", ")}?` : "."} To pass an element rather than a component type, write \`${prop}={<${suggestions[0] ?? value.name} />}\`.`;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      const compiled = compileTypes(item, prop, ctx);
      if (typeof compiled === "string") return compiled;
      out.push(compiled.value);
    }
    return { value: out };
  }
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) {
    return { value };
  }
  const out: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    const compiled = compileTypes(nested, prop, ctx);
    if (typeof compiled === "string") return compiled;
    out[key] = compiled.value;
  }
  return { value: out };
}

function compileElement(element: Element, ctx: CompileContext): CompiledNode {
  if (element.tag === null) {
    const meaningful = element.children.filter(
      (child) => "tag" in child || child.text.trim().length > 0,
    );
    if (meaningful.length !== 1 || !("tag" in (meaningful[0] ?? {}))) {
      const roots = meaningful.filter((child) => "tag" in child).length;
      return {
        ok: false,
        issues: [
          issueAt(
            ctx.source,
            element.offset,
            roots > 1
              ? `A fragment must contain exactly one root element; this one has ${roots}. Wrap them in a single parent (<Box>…</Box>), or send one call per root.`
              : "A fragment must contain exactly one root element. Wrap the content in a single element (<Box>…</Box>) — bare text is not a root.",
          ),
        ],
      };
    }
    return compileElement(meaningful[0] as Element, ctx);
  }

  const attrs = new Map<string, Attribute>();
  for (const attr of element.attributes) {
    if (attrs.has(attr.name)) {
      return {
        ok: false,
        issues: [issueAt(ctx.source, attr.offset, `Duplicate attribute "${attr.name}"`)],
      };
    }
    if (isExecutableReactAttribute(attr.name)) {
      return {
        ok: false,
        issues: [
          issueAt(
            ctx.source,
            attr.offset,
            `Executable React attribute "${attr.name}" is not allowed in static design JSX`,
          ),
        ],
      };
    }
    attrs.set(attr.name, attr);
  }
  const stableId = attrs.get("vellooId")?.value;
  if (stableId !== undefined && typeof stableId !== "string") {
    return {
      ok: false,
      issues: [
        issueAt(
          ctx.source,
          attrs.get("vellooId")?.offset ?? element.offset,
          "vellooId must be a string",
        ),
      ],
    };
  }
  attrs.delete("vellooId");

  const named = ctx.snippets.get(element.tag) ?? [];
  const icon = appIcon(element, attrs, ctx);
  if (icon) {
    attrs.delete("name");
    // Velloo's Icon is 16px unless sized; lucide's own default is 24.
    if (!attrs.has("size")) attrs.set("size", { name: "size", value: 16, offset: element.offset });
  }
  const repoEntry =
    importedRepoTag(element, ctx) ??
    icon ??
    (ctx.components.has(element.tag) ? undefined : ctx.repo.get(element.tag));
  const isComponent = ctx.components.has(element.tag) || repoEntry !== undefined;
  // A snippet answers to its id's tag, which list_components and get_screen
  // name it by, and to its name's as well. The name's never takes a tag a
  // component has: a snippet named "Select trigger" must not hide SelectTrigger.
  // Between snippets the id's tag wins too, so what get_screen prints composes back.
  const byId = named.filter((snippet) => snippetJsxTags(snippet)[0] === element.tag);
  const snippetMatches = isComponent || byId.length > 0 ? byId : named;
  // A tag that reaches this snippet and nothing else, to suggest in its place.
  const ownTag = (snippet: Snippet): string | undefined =>
    snippetJsxTags(snippet).find(
      (tag) =>
        tag !== element.tag &&
        !ctx.components.has(tag) &&
        !ctx.repo.has(tag) &&
        !ctx.snippets.get(tag)?.some((o) => o !== snippet),
    );
  if (isComponent && snippetMatches.length > 0) {
    const snippet = snippetMatches[0] as Snippet;
    const other = ownTag(snippet);
    return {
      ok: false,
      issues: [
        issueAt(
          ctx.source,
          element.offset,
          `<${element.tag}> is ambiguous: it is both ${repoEntry ? "the app's component" : "a component of this screen's library"} and the snippet "${snippet.name}" (id "${snippet.id}"). ${other ? `Write the snippet as <${other}>; ` : ""}the component can't be written as JSX while the snippet's id is "${snippet.id}": build it with Box and Text, or give the snippet another id.`,
        ),
      ],
    };
  }
  if (snippetMatches.length > 1) {
    const list = snippetMatches.map((s) => `"${s.name}" (id "${s.id}")`).join(", ");
    const tags = snippetMatches.map(ownTag).filter((tag): tag is string => Boolean(tag));
    return {
      ok: false,
      issues: [
        issueAt(
          ctx.source,
          element.offset,
          `<${element.tag}> is ambiguous: snippets ${list} all answer to it.${tags.length > 0 ? ` Write one by its own tag: ${tags.map((t) => `<${t}>`).join(", ")}.` : ""}`,
        ),
      ],
    };
  }

  const { text, elements, mixed } = contentOf(element.children);

  // A slot prop's element compiles like a child: a component, snippet or text.
  // A node written as a JSON literal instead is held to the same namespace, so
  // an unresolvable one fails here rather than taking the screen's render down.
  for (const attr of attrs.values()) {
    const typed = compileTypes(attr.value, attr.name, ctx);
    if (typeof typed === "string") {
      return { ok: false, issues: [issueAt(ctx.source, attr.offset, typed)] };
    }
    attr.value = typed.value;
    if (attr.value instanceof ElementValue) {
      const compiled = compileElement(attr.value.element, ctx);
      if (!compiled.ok) return compiled;
      attr.value = compiled.node;
      continue;
    }
    // Several elements in one slot (`actions={[<Save />, <Cancel />]}`): a list of nodes.
    if (Array.isArray(attr.value) && attr.value.some((item) => item instanceof ElementValue)) {
      const nodes: unknown[] = [];
      for (const item of attr.value) {
        if (!(item instanceof ElementValue)) {
          nodes.push(item);
          continue;
        }
        const compiled = compileElement(item.element, ctx);
        if (!compiled.ok) return compiled;
        nodes.push(compiled.node);
      }
      attr.value = nodes;
      continue;
    }
    const resolved = resolveLiteralNodes(attr.value, ctx);
    if (typeof resolved === "string") {
      return { ok: false, issues: [issueAt(ctx.source, attr.offset, resolved)] };
    }
    attr.value = resolved.value;
  }

  if (isComponent) {
    const props = Object.fromEntries([...attrs].map(([name, attr]) => [name, attr.value]));
    // `update_props { style: "flex gap-4" }` is how the instructions teach
    // styling, and agents carry the habit into JSX. A string there is the
    // screen's style channel speaking, not React's `style` object. A
    // repository component styles through the props it declares, so the same
    // holds for one that takes `className` and no `style` of its own.
    const classStyled =
      repoEntry === undefined ||
      (repoEntry.styleProps?.includes("className") === true &&
        !repoEntry.styleProps.includes("style"));
    if (typeof props.style === "string" && classStyled) {
      if (ctx.tailwind) {
        props.className = [props.className, props.style]
          .filter((c) => typeof c === "string" && c.trim() !== "")
          .join(" ");
        delete props.style;
      } else {
        // HTML's own `style="background: …; color: …"` is what an agent
        // copying a server-rendered page writes; on an inline-style channel it
        // means exactly the object React wants.
        const declared = styleObjectFromCss(props.style);
        if (!declared) {
          return {
            ok: false,
            issues: [
              issueAt(
                ctx.source,
                attrs.get("style")?.offset ?? element.offset,
                "`style` takes an object or CSS declarations on this folder's style channel, not a class string",
              ),
            ],
          };
        }
        props.style = declared;
      }
    }
    if (text) {
      if ("children" in props) {
        return {
          ok: false,
          issues: [
            issueAt(ctx.source, element.offset, "Specify children as text or a prop, not both"),
          ],
        };
      }
      props.children = text;
    }
    const children: Node[] = [];
    for (const child of mixed.length > 0 ? mixed : elements) {
      if (typeof child === "string") {
        children.push({ $text: child });
        continue;
      }
      const compiled = compileElement(child, ctx);
      if (!compiled.ok) return compiled;
      children.push(compiled.node);
    }
    const node: ComponentNode = {
      $ref: repoEntry?.name ?? element.tag,
      ...(repoEntry ? { $repo: repoEntry.identity } : {}),
      ...(stableId ? { $id: stableId } : {}),
      ...(Object.keys(props).length > 0 ? { props } : {}),
      ...(children.length > 0 ? { children } : {}),
    };
    return { ok: true, node };
  }

  if (snippetMatches.length === 1) {
    const snippet = snippetMatches[0] as Snippet;
    const params = new Map(snippet.params.map((param) => [param.name, param]));
    const args: Record<string, unknown> = {};
    let extraClassName: string | undefined;
    for (const [name, attr] of attrs) {
      if (name === "className" && !params.has(name)) {
        if (typeof attr.value !== "string") {
          return {
            ok: false,
            issues: [issueAt(ctx.source, attr.offset, "A snippet className must be a string")],
          };
        }
        extraClassName = attr.value;
      } else if (!params.has(name)) {
        return {
          ok: false,
          issues: [
            issueAt(ctx.source, attr.offset, `Unknown prop "${name}" for snippet ${element.tag}`),
          ],
        };
      } else {
        args[name] = attr.value;
      }
    }
    if (text || elements.length > 0) {
      const childParam = params.get("children");
      if (!childParam) {
        return {
          ok: false,
          issues: [
            issueAt(
              ctx.source,
              element.offset,
              `Snippet ${element.tag} declares no children param`,
            ),
          ],
        };
      }
      if (text) args.children = text;
      else {
        if (childParam.type !== "node" || elements.length !== 1 || mixed.length > 0) {
          return {
            ok: false,
            issues: [
              issueAt(
                ctx.source,
                element.offset,
                `Snippet ${element.tag} needs one node child for its children param`,
              ),
            ],
          };
        }
        const compiled = compileElement(elements[0] as Element, ctx);
        if (!compiled.ok) return compiled;
        args.children = compiled.node;
      }
    }
    const missing = snippet.params
      .filter((param) => !param.optional && param.default === undefined && !(param.name in args))
      .map((param) => param.name);
    if (missing.length > 0) {
      return {
        ok: false,
        issues: [
          issueAt(
            ctx.source,
            element.offset,
            `Snippet ${element.tag} is missing required props: ${missing.join(", ")}`,
          ),
        ],
      };
    }
    const node: SnippetInstance = {
      $snippet: snippet.id,
      ...(stableId ? { $id: stableId } : {}),
      ...(extraClassName ? { $extraClassName: extraClassName } : {}),
      ...(Object.keys(args).length > 0 ? { args } : {}),
    };
    return { ok: true, node };
  }

  const allNames = [...ctx.components, ...ctx.snippets.keys(), ...ctx.repo.keys()];
  const suggestions = nearestRefs(element.tag, allNames);
  const catalogOnly = ctx.catalog.has(element.tag);
  return {
    ok: false,
    issues: [
      issueAt(
        ctx.source,
        element.offset,
        catalogOnly
          ? `Component "${element.tag}" is known to the library but unavailable in its design renderer; refresh the provider snapshot`
          : ELEMENT_TAG.test(element.tag)
            ? `<${element.tag}> is an HTML element, which compiles to ${ctx.element} — and this screen's library has no ${ctx.element}. Use the library's own components instead${suggestions.length ? ` (${suggestions.join(", ")}?)` : ""}.`
            : `Unknown component or snippet "${element.tag}"${suggestions.length ? `; did you mean ${suggestions.join(", ")}?` : ""}`,
      ),
    ],
  };
}

/**
 * A prop value that is a literal node (`{"$ref": "IconSearch"}`), or an array
 * of them: attach the repo identity its name resolves to, or say why it can't
 * render. Anything else passes through untouched.
 */
function resolveLiteralNodes(value: unknown, ctx: CompileContext): { value: unknown } | string {
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      const resolved = resolveLiteralNodes(item, ctx);
      if (typeof resolved === "string") return resolved;
      out.push(resolved.value);
    }
    return { value: out };
  }
  if (!value || typeof value !== "object") return { value };
  const node = value as Record<string, unknown>;
  const ref = node.$ref;
  if (typeof ref !== "string" || node.$repo !== undefined || ctx.components.has(ref)) {
    return { value };
  }
  const entry = ctx.repo.get(ref);
  if (entry) return { value: { ...node, $ref: entry.name, $repo: entry.identity } };
  const suggestions = nearestRefs(ref, [...ctx.components, ...ctx.repo.keys()]);
  return `Unknown component "${ref}" in a prop value${suggestions.length ? `; did you mean ${suggestions.join(", ")}?` : ""} — or pass it as an element: prop={<${suggestions[0] ?? ref} />}`;
}

const MODULE_EXTENSION = /\.(?:[cm]?[jt]sx?|json)$/;
const MAX_MODULE_BYTES = 512 * 1024;

/** The host app's root, as a real path — what a source's files are held inside. */
export function hostRootOf(ctx: MutationContext): string {
  const root = hostAppRootFrom(ctx.folder.root, ctx.folder.config.hostApp);
  try {
    return realpathSync(root);
  } catch {
    return root;
  }
}

/**
 * A file of the host app, or null: inside its root, outside `node_modules`,
 * a source file of a size worth reading. Shared by the page `compose` is
 * pointed at and the modules that page imports.
 */
export function readHostSource(
  hostRoot: string,
  path: string,
): { file: string; source: string } | null {
  let file: string;
  try {
    file = realpathSync(path);
  } catch {
    return null;
  }
  if (!file.startsWith(hostRoot + sep) || file.includes(`${sep}node_modules${sep}`)) return null;
  if (!MODULE_EXTENSION.test(file)) return null;
  try {
    if (statSync(file).size > MAX_MODULE_BYTES) return null;
    const source = readFileSync(file, "utf8");
    // A JSON module is its value, default-exported.
    return { file, source: file.endsWith(".json") ? `export default ${source}` : source };
  } catch {
    return null;
  }
}

/** Resolves a source's imports to the app's own files, the way the app's bundler would. */
function hostModules(hostRoot: string): ModuleLoader {
  return {
    load(specifier, from) {
      try {
        return readHostSource(hostRoot, resolveInHost(specifier, from ? dirname(from) : hostRoot));
      } catch {
        return null;
      }
    },
  };
}

/**
 * The `layout` files a Next app-router page renders inside, innermost first:
 * every `layout.*` from the page's folder up to the `app` directory. A page
 * file on its own is the page without its site header, so a page read from the
 * app is composed the way its route shows it.
 */
function layoutsFor(
  hostRoot: string,
  file: string,
): { file: string; label: string; source: string }[] {
  if (!/^page\.[jt]sx?$/.test(basename(file))) return [];
  const out: { file: string; label: string; source: string }[] = [];
  for (let dir = dirname(file); dir.startsWith(hostRoot + sep); dir = dirname(dir)) {
    for (const extension of ["tsx", "jsx", "ts", "js"]) {
      const layout = readHostSource(hostRoot, join(dir, `layout.${extension}`));
      if (!layout) continue;
      // Named the way the app's own imports spell a path, on any platform.
      out.push({ ...layout, label: relative(hostRoot, layout.file).split(sep).join("/") });
      break;
    }
    if (basename(dir) === "app") return out;
  }
  // No `app` directory above it: not an app-router page, whatever it is called.
  return [];
}

export interface CompileOptions {
  /** The app file the source was read from, when `compose` was pointed at one. */
  file?: string;
}

/** Parse and compile non-executing JSX against one screen's live namespace. */
export async function compileRestrictedJsx(
  ctx: MutationContext,
  screen: Screen,
  source: string,
  options: CompileOptions = {},
): Promise<CompileJsxResult> {
  const prepared = await prepareCompile(ctx, screen, source, true, options);
  if (!prepared.ok) return prepared;
  const { root, context } = prepared;
  // A page whose markup is a fragment of several elements — a header, a main
  // and a footer, as a layout's body often is — where a screen has one root:
  // they go in a plain element, and the result says so.
  const several =
    root.tag === null &&
    root.children.filter((child) => "tag" in child).length > 1 &&
    root.children.every((child) => "tag" in child || child.text.trim() === "") &&
    context.components.has(context.element);
  const compiled = compileElement(
    several
      ? {
          tag: context.element,
          attributes: [{ name: "as", value: "div", offset: root.offset }],
          children: root.children,
          offset: root.offset,
        }
      : root,
    context,
  );
  if (!compiled.ok) return compiled;
  const notes = several
    ? [
        ...prepared.notes,
        "The source has several root elements and a screen has one: they were placed in a plain <div>.",
      ]
    : prepared.notes;
  return { ...compiled, notes };
}

/**
 * Every root of a fragment, compiled — for an append that adds several
 * siblings at once. Building a table meant one compose per row: a fragment
 * of rows was refused ("exactly one root"), and wrapping them in a Box would
 * put a div between the table body and its rows.
 */
export async function compileRestrictedJsxRoots(
  ctx: MutationContext,
  screen: Screen,
  source: string,
  options: CompileOptions = {},
): Promise<{ ok: true; nodes: Node[]; notes: string[] } | { ok: false; issues: JsxIssue[] }> {
  const prepared = await prepareCompile(ctx, screen, source, true, options);
  if (!prepared.ok) return prepared;
  const { root, context, notes } = prepared;
  if (root.tag !== null) {
    const single = compileElement(root, context);
    return single.ok ? { ok: true, nodes: [single.node], notes } : single;
  }
  const roots: Element[] = [];
  for (const child of root.children) {
    if ("tag" in child) roots.push(child);
    else if (child.text.trim().length > 0) {
      return {
        ok: false,
        issues: [
          issueAt(
            source,
            child.offset,
            "Bare text is not a root. Wrap it in an element (<Text>…</Text>).",
          ),
        ],
      };
    }
  }
  const nodes: Node[] = [];
  for (const element of roots) {
    const compiled = compileElement(element, context);
    if (!compiled.ok) return compiled;
    nodes.push(compiled.node);
  }
  return nodes.length > 0
    ? { ok: true, nodes, notes }
    : { ok: false, issues: [issueAt(source, 0, "The fragment has no elements to add.")] };
}

async function prepareCompile(
  ctx: MutationContext,
  screen: Screen,
  source: string,
  siblings = false,
  options: CompileOptions = {},
): Promise<
  | { ok: true; root: Element; context: CompileContext; notes: string[] }
  | { ok: false; issues: JsxIssue[] }
> {
  let root: Element;
  let notes: string[];
  try {
    ({ root, notes } = readJsxSource(source, {
      siblings,
      modules: hostModules(hostRootOf(ctx)),
      ...(options.file !== undefined
        ? { file: options.file, layouts: layoutsFor(hostRootOf(ctx), options.file) }
        : {}),
    }));
  } catch (error) {
    if (error instanceof SourceFailure) {
      return { ok: false, issues: [issueAt(source, error.offset, error.message)] };
    }
    throw error;
  }

  const registry = registryForScreen(ctx, screen);
  const provider = providerForScreen(ctx, screen) as ComponentProvider;
  const manifest = await provider.loadManifest().catch(() => []);
  const snippets = new Map<string, Snippet[]>();
  for (const snippet of ctx.folder.snippets.values()) {
    for (const tag of snippetJsxTags(snippet)) {
      const values = snippets.get(tag) ?? [];
      values.push(snippet);
      snippets.set(tag, values);
    }
  }
  // A failed catalog read is remembered, not swallowed: an app tag it would
  // have resolved must not compile to a bare `$ref` that no registry holds.
  let repoCatalog: RepoCatalog | null = null;
  let catalogFailure: string | null = null;
  if (ctx.repo) {
    try {
      repoCatalog = await ctx.repo.catalog();
    } catch (error) {
      catalogFailure = error instanceof Error ? error.message : String(error);
    }
  }
  const components = new Set(Object.keys(registry));
  const element = (provider as FrameworkAdapter).elementComponent ?? "Box";
  lowerIntrinsics(root, components, element);
  // By `byId`, not by `entries`: it also answers a redundant qualifier.
  const repo = new Map(
    [...(repoCatalog?.byId ?? [])].map(([id, entry]) => [
      id,
      {
        name: entry.name,
        identity: entry.proxy ? { ...entry.identity, proxy: entry.proxy } : entry.identity,
        styleProps: entry.styleProps,
      },
    ]),
  );
  // Keyed without the app: a source says which module, not which workspace.
  const repoByImport = new Map<string, RepoTag>();
  for (const [key, entry] of repoCatalog?.byKey ?? []) {
    const ref = parseRepoKey(key);
    if (ref === null) continue;
    const { app: _app, ...imported } = ref;
    const byImport = repoKey(imported);
    if (!repoByImport.has(byImport)) repoByImport.set(byImport, repo.get(entry.id) ?? entry);
  }
  // A type imported from a package the app renders from, which the app never
  // renders as a tag itself (`component={ScrollArea}`), is no catalog entry —
  // but it is still that package's export, not Velloo's same-named one.
  if (ctx.repo) {
    for (const type of importedTypesIn(root)) {
      const key = importKey(type.name, type.from);
      if (repoByImport.has(key)) continue;
      const entry = await ctx.repo.resolveName(type.name).catch(() => null);
      if (
        entry?.identity.importPath === type.from.module &&
        entry.identity.exportName === type.from.exportName
      ) {
        repoByImport.set(key, {
          name: entry.name,
          identity: entry.identity,
          styleProps: entry.styleProps,
        });
      }
    }
  }
  // The screen's own components under their dotted export (`Typography.Text`
  // is antd's `TypographyText`), claimed before the app's install is asked:
  // that would answer for the same package and draw a labelled frame instead.
  const nativeIds = new Map(
    manifest.flatMap((descriptor) =>
      descriptor.nativeExport && components.has(descriptor.id)
        ? [[descriptor.nativeExport, descriptor.id] as const]
        : [],
    ),
  );
  // A tag nothing claims may still be an export of a package the app renders
  // from (an icon it picks from data); ask before calling it unknown.
  if (ctx.repo) {
    for (const tag of tagsIn(root)) {
      if (components.has(tag) || snippets.has(tag) || repo.has(tag) || nativeIds.has(tag)) continue;
      const entry = await ctx.repo.resolveName(tag).catch(() => null);
      if (entry)
        repo.set(tag, { name: entry.name, identity: entry.identity, styleProps: entry.styleProps });
    }
  }
  // `<Icon name="Star">` where the app takes its icons from a pack that has a Star.
  const icons = new Map<string, RepoTag>();
  const asked = iconNamesIn(root);
  if (ctx.repo && repoCatalog && asked.size > 0) {
    const packs = new Set(
      iconSources(repoCatalog).flatMap((pack) => (pack.source === "app" ? [] : [pack.source])),
    );
    for (const name of packs.size > 0 ? asked : []) {
      const listed = repoCatalog.entries.find(
        (entry) =>
          entry.kind === "icon" &&
          entry.identity.exportName === name &&
          entry.identity.member === undefined &&
          packs.has(entry.packageName ?? ""),
      );
      const entry = listed ?? (await ctx.repo.resolveName(name).catch(() => null));
      if (entry && packs.has(entry.packageName ?? "")) {
        icons.set(name, {
          name: entry.name,
          identity: entry.identity,
          styleProps: entry.styleProps,
        });
      }
    }
  }
  if (nativeIds.size > 0) {
    const renamed = new Map<string, string>();
    // The library's own package, or no import at all: `<Typography.Text>`
    // imported from "antd" is the adapter's, even where the catalog also lists
    // the app's install of it. One imported from another package is that one's.
    const owned = new Set((provider as Partial<FrameworkAdapter>).ownedModules?.packages ?? []);
    renameNativeTags(root, (element) => {
      const tag = element.tag;
      const id = tag === null ? undefined : nativeIds.get(tag);
      if (tag === null || id === undefined || components.has(tag) || snippets.has(tag)) return null;
      const from = element.from?.module ?? repo.get(tag)?.identity.importPath;
      if (from !== undefined && !owned.has(packageOf(from))) return null;
      renamed.set(tag, id);
      return id;
    });
    for (const [tag, id] of renamed) {
      notes.push(
        `<${tag}> is stored as ${id} (a \`$ref\` can't carry a dot); emit_code writes <${tag}>.`,
      );
    }
  }
  if (catalogFailure !== null) {
    const unresolved = [...tagsIn(root)].filter(
      (tag) => !components.has(tag) && !snippets.has(tag) && !repo.has(tag),
    );
    if (unresolved.length > 0) {
      return {
        ok: false,
        issues: [
          issueAt(
            source,
            0,
            `the app's component catalog could not be read (${catalogFailure}), so ${unresolved.map((tag) => `<${tag}>`).join(", ")} ` +
              "could not be checked against the app's own components. Nothing was written — retry, and if it " +
              "persists check the host app path in .design/config.json and that the app's components build.",
          ),
        ],
      };
    }
  }
  return {
    ok: true,
    root,
    notes,
    context: {
      source,
      components,
      catalog: new Set(manifest.map((descriptor) => descriptor.id)),
      snippets,
      repo,
      repoByImport,
      icons,
      tailwind:
        styleChannelOf(provider, ctx.folder.config.styling?.framework).kind ===
        "tailwind-classname",
      element,
    },
  };
}

/**
 * `<input>`, `<span>`, `<svg>`, `<linearGradient>` — a tag that starts
 * lowercase is an element, and agents write them the way every React codebase
 * does. The adapter's element
 * component (`Box`, or `Html` for a server-rendered app) renders any element
 * through `as` and codegen lowers it back, so `<span …>` becomes
 * `<Box as="span" …>` instead of "Unknown component span".
 */
function lowerIntrinsics(element: Element, components: Set<string>, target: string): void {
  if (element.tag !== null && ELEMENT_TAG.test(element.tag) && components.has(target)) {
    if (!element.attributes.some((attr) => attr.name === "as")) {
      element.attributes.unshift({ name: "as", value: element.tag, offset: element.offset });
    }
    element.tag = target;
  }
  for (const attr of element.attributes) {
    if (attr.value instanceof ElementValue) lowerIntrinsics(attr.value.element, components, target);
  }
  for (const child of element.children) {
    if ("tag" in child) lowerIntrinsics(child, components, target);
  }
}

/**
 * `<Card.Root>`, `<Typography.Title>` — a library component whose export is a
 * dotted path, which is how the library's own docs (and so the agent) write it.
 * A `$ref` can't carry a dot, so it composes under the flat id the manifest
 * gives it and emits back as the dotted export.
 */
function renameNativeTags(element: Element, idFor: (element: Element) => string | null): void {
  const id = idFor(element);
  if (id !== null) {
    element.tag = id;
    // Renamed to the screen's own component: its import no longer says which.
    delete element.from;
  }
  for (const attr of element.attributes) {
    if (attr.value instanceof ElementValue) renameNativeTags(attr.value.element, idFor);
  }
  for (const child of element.children) {
    if ("tag" in child) renameNativeTags(child, idFor);
  }
}

/** The component types an element tree's props name that its source imports. */
function importedTypesIn(
  root: Element,
): Array<TypeValue & { from: { module: string; exportName: string } }> {
  const out: Array<TypeValue & { from: { module: string; exportName: string } }> = [];
  const value = (v: unknown): void => {
    if (v instanceof TypeValue) {
      if (v.from) out.push(v as TypeValue & { from: { module: string; exportName: string } });
    } else if (v instanceof ElementValue) element(v.element);
    else if (Array.isArray(v)) v.forEach(value);
    else if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
      Object.values(v).forEach(value);
    }
  };
  const element = (e: Element): void => {
    for (const attr of e.attributes) value(attr.value);
    for (const child of e.children) if ("attributes" in child) element(child);
  };
  element(root);
  return out;
}

/** Every tag an element tree names: nested, passed as a prop, a literal `$ref` or a component type. */
function tagsIn(root: Element): Set<string> {
  const tags = new Set<string>();
  const literal = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(literal);
    else if (value instanceof TypeValue) tags.add(value.name);
    else if (value && typeof value === "object") {
      const ref = (value as { $ref?: unknown }).$ref;
      if (typeof ref === "string") tags.add(ref);
      else if (Object.getPrototypeOf(value) === Object.prototype)
        Object.values(value).forEach(literal);
    }
  };
  const visit = (element: Element): void => {
    if (element.tag) tags.add(element.tag);
    for (const attr of element.attributes) {
      if (attr.value instanceof ElementValue) visit(attr.value.element);
      else literal(attr.value);
    }
    for (const child of element.children) if ("attributes" in child) visit(child);
  };
  visit(root);
  return tags;
}
