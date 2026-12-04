import { describe, expect, test } from "bun:test";
import { browserInstallCommand, browserInstallPlan } from "../browser-setup.ts";
import { browserOfferMessage } from "../commands/init/output.ts";

describe("browserInstallPlan", () => {
  test("installs full Chromium when there is no Google Chrome to open capture windows", () => {
    expect(browserInstallPlan("darwin", false)).toEqual({ full: true, withDeps: false });
    expect(browserInstallPlan("darwin", true)).toEqual({ full: false, withDeps: false });
  });

  test("adds the system libraries on Linux only", () => {
    expect(browserInstallPlan("linux", false)).toEqual({ full: true, withDeps: true });
    expect(browserInstallPlan("linux", true)).toEqual({ full: false, withDeps: true });
    expect(browserInstallPlan("win32", false).withDeps).toBe(false);
  });

  test("names the command that does the same install by hand", () => {
    expect(browserInstallCommand({ full: true, withDeps: true })).toBe(
      "velloo browser install --full --with-deps",
    );
    expect(browserInstallCommand({ full: false, withDeps: false })).toBe("velloo browser install");
  });

  test("the question says what it downloads, and warns about sudo when it will use it", () => {
    const full = browserOfferMessage({ full: true, withDeps: true });
    expect(full).toContain("~300MB");
    expect(full).toContain("sudo");
    const shell = browserOfferMessage({ full: false, withDeps: false });
    expect(shell).toContain("~110MB");
    expect(shell).not.toContain("sudo");
  });
});
