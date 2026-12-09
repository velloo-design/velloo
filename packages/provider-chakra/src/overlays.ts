import { Box, CloseButton, Separator } from "@chakra-ui/react";
import { createElement, Fragment, type ReactElement, type ReactNode } from "react";

/**
 * Canvas-safe chakra overlays. Chakra's Dialog/Drawer/Popover/Menu/Tooltip
 * portal out and render NOTHING in SSR until a client opens them, and every
 * part (Dialog.Content, Menu.Item, Popover.Body, …) reads the context its
 * Root provides — standalone they throw. So the WHOLE composition is shimmed:
 * the shims keep chakra's part ids, so `emit_code` writes idiomatic chakra
 * (`<Dialog.Root><Dialog.Positioner><Dialog.Content>…`), but render everything
 * **open + inline** (in normal flow, no escaping portal, no fixed backdrop) so
 * a screenshot shows the surface; the open/anchor/transition machinery is
 * dropped and the pure-chrome parts (backdrops, arrows) render nothing.
 *
 * Mirrors the MUI/antd adapters' overlays and the shadcn snapshot's
 * pinned-open overlay stance.
 */

type Props = Record<string, unknown> & { children?: ReactNode };
type Css = Record<string, unknown>;

/** Pass-through props every node carries — className for styling, data-node-path for canvas selection. */
function chrome(props: Props): { className?: string; "data-node-path"?: string } {
  // Only the keys that are actually present: the return type says these may be
  // *absent*, and under `exactOptionalPropertyTypes` an explicit `undefined` is
  // a different thing from an omitted key.
  const className = typeof props.className === "string" ? props.className : undefined;
  const nodePath = props["data-node-path"];
  return {
    ...(className !== undefined ? { className } : {}),
    ...(typeof nodePath === "string" ? { "data-node-path": nodePath } : {}),
  };
}

/** Merge the node's authored `css` (this provider's style channel) over the shim's base. */
function mergeCss(baseCss: Css, css: unknown): Css {
  return css && typeof css === "object" && !Array.isArray(css)
    ? { ...baseCss, ...(css as Css) }
    : baseCss;
}

function surface(props: Props, baseCss: Css): ReactElement {
  return createElement(
    Box,
    { ...chrome(props), css: mergeCss(baseCss, props.css) },
    props.children,
  );
}

/** A part that exists only for chakra-composition compatibility (backdrops, arrows) — renders nothing. */
function nothing(): null {
  return null;
}

/** A part whose job is placement (positioners, triggers) — its children render as-is. */
function passThrough(props: Props): ReactElement {
  return createElement(Fragment, null, props.children);
}

const PANEL: Css = {
  bg: "bg.panel",
  borderWidth: "1px",
  borderColor: "border",
  borderRadius: "l3",
  boxShadow: "lg",
};

const HEADER: Css = { px: 6, pt: 6, pb: 4, display: "flex", alignItems: "center", gap: 2 };
const TITLE: Css = { textStyle: "lg", fontWeight: "semibold" };
const BODY: Css = { px: 6, pb: 6, flex: "1" };
const FOOTER: Css = { display: "flex", justifyContent: "flex-end", gap: 3, px: 6, pb: 6 };

/** Chakra's dialog `size` → a maxW token for the inline surface. */
const DIALOG_MAX_W: Record<string, string> = {
  xs: "sm",
  sm: "md",
  md: "lg",
  lg: "2xl",
  xl: "4xl",
  cover: "100%",
  full: "100%",
};

// --- Dialog ---

/** The dialog, rendered inline (open, no portal or backdrop). */
export function DialogRoot(props: Props): ReactElement {
  const maxW = typeof props.size === "string" ? (DIALOG_MAX_W[props.size] ?? "lg") : "lg";
  return surface(props, { w: "100%", maxW, mx: "auto", my: 4 });
}

export const DialogBackdrop = nothing;
export const DialogPositioner = passThrough;
export const DialogTrigger = passThrough;

/** The dialog surface. */
export function DialogContent(props: Props): ReactElement {
  return surface(props, {
    ...PANEL,
    position: "relative",
    display: "flex",
    flexDirection: "column",
  });
}

export function DialogHeader(props: Props): ReactElement {
  return surface(props, HEADER);
}

export function DialogTitle(props: Props): ReactElement {
  return surface(props, TITLE);
}

export function DialogBody(props: Props): ReactElement {
  return surface(props, BODY);
}

export function DialogFooter(props: Props): ReactElement {
  return surface(props, FOOTER);
}

/** Chakra's own CloseButton is context-free — pin it where the dialog puts it. */
export function DialogCloseTrigger(props: Props): ReactElement {
  return createElement(CloseButton, {
    ...chrome(props),
    size: "sm",
    css: mergeCss({ position: "absolute", top: 2, insetEnd: 2 }, props.css),
  });
}

// --- Drawer ---

/** A side-drawer panel, rendered inline as a fixed-width column. */
export function DrawerRoot(props: Props): ReactElement {
  return surface(props, { w: "320px", maxW: "100%", h: "100%" });
}

export const DrawerBackdrop = nothing;
export const DrawerPositioner = passThrough;
export const DrawerTrigger = passThrough;

export function DrawerContent(props: Props): ReactElement {
  return surface(props, {
    bg: "bg.panel",
    h: "100%",
    boxShadow: "lg",
    position: "relative",
    display: "flex",
    flexDirection: "column",
  });
}

export function DrawerHeader(props: Props): ReactElement {
  return surface(props, HEADER);
}

export function DrawerTitle(props: Props): ReactElement {
  return surface(props, TITLE);
}

export function DrawerBody(props: Props): ReactElement {
  return surface(props, BODY);
}

export function DrawerFooter(props: Props): ReactElement {
  return surface(props, FOOTER);
}

export function DrawerCloseTrigger(props: Props): ReactElement {
  return DialogCloseTrigger(props);
}

// --- Popover ---

/** The trigger renders inline, the content pinned open below it. */
export function PopoverRoot(props: Props): ReactElement {
  return surface(props, { display: "inline-block" });
}

export const PopoverTrigger = passThrough;
export const PopoverPositioner = passThrough;
export const PopoverArrow = nothing;

export function PopoverContent(props: Props): ReactElement {
  return surface(props, { ...PANEL, w: "xs", mt: 2, borderRadius: "l2" });
}

export function PopoverHeader(props: Props): ReactElement {
  return surface(props, { px: 4, pt: 4, pb: 2 });
}

export function PopoverTitle(props: Props): ReactElement {
  return surface(props, { fontWeight: "medium" });
}

export function PopoverBody(props: Props): ReactElement {
  return surface(props, { px: 4, py: 3 });
}

export function PopoverFooter(props: Props): ReactElement {
  return surface(props, { px: 4, pb: 4 });
}

// --- Menu ---

/** The trigger renders inline with the menu surface pinned open below it. */
export function MenuRoot(props: Props): ReactElement {
  return surface(props, { display: "inline-block" });
}

export const MenuTrigger = passThrough;
export const MenuPositioner = passThrough;

export function MenuContent(props: Props): ReactElement {
  return surface(props, { ...PANEL, minW: "8rem", mt: 2, p: 1, borderRadius: "l2" });
}

export function MenuItem(props: Props): ReactElement {
  return surface(props, {
    display: "flex",
    alignItems: "center",
    gap: 2,
    px: 2,
    py: 1.5,
    textStyle: "sm",
    borderRadius: "l1",
  });
}

export function MenuSeparator(props: Props): ReactElement {
  return createElement(Separator, { ...chrome(props), css: mergeCss({ my: 1 }, props.css) });
}

// --- Tooltip ---

/** The trigger inline, followed by its content pinned open beside it. */
export const TooltipRoot = passThrough;
export const TooltipTrigger = passThrough;
export const TooltipPositioner = passThrough;
export const TooltipArrow = nothing;

/** The tooltip as a dark pill beside its trigger. */
export function TooltipContent(props: Props): ReactElement {
  return createElement(
    Box,
    {
      as: "span",
      ...chrome(props),
      css: mergeCss(
        {
          display: "inline-block",
          bg: "bg.inverted",
          color: "fg.inverted",
          borderRadius: "l2",
          px: 2.5,
          py: 1,
          textStyle: "xs",
          ml: 2,
          verticalAlign: "middle",
        },
        props.css,
      ),
    },
    props.children,
  );
}
