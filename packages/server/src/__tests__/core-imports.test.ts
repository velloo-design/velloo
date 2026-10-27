import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// `@velloo/server/core` runs inside other hosts (Velloo cloud's server). It
// must not drag in a headless browser or the code generator: those are the
// daemon's, and a host that never captures or emits code shouldn't install,
// load or ship them.
test("importing the design core loads neither Playwright nor the code generator", async () => {
  const externals = new Set<string>();
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, "..", "core.ts")],
    target: "bun",
    metafile: true,
    outdir: await mkdtemp(join(tmpdir(), "velloo-core-imports-")),
    plugins: [
      {
        name: "record-externals",
        setup(build) {
          build.onResolve({ filter: /^[^./]/ }, (args) => {
            if (
              !args.importer ||
              args.path.startsWith("@velloo/") ||
              args.path.startsWith("node:")
            ) {
              return undefined;
            }
            const parts = args.path.split("/");
            externals.add(parts.slice(0, args.path.startsWith("@") ? 2 : 1).join("/"));
            return { path: args.path, external: true };
          });
        },
      },
    ],
  });
  expect(result.success).toBe(true);
  const inputs = Object.keys(result.metafile?.inputs ?? {});

  for (const pkg of ["playwright", "playwright-core", "pixelmatch", "pngjs", "diff"]) {
    expect(externals.has(pkg)).toBe(false);
  }
  // The renderer's capture side, and its index that re-exports it.
  expect(
    inputs.filter((p) =>
      /packages\/renderer\/src\/(index|screenshot|browser|capture-page|pdf)/.test(p),
    ),
  ).toEqual([]);
  // Of codegen, only these pure helpers — never the generator itself.
  const codegen = inputs
    .filter((p) => p.includes("packages/codegen/src/"))
    .map((p) => p.replace(/.*packages\/codegen\/src\//, ""))
    .sort();
  expect(codegen).toEqual([
    "detect-tailwind.ts",
    "emit-code/dynamic-icon.ts",
    "emit-code/fold-repeats.ts",
    "emit-code/target.ts",
    "emit-theme/design-md-sections.ts",
    "emit-theme/globals-css.ts",
    "import-theme/parse-css.ts",
    "import-theme/parse-tailwind-config.ts",
    "import-theme/radius.ts",
    "tailwind-compat.ts",
    "velloo-primitives.ts",
  ]);
});
