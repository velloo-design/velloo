/** A plain object's fields, or none: how every adapter reads a provider's untrusted JSON. */
export const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** A string field, or nothing when the provider sent something else. */
export const str = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/** Every line of a text behind a marker, as a diff shows it. */
export const prefixLines = (text: string, prefix: string): string =>
  text
    .split("\n")
    .map((line) => `${prefix}${line}`)
    .join("\n");
