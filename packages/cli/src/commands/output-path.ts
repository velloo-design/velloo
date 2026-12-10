import { extname } from "node:path";

/**
 * `--to` takes a file path, and the extension of that path picks the format.
 * A bare format (`--to=png`) leaves the path with no extension, so the command
 * died on a check that could not explain itself. A bare word is also a legal
 * file name, so it is reported here and refused with a hint rather than being
 * read as a format behind the caller's back.
 *
 * Returns the format when the value is one of `formats` and carries no
 * extension, and `undefined` otherwise.
 */
export function isBareFormat<T extends string>(
  value: string,
  formats: readonly T[],
): T | undefined {
  if (extname(value)) return undefined;
  const format = value.toLowerCase();
  return formats.find((candidate) => candidate === format);
}
