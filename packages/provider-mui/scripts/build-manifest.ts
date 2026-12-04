/**
 * Generates `src/manifest.generated.json` — every MUI component's props, read
 * from @mui/material's own type declarations — so the manifest says what MUI
 * takes rather than what someone remembered to write down. Rerun after bumping
 * @mui/material (`bun run manifest` in this package); a test fails until then.
 *
 * Listed props are MUI's own: values an agent sets (enums, booleans, numbers,
 * strings, elements). Everything else the component really takes — the system
 * props (`alignItems` on Stack), the DOM attributes it forwards (`href` on
 * Link) and props no design sets by value (`component`, `slotProps`, callbacks)
 * — goes in `accepts`, so compose doesn't warn on it, without flooding
 * `list_components`.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import pkg from "@mui/material/package.json" with { type: "json" };
import { Project, type Symbol as TsSymbol, type Type, ts } from "ts-morph";
import { REUSED_HELPER_IDS, registry } from "../src/registry.ts";

const helpers = new Set<string>(REUSED_HELPER_IDS);
/** The MUI components the registry renders: the manifest describes exactly those. */
const MUI_COMPONENT_IDS = Object.keys(registry).filter((id) => !helpers.has(id));

/** Props that are plumbing, not design: styling hooks Velloo routes through `sx`, refs, slot internals. */
const SKIP = new Set([
  "classes",
  "className",
  "style",
  "sx",
  "ref",
  "key",
  "components",
  "componentsProps",
  "slots",
  "slotProps",
  "action",
  "tabIndex",
  "variantMapping",
  "focusVisibleClassName",
  "touchRippleRef",
]);

type Prop = {
  name: string;
  type: string;
  optional: boolean;
  control: "boolean" | "number" | "string" | "enum";
  enumValues?: string[];
  defaultValue?: string;
};

const project = new Project({
  compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    skipLibCheck: true,
  },
  skipAddingFilesFromTsConfig: true,
});
const probe = project.createSourceFile(
  join(import.meta.dir, "__mui-props.tsx"),
  MUI_COMPONENT_IDS.map(
    (id) =>
      `import type { ${id}Props } from "@mui/material/${id}";\nexport type P_${id} = ${id}Props;`,
  ).join("\n"),
  { overwrite: true },
);

const where = (symbol: TsSymbol): string =>
  symbol.getDeclarations()[0]?.getSourceFile().getFilePath() ?? "";

function defaultOf(symbol: TsSymbol): string | undefined {
  for (const decl of symbol.getDeclarations()) {
    for (const tag of ts.getJSDocTags(decl.compilerNode)) {
      if (tag.tagName.text !== "default") continue;
      const text = ts.getTextOfJSDocComment(tag.comment)?.trim();
      if (text) return text.replace(/^['"]|['"]$/g, "");
    }
  }
  return undefined;
}

/** How a prop's type reads to an inspector, or null for one no design sets (a callback, an object). */
function classify(type: Type): Omit<Prop, "name" | "optional" | "defaultValue"> | null {
  const text = type.getText(undefined, ts.TypeFormatFlags.NoTruncation);
  if (/\bReact(Node|Element)\b|JSX\.Element/.test(text))
    return { type: "ReactNode", control: "string" };
  const members = type.isUnion() ? type.getUnionTypes() : [type];
  const real = members.filter((m) => !m.isUndefined() && !m.isNull());
  if (real.some((m) => m.getCallSignatures().length > 0)) return null;
  const literals = real.filter((m) => m.isStringLiteral()).map((m) => String(m.getLiteralValue()));
  // `"primary" | (string & {})` is MUI's open union: the names it knows, and any other ("text.secondary").
  const plainString = real.some(
    (m) =>
      m.isString() || (m.isIntersection() && m.getIntersectionTypes().some((t) => t.isString())),
  );
  const number = real.some((m) => m.isNumber() || m.isNumberLiteral());
  const boolean = real.length > 0 && real.every((m) => m.isBoolean() || m.isBooleanLiteral());
  if (boolean) return { type: "boolean", control: "boolean" };
  if (literals.length > 0 && !plainString) {
    return {
      type: literals.map((v) => JSON.stringify(v)).join(" | "),
      control: "enum",
      enumValues: literals,
    };
  }
  // `spacing={2}` and `spacing="2rem"` are both MUI's: a string control takes either.
  if (number) {
    return plainString
      ? { type: "number | string", control: "string" }
      : { type: "number", control: "number" };
  }
  if (plainString) {
    const named =
      literals.length > 0
        ? `${literals.map((v) => JSON.stringify(v)).join(" | ")} | string`
        : "string";
    return { type: named, control: "string" };
  }
  // Objects and arrays: a responsive value with nothing primitive, a props bag.
  return null;
}

const sets = new Map<string, string[]>();
const setKey = (names: string[]): string => {
  const sorted = [...new Set(names)].sort();
  const key = Bun.hash(sorted.join(",")).toString(36);
  sets.set(key, sorted);
  return key;
};

const components: Record<string, { props: Prop[]; accepts: string[] }> = {};
for (const id of MUI_COMPONENT_IDS) {
  const type = probe.getTypeAliasOrThrow(`P_${id}`).getType();
  const props: Prop[] = [];
  const system: string[] = [];
  const dom: string[] = [];
  // Taken, but not a value a design sets (refs, callbacks, slot props): accepted unlisted.
  const other: string[] = [];
  for (const symbol of type.getProperties()) {
    const name = symbol.getName();
    if (SKIP.has(name)) {
      if (name !== "sx") other.push(name);
      continue;
    }
    const file = where(symbol);
    if (file === "") {
      system.push(name);
      continue;
    }
    if (file.includes("/@types/react/")) {
      dom.push(name);
      continue;
    }
    const shape =
      /Props$|Component$|Classes$/.test(name) && name !== "children"
        ? null
        : classify(symbol.getTypeAtLocation(probe));
    if (!shape) {
      other.push(name);
      continue;
    }
    const defaultValue = defaultOf(symbol);
    props.push({
      name,
      ...shape,
      optional: symbol.isOptional(),
      ...(defaultValue !== undefined ? { defaultValue } : {}),
    });
  }
  props.sort((a, b) =>
    a.name === "children" ? -1 : b.name === "children" ? 1 : a.name.localeCompare(b.name),
  );
  components[id] = {
    props,
    accepts: [system, dom, other].filter((n) => n.length > 0).map(setKey),
  };
}

const out = {
  "//": "Generated by scripts/build-manifest.ts from @mui/material's type declarations. Do not edit.",
  muiVersion: pkg.version,
  components,
  sets: Object.fromEntries(sets),
};
writeFileSync(
  join(import.meta.dir, "../src/manifest.generated.json"),
  `${JSON.stringify(out, null, 1)}\n`,
);
console.log(`${Object.keys(components).length} components from @mui/material ${pkg.version}`);
