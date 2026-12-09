import {
  type ColorPair,
  DEFAULT_TYPESET_NAME,
  resolveColors,
  typesetScale,
  type Theme as VellooTheme,
} from "@velloo/schema";
import { converter, formatHex, parse } from "culori";

/** A color slot is a CSS string or a { DEFAULT, foreground } pair — pull the base color. */
function base(slot: ColorPair | undefined, fallback: string): string {
  if (typeof slot === "string") return slot;
  if (slot && typeof slot === "object" && typeof slot.DEFAULT === "string") return slot.DEFAULT;
  return fallback;
}

/** The text color a slot pairs with, when it names one. */
function foregroundOf(slot: ColorPair | undefined): string | undefined {
  return slot && typeof slot === "object" && typeof slot.foreground === "string"
    ? slot.foreground
    : undefined;
}

const toOklch = converter("oklch");

/**
 * Derive a chakra 50–950 `brand` color scale from the theme's primary color.
 * The primary lands verbatim at `brand.500` (what `colorPalette="brand"` solid
 * buttons fill with); lighter steps walk a fixed OKLCH lightness ramp
 * with chroma eased toward white, darker steps scale the base lightness down.
 * Tuned for mid-lightness brand colors (the norm); a gray primary (chroma 0)
 * degrades to a clean neutral ramp.
 */
export function brandScale(primary: string): Record<string, string> {
  const okl = (() => {
    const parsed = parse(primary);
    return parsed ? toOklch(parsed) : undefined;
  })();
  if (!okl) {
    // Unparsable color: a flat scale keeps every `brand.*` reference resolving.
    return Object.fromEntries(
      ["50", "100", "200", "300", "400", "500", "600", "700", "800", "900", "950"].map((k) => [
        k,
        primary,
      ]),
    );
  }
  const { l = 0.55, c = 0, h } = okl;
  const at = (lightness: number, chroma: number): string =>
    formatHex({
      mode: "oklch",
      l: Math.min(Math.max(lightness, 0), 1),
      c: Math.max(chroma, 0),
      // An achromatic color has no hue — omit the key rather than passing
      // undefined, which culori's Oklch type (rightly) does not accept.
      ...(h === undefined ? {} : { h }),
    });
  return {
    50: at(0.982, c * 0.12),
    100: at(0.955, c * 0.25),
    200: at(0.9, c * 0.45),
    300: at(0.83, c * 0.65),
    400: at(0.73, c * 0.85),
    500: primary,
    600: at(l * 0.88, c),
    700: at(l * 0.74, c * 0.95),
    800: at(l * 0.6, c * 0.85),
    900: at(l * 0.47, c * 0.72),
    950: at(l * 0.36, c * 0.6),
  };
}

/** Chakra radii are CSS lengths; coerce velloo's radius.md (number or CSS len). */
function radiusCss(theme: VellooTheme): string {
  const md = (theme.radius as Record<string, unknown> | undefined)?.md;
  if (typeof md === "number") return `${md}px`;
  if (typeof md === "string") return md;
  return "8px";
}

/** A Chakra token: every value sits under `value`. */
interface Token<T = string> {
  value: T;
}
type Tokens<T = string> = Record<string, Token<T>>;

/**
 * The config `chakraThemeOptions` projects — the second argument to
 * `createSystem(defaultConfig, …)`, typed so tests read fields directly.
 */
export interface ChakraSystemConfig {
  theme: {
    tokens: {
      colors: { brand: Tokens };
      fonts: Tokens;
      fontSizes: Tokens;
      lineHeights: Tokens<number>;
      letterSpacings: Tokens;
      fontWeights: Tokens<number>;
      radii: Tokens;
    };
    semanticTokens: {
      colors: Record<string, Tokens>;
      radii: Tokens;
    };
  };
}

const token = <T>(value: T): Token<T> => ({ value });

/**
 * Project the default typeset onto chakra's typography tokens.
 *
 * The config ends up in a `createSystem(...)` artifact where no CSS variables
 * of Velloo's exist, so this reads `typesetScale`, the concrete-value form of
 * the same ratio table `typesetCss` uses symbolically. Keys are the velloo role
 * names, so `fontSize="h1"` in a chakra folder resolves to the same size the
 * canvas paints.
 */
function chakraTypography(
  theme: VellooTheme,
  fallbackSans: string,
): Pick<
  ChakraSystemConfig["theme"]["tokens"],
  "fonts" | "fontSizes" | "lineHeights" | "letterSpacings" | "fontWeights"
> {
  const typography = theme.typography;
  const scale = typesetScale(typography.typesets?.[DEFAULT_TYPESET_NAME], {
    ...(typography.fontFamily ? { fontFamily: typography.fontFamily } : {}),
  });
  const fontSizes: Tokens = {};
  const lineHeights: Tokens<number> = {};
  const letterSpacings: Tokens = {};
  const fontWeights: Tokens<number> = {};
  for (const [role, resolved] of Object.entries(scale)) {
    fontSizes[role] = token(`${resolved.fontSize}px`);
    lineHeights[role] = token(resolved.lineHeight);
    letterSpacings[role] = token(resolved.letterSpacing);
    fontWeights[role] = token(resolved.fontWeight);
  }
  const mono = typography.fontFamily?.mono;
  return {
    fonts: {
      heading: token(scale.h1.fontFamily ?? fallbackSans),
      body: token(scale.body.fontFamily ?? fallbackSans),
      ...(mono ? { mono: token(mono) } : {}),
    },
    fontSizes,
    lineHeights,
    letterSpacings,
    fontWeights,
  };
}

/**
 * Project velloo's unified token tree onto a Chakra system config — the SINGLE
 * source of the velloo→chakra mapping shared by the runtime render pass and
 * codegen, so the preview and the emitted theme never diverge.
 *
 * Dark is a dark-FLAVORED config, not a mode flag: `colorsDark` overlays the
 * color slots and the projected values land as plain values on Chakra's own
 * semantic tokens (`bg`, `fg`, `border`, the `brand` palette), so they hold in
 * either color mode. Chakra's own `_dark` styling (the gray palette, shadows)
 * still follows the `.dark` class the render pass puts around the tree.
 */
export function chakraThemeOptions(theme: VellooTheme, dark = false): ChakraSystemConfig {
  const c = resolveColors(theme, dark);
  const sans = theme.typography.fontFamily?.sans ?? "system-ui, -apple-system, sans-serif";
  const fg = c.foreground;
  // A theme's `muted` is a surface with its own text color: the surface is
  // chakra's `bg.muted`, the text its `fg.muted`.
  const mutedBg = c.muted ? base(c.muted, c.background) : undefined;
  const mutedFg = foregroundOf(c.muted);
  const radius = radiusCss(theme);
  const step = (n: number): Token => token(`{colors.brand.${n}}`);
  return {
    theme: {
      tokens: {
        colors: {
          brand: Object.fromEntries(
            Object.entries(brandScale(base(c.primary, "#4f46e5"))).map(([k, v]) => [k, token(v)]),
          ),
        },
        ...chakraTypography(theme, sans),
        radii: { md: token(radius) },
      },
      semanticTokens: {
        colors: {
          bg: {
            DEFAULT: token(c.background),
            panel: token(base(c.card, c.background)),
            ...(mutedBg ? { muted: token(mutedBg) } : {}),
          },
          fg: { DEFAULT: token(fg), ...(mutedFg ? { muted: token(mutedFg) } : {}) },
          ...(c.border ? { border: { DEFAULT: token(c.border) } } : {}),
          brand: {
            solid: step(500),
            contrast: token(foregroundOf(c.primary) ?? "white"),
            fg: step(dark ? 300 : 700),
            muted: step(dark ? 800 : 100),
            subtle: step(dark ? 900 : 50),
            emphasized: step(dark ? 700 : 200),
            focusRing: step(500),
            border: step(dark ? 400 : 500),
          },
        },
        // Chakra's recipes round through these three steps, not `md`.
        radii: {
          l1: token(`calc(${radius} / 3)`),
          l2: token(`calc(${radius} * 2 / 3)`),
          l3: token(radius),
        },
      },
    },
  };
}
