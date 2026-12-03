import { useEffect } from "react";
import { APP_THEME_KEY, parseAppTheme } from "./store/modes.ts";
import { type AppTheme, useCanvas } from "./store.ts";

function effectiveTheme(appTheme: AppTheme): "light" | "dark" {
  if (appTheme !== "system") return appTheme;
  if (typeof window === "undefined") return "light";
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/**
 * Put the chrome in `appTheme`: shadcn's `.dark` class on <html> (so Tailwind
 * v4 `@custom-variant dark` fires on the chrome, decoupled from the design's
 * own theme inside iframes), the `color-scheme` meta that native UI and the
 * stylesheet's `:root` rule follow, and the browser UI's `theme-color` — whose
 * metas answer the OS preference by media query, so a pinned theme points both
 * at the one it pins. `public/theme-boot.js` does the same before first paint.
 */
export function applyAppTheme(appTheme: AppTheme, doc: Document = document): void {
  const pinned = appTheme === "system" ? null : appTheme;
  doc.documentElement.classList.toggle("dark", effectiveTheme(appTheme) === "dark");
  const scheme = doc.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (scheme) scheme.content = pinned ?? "light dark";
  for (const meta of doc.querySelectorAll<HTMLMetaElement>(
    'meta[name="theme-color"][data-scheme]',
  )) {
    const own = meta.dataset.scheme;
    meta.media = pinned ? (pinned === own ? "all" : "not all") : `(prefers-color-scheme: ${own})`;
  }
}

/**
 * Keep the chrome in the store's app theme: re-apply on OS changes while it
 * follows the system, and adopt a theme another tab picks.
 */
export function useApplyAppTheme(): void {
  const appTheme = useCanvas((s) => s.appTheme);

  useEffect(() => {
    applyAppTheme(appTheme);
    if (appTheme !== "system") return undefined;
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return undefined;
    const onChange = () => applyAppTheme(appTheme);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [appTheme]);

  useEffect(() => {
    const onStorage = (ev: StorageEvent) => {
      // `key` is null when another tab cleared storage (reset preferences).
      if (ev.key !== APP_THEME_KEY && ev.key !== null) return;
      useCanvas.setState({ appTheme: parseAppTheme(ev.key === null ? null : ev.newValue) });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
}
