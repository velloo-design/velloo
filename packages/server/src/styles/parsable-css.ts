/**
 * One statement Bun can't parse fails the whole build: a Sass-style `&-icon`,
 * an `@import` inside `@media`, a media query that stops at `and`. A browser
 * drops that statement and keeps the sheet, and an app that looks right there
 * must not lose every component on the canvas over it, so the same goes here.
 */

type Range = readonly [start: number, end: number];

/** The sheet without the statements Bun rejects; unchanged when it takes them all. */
export async function parsableCss(path: string, css: string): Promise<string> {
  let rest = css;
  // Each pass takes something out, so this ends; a second pass is for what the
  // parser only reaches once the first errors are gone.
  for (;;) {
    const ranges = (await errorOffsets(path, rest))
      .map((offset) => statementAt(rest, offset))
      .filter((range): range is Range => range !== null && range[1] > range[0]);
    if (ranges.length === 0) return rest;
    rest = without(rest, ranges);
  }
}

/** Where Bun's parser gives up, as offsets into the sheet. Imports are not followed. */
async function errorOffsets(path: string, css: string): Promise<number[]> {
  const result = await Bun.build({
    entrypoints: [path],
    // Under its own name: `.module.css` is parsed by different rules.
    files: { [path]: css },
    external: ["*"],
    throw: false,
  });
  if (result.success) return [];
  // CSS ends a line at a lone carriage return or a form feed too, and Bun counts them.
  const lineStarts = [0];
  for (const end of css.matchAll(/\r\n|[\n\r\f]/g)) lineStarts.push(end.index + end[0].length);
  return result.logs.flatMap((log) => {
    if (log.level !== "error" || !log.position) return [];
    const line = lineStarts[log.position.line - 1];
    return line === undefined ? [] : [line + Math.max(0, log.position.column - 1)];
  });
}

/** The innermost declaration, rule or at-rule that holds an offset. */
export function statementAt(css: string, offset: number): Range | null {
  const holds = (start: number, end: number) => start <= offset && offset < end;
  const open: number[] = [];
  let start = 0;
  // `;` and braces inside parentheses belong to the value: `url(data:…;base64,…)`.
  let parens = 0;
  for (let i = 0; i < css.length; i++) {
    const char = css[i];
    if (char === "\\") i++;
    else if (char === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      if (end === -1) break;
      i = end + 1;
    } else if (char === '"' || char === "'") i = stringEnd(css, i);
    else if (char === "(") parens++;
    else if (char === ")") parens = Math.max(0, parens - 1);
    else if (parens > 0) continue;
    else if (char === "{") {
      open.push(start);
      start = i + 1;
    } else if (char === ";") {
      if (holds(start, i + 1)) return [start, i + 1];
      start = i + 1;
    } else if (char === "}") {
      if (holds(start, i)) return [start, i];
      const rule = open.pop();
      // With nothing open it is part of the next rule's selector.
      if (rule === undefined) continue;
      if (holds(rule, i + 1)) return [rule, i + 1];
      start = i + 1;
    }
  }
  const last = [...open, start].findLast((at) => at <= offset);
  return last === undefined ? null : [last, css.length];
}

/** The index of a string's closing quote; an unclosed one ends with its line. */
function stringEnd(css: string, from: number): number {
  for (let i = from + 1; i < css.length; i++) {
    if (css[i] === "\\") i++;
    else if (css[i] === css[from] || /[\n\r\f]/.test(css[i] ?? "")) return i;
  }
  return css.length;
}

function without(css: string, ranges: readonly Range[]): string {
  let out = "";
  let at = 0;
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0] || b[1] - a[1])) {
    if (end <= at) continue;
    out += css.slice(at, Math.max(at, start));
    at = end;
  }
  return out + css.slice(at);
}
