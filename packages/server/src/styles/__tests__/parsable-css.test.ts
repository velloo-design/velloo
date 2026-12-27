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
    expect(css).not.toMatch(/-x|-icon/);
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
