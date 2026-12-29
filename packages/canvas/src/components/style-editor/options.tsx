import { ArrowDown, ArrowRight } from "lucide-react";

/** The layout and text choices the `sx` and inline-style editors both offer. */

export const DISPLAY: Array<[string, string?]> = [
  ["flex"],
  ["block"],
  ["grid"],
  ["inline-flex"],
  ["none"],
];

export const DIRECTION = [
  { value: "row", icon: <ArrowRight className="size-3.5" />, title: "row" },
  { value: "column", icon: <ArrowDown className="size-3.5" />, title: "column" },
];

export const TEXT_ALIGN = [
  { value: "left", label: "L" },
  { value: "center", label: "C" },
  { value: "right", label: "R" },
  { value: "justify", label: "J" },
];
