import { shellArg } from "@velloo/renderer/velloo-command";

/** A design argument for a printed command hint: quoted when needed, else empty. */
export function formatDesignArg(design: string | null | undefined): string {
  return design ? ` ${shellArg(design)}` : "";
}
