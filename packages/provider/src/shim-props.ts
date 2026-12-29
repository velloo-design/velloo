/**
 * What a canvas-safe overlay shim passes through to the surface it draws:
 * `className` for styling and `data-node-path` for canvas selection.
 *
 * Only the keys that are present: under `exactOptionalPropertyTypes` an
 * explicit `undefined` is a different thing from an omitted key.
 */
export function shimProps(props: Record<string, unknown>): {
  className?: string;
  "data-node-path"?: string;
} {
  const { className, "data-node-path": nodePath } = props;
  return {
    ...(typeof className === "string" ? { className } : {}),
    ...(typeof nodePath === "string" ? { "data-node-path": nodePath } : {}),
  };
}
