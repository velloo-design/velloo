import type { PropDescriptor } from "./manifest.ts";

/**
 * Descriptors for the prop shapes a hand-authored manifest repeats. Every one
 * is optional unless it says otherwise. A subpath, not part of the index,
 * which would bring the schema along with it.
 */

export const children: PropDescriptor = {
  name: "children",
  type: "ReactNode",
  optional: true,
  control: "string",
};

export const enumProp = (
  name: string,
  values: (string | number)[],
  defaultValue?: string,
): PropDescriptor => ({
  name,
  type: values.map((v) => (typeof v === "string" ? `"${v}"` : `${v}`)).join(" | "),
  optional: true,
  control: "enum",
  enumValues: values,
  defaultValue,
});

export const str = (name: string, optional = true): PropDescriptor => ({
  name,
  type: "string",
  optional,
  control: "string",
});

export const num = (name: string): PropDescriptor => ({
  name,
  type: "number",
  optional: true,
  control: "number",
});

export const bool = (name: string): PropDescriptor => ({
  name,
  type: "boolean",
  optional: true,
  control: "boolean",
});

/** A structured value, written as JSON: `type` is the TypeScript an agent reads. */
export const json = (name: string, type: string): PropDescriptor => ({
  name,
  type,
  optional: true,
  control: "string",
});

export const node = (name: string): PropDescriptor => json(name, "ReactNode");
