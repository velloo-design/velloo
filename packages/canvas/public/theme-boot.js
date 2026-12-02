// Applies the stored chrome theme before first paint, so a dark canvas never
// flashes light while the bundle loads. app-theme.ts owns it after React mounts
// and must agree with this. A file of its own, not inline, so the canvas's CSP
// can allow scripts by origin without a hash to keep in step with this text.
(() => {
  let stored = null;
  try {
    stored = localStorage.getItem("velloo:appTheme");
  } catch {}
  const pinned = stored === "light" || stored === "dark" ? stored : null;
  const dark = pinned
    ? pinned === "dark"
    : window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.classList.toggle("dark", dark);
  const scheme = document.querySelector('meta[name="color-scheme"]');
  if (scheme) scheme.content = pinned ?? "light dark";
  for (const meta of document.querySelectorAll('meta[name="theme-color"][data-scheme]')) {
    const own = meta.dataset.scheme;
    meta.media = pinned ? (pinned === own ? "all" : "not all") : `(prefers-color-scheme: ${own})`;
  }
})();
