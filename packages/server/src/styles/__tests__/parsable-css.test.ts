import { describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildWithHostStyles, hostStylesheetPlugin } from "../host-stylesheet-plugin.ts";
import { parsableCss, statementAt } from "../parsable-css.ts";

const clean = (css: string, name = "app.css") => parsableCss(`/app/${name}`, css);

describe("a sheet Bun can't parse", () => {
  test("a sheet it takes comes back as written", async () => {
    const css = `@import "./missing.css";\n@tailwind base;\n.a { background: url(data:image/png;base64,AA==); }\n`;
    expect(await clean(css)).toBe(css);
    expect(await clean("")).toBe("");
    const module = `.a { composes: b from "./b.module.css"; }\n:global(.g) { color: red; }\n`;
    expect(await clean(module, "a.module.css")).toBe(module);
  });

  test("every rejected statement goes, wherever it sits", async () => {
    expect(await clean(".a{&-x{color:red}}\r\n.b{top:0;&-y{color:red}left:0}\r\n.c{top:0}")).toBe(
      ".a{}\r\n.b{top:0;left:0}\r\n.c{top:0}",
    );
    // Columns count characters as JavaScript does, past the ASCII range too.
    expect(await clean('.a::before{content:"→é😀"} .b{top:0;&-y{left:0}}')).toBe(
      '.a::before{content:"→é😀"} .b{top:0;}',
    );
    // A stray brace belongs to the selector after it, as a browser reads it.
    expect(await clean(".a{top:0}\n}\n.b{top:0}\n.c{top:0}")).toBe(".a{top:0}\n.c{top:0}");
  });

  test("lines are counted as CSS counts them", async () => {
    for (const lineEnd of ["\f", "\r", "\r\n", "\n\f\n"]) {
      const sheet = (broken: string) =>
        ["/* section */", `.b{top:0;${broken}}`, ".c{top:0}", ".d{top:0}"].join(lineEnd);
      expect(await clean(sheet("&-y{left:0}"))).toBe(sheet(""));
    }
  });

  test("a build with more broken sheets than are remembered still finishes", async () => {
    const names = Array.from({ length: 70 }, (_, i) => `many-${i}.css`);
    const entry = join(tmpdir(), "many.ts");
    await writeFile(entry, names.map((name) => `import "./${name}";`).join("\n"));
    for (const [i, name] of names.entries()) {
      await writeFile(join(tmpdir(), name), `.kept-${i} { top: 0; &-icon { left: 0; } }`);
    }
    let builds = 0;
    const result = await buildWithHostStyles(() => {
      if (++builds > 5) throw new Error("still rebuilding");
      return Bun.build({ entrypoints: [entry], plugins: [hostStylesheetPlugin()], throw: false });
    });
    expect(result.success).toBe(true);
    expect(builds).toBe(2);
  });

  test("a build that failed before another one's repair landed is run again", async () => {
    const entry = join(tmpdir(), "shared.ts");
    await writeFile(entry, 'import "./shared.css";');
    await writeFile(join(tmpdir(), "shared.css"), ".shared { top: 0; &-icon { left: 0; } }");
    const build = () =>
      Bun.build({ entrypoints: [entry], plugins: [hostStylesheetPlugin()], throw: false });
    let first = true;
    const result = await buildWithHostStyles(async () => {
      const output = await build();
      if (first) {
        first = false;
        expect(output.success).toBe(false);
        expect((await buildWithHostStyles(build)).success).toBe(true);
      }
      return output;
    });
    expect(result.success).toBe(true);
  });

  test("a component's bundle still builds with one", async () => {
    const entry = join(tmpdir(), "entry.ts");
    await writeFile(entry, 'import "./app.css"; console.log("app");');
    await writeFile(
      join(tmpdir(), "app.css"),
      '@import "./part.css";\n.btn { top: 0; &-icon { left: 0; } }',
    );
    // Reached only once the sheet that imports it parses.
    await writeFile(join(tmpdir(), "part.css"), ".part { &-x { top: 0; } } .kept { top: 0; }");
    const build = () =>
      Bun.build({ entrypoints: [entry], plugins: [hostStylesheetPlugin()], throw: false });
    const result = await buildWithHostStyles(build);
    expect(result.success).toBe(true);
    const css = await result.outputs.find((output) => output.path.endsWith(".css"))?.text();
    expect(css).toContain(".btn");
    expect(css).toContain(".kept");
    // Bun names each sheet's path in a comment, and the temp directory's random
    // suffix can match.
    expect(css?.replace(/\/\*.*?\*\//gs, "")).not.toMatch(/-x|-icon/);
  });

  test("an error that is not a stylesheet's is still the caller's", async () => {
    const entry = join(tmpdir(), "broken.ts");
    await writeFile(entry, "const = 1;");
    await expect(buildWithHostStyles(() => Bun.build({ entrypoints: [entry] }))).rejects.toThrow();
  });
});

test("a statement's bounds ignore braces and semicolons inside values", () => {
  const css = `/* } */ .a{content:"};";background:url(x;y}z);top:0}`;
  const at = css.indexOf("url");
  expect(css.slice(...(statementAt(css, at) as [number, number]))).toBe("background:url(x;y}z);");
  expect(statementAt(".a{top:0", 4)).toEqual([3, 8]);
});
