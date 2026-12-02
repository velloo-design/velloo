import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { domSuite } from "./dom.ts";

/**
 * The chrome theme is applied twice: by `public/theme-boot.js` before first
 * paint, then by `applyAppTheme` once React owns it. If the two disagreed the
 * page would flip on mount, which is the flash the boot script exists to stop.
 */

const head = await readFile(new URL("../../index.html", import.meta.url), "utf8");
const boot = await readFile(new URL("../../public/theme-boot.js", import.meta.url), "utf8");

function freshHead(): void {
  const metas = [...head.matchAll(/<meta name="(?:color-scheme|theme-color)"[^>]*>/g)].map(
    (m) => m[0],
  );
  document.head.innerHTML = metas.join("");
  document.documentElement.className = "";
}

function snapshot() {
  return {
    dark: document.documentElement.classList.contains("dark"),
    scheme: document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content,
    themeColor: [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')].map(
      (m) => [m.content, m.media],
    ),
  };
}

test("index.html loads the boot script as a classic, render-blocking script", () => {
  expect(head).toContain('<script src="/theme-boot.js"></script>');
  expect(head).toContain('<meta name="color-scheme" content="light dark" />');
  expect(head.indexOf("color-scheme")).toBeLessThan(head.indexOf("theme-boot.js"));
});

domSuite("app theme", () => {
  for (const stored of ["light", "dark", "system", null] as const) {
    test(`boot script and applyAppTheme agree for ${stored ?? "nothing stored"}`, async () => {
      const { applyAppTheme } = await import("../app-theme.ts");
      const { parseAppTheme } = await import("../store/modes.ts");
      if (stored === null) localStorage.removeItem("velloo:appTheme");
      else localStorage.setItem("velloo:appTheme", stored);

      freshHead();
      new Function(boot)();
      const booted = snapshot();

      freshHead();
      applyAppTheme(parseAppTheme(stored));
      expect(snapshot()).toEqual(booted);
    });
  }

  test("a pinned theme points both theme-color metas at its own color", async () => {
    const { applyAppTheme } = await import("../app-theme.ts");
    freshHead();
    applyAppTheme("dark");
    const shown = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')]
      .filter((m) => m.media === "all")
      .map((m) => m.dataset.scheme);
    expect(shown).toEqual(["dark"]);
    expect(document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content).toBe(
      "dark",
    );

    applyAppTheme("system");
    expect(
      [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')].map(
        (m) => m.media,
      ),
    ).toEqual(["(prefers-color-scheme: light)", "(prefers-color-scheme: dark)"]);
  });
});
