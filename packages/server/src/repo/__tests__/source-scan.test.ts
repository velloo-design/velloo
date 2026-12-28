import { describe, expect, test } from "bun:test";
import { scanModule } from "../source-scan.ts";

describe("scanModule", () => {
  test("reads every kind of import, bound ones first", () => {
    const { imports } = scanModule(
      `import "./a.css";\nimport React, { useState as state } from "react";\n` +
        `import type { Props } from './types';import * as Icons from "icons"\nimport {\n  A,\n  type B,\n} from "ab";`,
    );
    expect(imports.map((i) => [i.specifier, i.line, i.typeOnly, i.sideEffect])).toEqual([
      ["react", 2, false, false],
      ["./types", 3, true, false],
      ["icons", 3, false, false],
      ["ab", 4, false, false],
      ["./a.css", 1, false, true],
    ]);
    expect(imports[0]?.bindings).toEqual([
      { local: "React", imported: "default" },
      { local: "state", imported: "useState" },
    ]);
  });

  test("reads a crafted file in time proportional to its size", () => {
    const n = 100_000;
    const crafted = {
      newlines: "\n".repeat(n),
      tabs: `\nimport ${"\t".repeat(n)}`,
      imports: "}import ".repeat(n / 8),
      quoted: `${"}import ".repeat(n / 8)}"`,
      exports: "export {".repeat(n / 8),
      names: `export {a${" ".repeat(n)}b}`,
      clause: `import ${"{".repeat(n)} from "x"`,
    };
    for (const [name, source] of Object.entries(crafted)) {
      const started = performance.now();
      scanModule(source);
      // Milliseconds now; the expressions these replace took from seconds to minutes.
      expect({ name, slow: performance.now() - started > 1000 }).toEqual({ name, slow: false });
    }
  });
});
