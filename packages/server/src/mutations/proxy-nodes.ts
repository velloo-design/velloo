import { type RepoComponentRef, repoKey, type Snippet } from "@velloo/schema";
import type { DesignFolder } from "../design-folder.ts";

/** The app's own components in a tree, and the proxy each names. Reads and maps only; writing is `proxies.ts`. */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * `value` with every repository element's proxy as `proxyOf` gives it. The same
 * object comes back when nothing changed. A component passed as a value
 * (`$type`) is not an element, so it carries no proxy.
 */
export function mapProxies<T>(
  value: T,
  proxyOf: (key: string, current: string | undefined) => string | undefined,
): T {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      const items = v.map(walk);
      return items.some((item, i) => item !== v[i]) ? items : v;
    }
    if (!isRecord(v)) return v;
    let out = v;
    const set = (key: string, next: unknown) => {
      if (next === v[key]) return;
      if (out === v) out = { ...v };
      out[key] = next;
    };
    for (const [key, item] of Object.entries(v)) {
      if (key !== "$type" && key !== "$repo") set(key, walk(item));
    }
    if (typeof v.$ref === "string" && isRecord(v.$repo)) {
      const { proxy, ...identity } = v.$repo as unknown as RepoComponentRef;
      const next = proxyOf(repoKey(identity), proxy);
      if (next !== proxy) set("$repo", next ? { ...identity, proxy: next } : identity);
    }
    return out;
  };
  return walk(value) as T;
}

/** The elements of the app's own components under `root`, through the snippets and proxies it draws. */
export function appElementsIn(
  root: unknown,
  snippets: ReadonlyMap<string, Snippet>,
): Array<{ key: string; name: string; proxied: boolean }> {
  const found = new Map<string, { key: string; name: string; proxied: boolean }>();
  const seen = new Set<string>();
  const enter = (id: string) => {
    const snippet = snippets.get(id);
    if (!snippet || seen.has(id)) return;
    seen.add(id);
    walk(snippet.tree);
    walk(snippet.params);
  };
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) {
      for (const item of v) walk(item);
      return;
    }
    if (!isRecord(v)) return;
    if (typeof v.$snippet === "string") enter(v.$snippet);
    if (typeof v.$ref === "string" && isRecord(v.$repo)) {
      const repo = v.$repo as unknown as RepoComponentRef;
      const proxied = repo.proxy !== undefined && snippets.has(repo.proxy);
      const key = repoKey(repo);
      const known = found.get(key);
      // One element without a proxy is one empty frame, whatever the others have.
      found.set(key, { key, name: v.$ref, proxied: proxied && (known?.proxied ?? true) });
      if (repo.proxy) enter(repo.proxy);
    }
    for (const [key, item] of Object.entries(v)) {
      if (key !== "$type" && key !== "$repo") walk(item);
    }
  };
  walk(root);
  return [...found.values()];
}

/** A tree as it may be written: an element whose component has a declared proxy names it. */
export function withDeclaredProxies<T>(folder: DesignFolder, value: T): T {
  const declared = new Map<string, string>();
  for (const { id, proxyFor } of folder.snippets.values()) if (proxyFor) declared.set(proxyFor, id);
  return declared.size === 0
    ? value
    : mapProxies(value, (key, current) => current ?? declared.get(key));
}
