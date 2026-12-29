import type { ScannedRoute } from "./types.ts";

/**
 * Route-path → screen id/name helpers shared by every scanner (JS
 * frameworks in `routes.ts` and `react-router.ts`, server frameworks in
 * `server-routes.ts`).
 */

export function titleCaseFromSegment(segment: string): string {
  if (segment === "") return "Index";
  if (segment === "index") return "Index";
  // Convert "user-settings" → "User settings", "_id" → "Id".
  const cleaned = segment.replace(/^[_[]+|[\]]+$/g, "").replace(/[-_]+/g, " ");
  if (!cleaned) return segment;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

/**
 * Produce a stable, slug-safe screen id from a route path. Examples:
 *   "/"                    → "index"
 *   "/dashboard"           → "dashboard"
 *   "/settings/account"    → "settings-account"
 *   "/blog/[slug]"         → "blog-slug"
 */
export function idFromRoutePath(routePath: string): string {
  if (routePath === "/" || routePath === "") return "index";
  const out = routePath
    .replace(/^\//, "")
    .replace(/\//g, "-")
    .replace(/[[\]()]/g, "")
    .replace(/^_/, "")
    .replace(/[^a-zA-Z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
  // Screen ids stop at 64 characters; a deep API route in a big Django app
  // runs past that. Keep the readable head, and a hash of the whole path so
  // two long routes that share a head stay distinct.
  if (out.length > 64) {
    const hash = Bun.hash(routePath).toString(36).slice(0, 8);
    return `${out.slice(0, 55).replace(/-+$/, "")}-${hash}`;
  }
  return out || "index";
}

function nameFromRoutePath(routePath: string): string {
  if (routePath === "/" || routePath === "") return "Home";
  const segments = routePath.replace(/^\//, "").split("/").map(titleCaseFromSegment);
  return segments.join(" / ");
}

export function toRoute(routePath: string, sourceFile: string): ScannedRoute {
  return {
    id: idFromRoutePath(routePath),
    name: nameFromRoutePath(routePath),
    routePath,
    sourceFile,
  };
}

/**
 * Keep the first route per id — duplicates surface when a Next.js app dir and
 * pages dir have the same route, or when a route has both `.tsx` and `.ts`
 * siblings — index first, then alphabetical, so the generated frames land on
 * the board in a predictable order.
 */
export function dedupeAndSort(routes: readonly ScannedRoute[]): ScannedRoute[] {
  const byId = new Map<string, ScannedRoute>();
  for (const route of routes) if (!byId.has(route.id)) byId.set(route.id, route);
  return [...byId.values()].sort((a, b) => {
    if (a.id === "index") return -1;
    if (b.id === "index") return 1;
    return a.id.localeCompare(b.id);
  });
}
