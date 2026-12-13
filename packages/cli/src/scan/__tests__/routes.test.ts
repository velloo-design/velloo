import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { scanAppRoutes } from "../routes.ts";

let appRoot: string;

async function write(rel: string, content = "export default function R() { return null; }") {
  const abs = join(appRoot, rel);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, content, "utf8");
}

beforeEach(async () => {
  appRoot = join(tmpdir(), `velloo-tsr-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(appRoot, { recursive: true });
  await writeFile(
    join(appRoot, "package.json"),
    JSON.stringify({ dependencies: { "@tanstack/react-router": "^1.0.0", vite: "^7.0.0" } }),
    "utf8",
  );
});

afterEach(async () => {
  await rm(appRoot, { recursive: true, force: true });
});

describe("scanAppRoutes — TanStack Router", () => {
  test("strips layouts/groups/pathless segments, collapses index, maps $param + .lazy", async () => {
    await write("src/routes/__root.tsx"); // root layout → skip
    await write("src/routes/index.tsx"); // → "/"
    await write("src/routes/(auth)/sign-in.tsx"); // group drops → "/sign-in"
    await write("src/routes/_authenticated/route.tsx"); // layout → skip
    await write("src/routes/_authenticated/dashboard.tsx"); // pathless drops → "/dashboard"
    await write("src/routes/_authenticated/dashboard.lazy.tsx"); // .lazy sibling → dedupes
    await write("src/routes/_authenticated/settings/route.tsx"); // layout → skip
    await write("src/routes/_authenticated/settings/account.tsx"); // → "/settings/account"
    await write("src/routes/posts.$postId.tsx"); // flat + dynamic → "/posts/[postId]"
    await write("src/routes/-components/widget.tsx"); // excluded → skip
    await write("src/routes/routeTree.gen.ts"); // generated → skip

    const result = await scanAppRoutes(appRoot);
    expect(result.framework).toBe("tanstack-router");

    const paths = result.routes.map((r) => r.routePath).sort();
    expect(paths).toEqual(["/", "/dashboard", "/posts/[postId]", "/settings/account", "/sign-in"]);
    // No layout / group / pathless noise leaked into the URLs.
    expect(paths.some((p) => /route|\(|_/.test(p))).toBe(false);

    const ids = result.routes.map((r) => r.id);
    expect(ids).toContain("posts-postid");
    expect(ids).toContain("settings-account");
  });

  test("honors tsr.config.json routesDirectory", async () => {
    await writeFile(
      join(appRoot, "tsr.config.json"),
      JSON.stringify({ routesDirectory: "app/pages" }),
      "utf8",
    );
    await write("app/pages/index.tsx");
    await write("app/pages/about.tsx");

    const result = await scanAppRoutes(appRoot);
    expect(result.framework).toBe("tanstack-router");
    expect(result.routes.map((r) => r.routePath).sort()).toEqual(["/", "/about"]);
  });

  test("does not start a route walk inside a fixture directory", async () => {
    await write("tsr.config.json", JSON.stringify({ routesDirectory: "app/fixtures/routes" }));
    await write("app/fixtures/routes/demo.tsx");
    expect((await scanAppRoutes(appRoot)).routes).toEqual([]);
  });
});

describe("scanAppRoutes — SvelteKit", () => {
  test("+page.svelte dirs are routes; groups drop, layouts/errors are not pages", async () => {
    await writeFile(
      join(appRoot, "package.json"),
      JSON.stringify({ devDependencies: { "@sveltejs/kit": "^2.0.0", vite: "^7.0.0" } }),
      "utf8",
    );
    await write("src/routes/+page.svelte"); // → "/"
    await write("src/routes/+layout.svelte"); // layout → skip
    await write("src/routes/+error.svelte"); // error page → skip
    await write("src/routes/about/+page.svelte"); // → "/about"
    await write("src/routes/about/+page.server.ts"); // load sibling → skip
    await write("src/routes/(marketing)/pricing/+page.svelte"); // group drops → "/pricing"
    await write("src/routes/blog/[slug]/+page.svelte"); // → "/blog/[slug]"

    const result = await scanAppRoutes(appRoot);
    expect(result.framework).toBe("sveltekit");
    expect(result.routes.map((r) => r.routePath).sort()).toEqual([
      "/",
      "/about",
      "/blog/[slug]",
      "/pricing",
    ]);
    expect(result.routes.map((r) => r.id)).toContain("blog-slug");
  });
});

describe("scanAppRoutes — Nuxt", () => {
  test("pages/*.vue map to routes with bracket params", async () => {
    await writeFile(
      join(appRoot, "package.json"),
      JSON.stringify({ dependencies: { nuxt: "^3.13.0" } }),
      "utf8",
    );
    await write("pages/index.vue", "<template><div /></template>");
    await write("pages/about.vue", "<template><div /></template>");
    await write("pages/users/[id].vue", "<template><div /></template>");

    const result = await scanAppRoutes(appRoot);
    expect(result.framework).toBe("nuxt");
    expect(result.routes.map((r) => r.routePath).sort()).toEqual(["/", "/about", "/users/[id]"]);
  });
});

describe("scanAppRoutes — Vite SPA", () => {
  test("skips a test module when choosing the home page source", async () => {
    await write("package.json", JSON.stringify({ devDependencies: { vite: "^7.0.0" } }));
    await write("index.html", '<script type="module" src="/src/__tests__/main.tsx"></script>');
    await write("src/__tests__/main.tsx");
    await write("src/main.tsx");
    const { routes } = await scanAppRoutes(appRoot);
    expect(routes[0]?.sourceFile).toBe(join(appRoot, "src/main.tsx"));
  });

  test("continues past a fixture-only src/routes directory to find the real entry", async () => {
    await write("package.json", JSON.stringify({ devDependencies: { vite: "^7.0.0" } }));
    await write("src/routes/fixtures/demo.tsx");
    await write("index.html", '<script type="module" src="/src/main.tsx"></script>');
    await write("src/main.tsx");
    const { routes } = await scanAppRoutes(appRoot);
    expect(routes.map((r) => [r.routePath, r.sourceFile])).toEqual([
      ["/", join(appRoot, "src/main.tsx")],
    ]);
  });

  test("treats the module entry in index.html as the root route", async () => {
    await writeFile(
      join(appRoot, "package.json"),
      JSON.stringify({ devDependencies: { vite: "^7.0.0" }, dependencies: { react: "^19.0.0" } }),
      "utf8",
    );
    await write(
      "index.html",
      '<!doctype html><div id="root"></div><script type="module" src="/src/main.jsx"></script>',
    );
    await write("src/main.jsx", 'import App from "./App.jsx";');

    const result = await scanAppRoutes(appRoot);

    expect(result.framework).toBe("vite");
    expect(result.routes).toEqual([
      {
        id: "index",
        name: "Home",
        routePath: "/",
        sourceFile: join(appRoot, "src/main.jsx"),
      },
    ]);
  });

  test("a static site's index.html is its home page when no script entry exists", async () => {
    await writeFile(
      join(appRoot, "package.json"),
      JSON.stringify({ devDependencies: { vite: "^7.0.0" } }),
      "utf8",
    );
    await write("index.html", '<!doctype html><link rel="stylesheet" href="/style.css" />');

    const result = await scanAppRoutes(appRoot);

    expect(result.routes).toEqual([
      { id: "index", name: "Home", routePath: "/", sourceFile: join(appRoot, "index.html") },
    ]);
  });

  test("does not invent a route for a Vite library without index.html", async () => {
    await writeFile(
      join(appRoot, "package.json"),
      JSON.stringify({ devDependencies: { vite: "^7.0.0" }, dependencies: { react: "^19.0.0" } }),
      "utf8",
    );
    await write("src/main.ts", "export const libraryEntry = true;");

    const result = await scanAppRoutes(appRoot);

    expect(result.framework).toBe("vite");
    expect(result.routes).toEqual([]);
  });
});

describe("scanAppRoutes — React Router", () => {
  test("stops at an empty src/routes instead of falling through to src/pages", async () => {
    await writeFile(
      join(appRoot, "package.json"),
      JSON.stringify({ dependencies: { "react-router": "^7.0.0", react: "^19.0.0" } }),
      "utf8",
    );
    await write("src/routes/fixtures/demo.tsx");
    await write("src/pages/internal.tsx");

    const result = await scanAppRoutes(appRoot);

    expect(result.framework).toBe("react-router");
    expect(result.routes).toEqual([]);
    expect(result.routesRoot).toBe(join(appRoot, "src", "routes"));
  });
});

describe("scanAppRoutes — a package with no web framework", () => {
  test("a routes folder of API handlers is not pages", async () => {
    await writeFile(
      join(appRoot, "package.json"),
      // A server that renders React still has API handlers in its routes folder.
      JSON.stringify({ dependencies: { hono: "^4.0.0", react: "^19.0.0" } }),
      "utf8",
    );
    await write("src/routes/agent.ts", "export const agent = new Hono();");
    await write("src/routes/auth.ts", "export const auth = new Hono();");

    const result = await scanAppRoutes(appRoot);

    expect(result.routes).toEqual([]);
  });

  test("its pages still count when they hold markup", async () => {
    await writeFile(join(appRoot, "package.json"), JSON.stringify({ dependencies: {} }), "utf8");
    await write("src/pages/index.jsx", "export default () => <main />;");
    await write("src/pages/about.jsx", "export default () => <main />;");
    await write("src/pages/helpers.js", "export const x = 1;");

    const result = await scanAppRoutes(appRoot);

    expect(result.routes.map((r) => r.routePath).sort()).toEqual(["/", "/about"]);
  });

  test("a UI library's pages count in .js too (Gatsby, Create React App)", async () => {
    await writeFile(
      join(appRoot, "package.json"),
      JSON.stringify({ dependencies: { gatsby: "^5.0.0", react: "^18.0.0" } }),
      "utf8",
    );
    await write("src/pages/index.js", "export default () => <main />;");
    await write("src/pages/about.js", "export default () => <main />;");

    const result = await scanAppRoutes(appRoot);

    expect(result.routes.map((r) => r.routePath).sort()).toEqual(["/", "/about"]);
  });
});
