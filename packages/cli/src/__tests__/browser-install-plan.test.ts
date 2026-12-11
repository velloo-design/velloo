import { describe, expect, test } from "bun:test";
import {
  CHROMIUM_DEPS_INSTALL_ARGV,
  CHROMIUM_FULL_INSTALL_ARGV,
  CHROMIUM_INSTALL_ARGV,
  chromiumInstallCmd,
} from "@velloo/renderer";
import {
  type BrowserHost,
  browserInstallCommand,
  browserInstallPlan,
  type ChromiumInstallResult,
  type InstallRunners,
  installBrowser,
} from "../browser-setup.ts";
import { browserOfferMessage } from "../commands/init/output.ts";

const host = (over: Partial<BrowserHost>): BrowserHost => ({
  platform: "darwin",
  chrome: false,
  display: true,
  apt: false,
  ...over,
});

describe("browserInstallPlan", () => {
  test("installs full Chromium when there is no Google Chrome to open capture windows", () => {
    expect(browserInstallPlan(host({}))).toEqual({ full: true, withDeps: false });
    expect(browserInstallPlan(host({ chrome: true }))).toEqual({ full: false, withDeps: false });
  });

  test("skips the full build where no window can open", () => {
    expect(browserInstallPlan(host({ platform: "linux", display: false, apt: true }))).toEqual({
      full: false,
      withDeps: true,
    });
  });

  test("adds the system libraries on apt-based Linux only, where Playwright can install them", () => {
    expect(browserInstallPlan(host({ platform: "linux", apt: true })).withDeps).toBe(true);
    expect(browserInstallPlan(host({ platform: "linux", apt: false })).withDeps).toBe(false);
    expect(browserInstallPlan(host({ platform: "win32" })).withDeps).toBe(false);
  });

  test("names the command that does the same install by hand", () => {
    expect(browserInstallCommand({ full: true, withDeps: true })).toBe(
      `${chromiumInstallCmd()} --full --with-deps`,
    );
    expect(browserInstallCommand({ full: false, withDeps: false })).toBe(chromiumInstallCmd());
    expect(chromiumInstallCmd()).toEndWith("velloo browser install");
  });

  test("the question says what it downloads, and warns about sudo when it will use it", () => {
    const full = browserOfferMessage({ full: true, withDeps: true }, false);
    expect(full).toContain("~300MB");
    expect(full).toContain("sudo");
    const shell = browserOfferMessage({ full: false, withDeps: false }, true);
    expect(shell).toContain("~110MB");
    expect(shell).toContain("your Google Chrome");
    expect(shell).not.toContain("sudo");
    expect(browserOfferMessage({ full: false, withDeps: true }, false)).not.toContain("Chrome.");
  });
});

describe("installBrowser", () => {
  function runners(deps: number, browser: ChromiumInstallResult) {
    const ran: (readonly string[])[] = [];
    const run: InstallRunners = {
      inherited: async (argv) => {
        ran.push(argv);
        return deps;
      },
      browser: async (argv) => {
        ran.push(argv);
        return browser;
      },
    };
    return { ran, run };
  }
  const usable = { ok: true, missingSystemLibs: false };

  test("installs the libraries before the browser, then the build the plan names", async () => {
    const { ran, run } = runners(0, usable);
    expect(await installBrowser({ full: true, withDeps: true }, run)).toBe(true);
    expect(ran).toEqual([CHROMIUM_DEPS_INSTALL_ARGV, CHROMIUM_FULL_INSTALL_ARGV]);
  });

  test("still downloads when the libraries fail, since they may already be there", async () => {
    const { ran, run } = runners(1, usable);
    expect(await installBrowser({ full: false, withDeps: true }, run)).toBe(true);
    expect(ran).toEqual([CHROMIUM_DEPS_INSTALL_ARGV, CHROMIUM_INSTALL_ARGV]);
  });

  test("a browser that can't launch for missing libraries is not usable", async () => {
    const { run } = runners(0, { ok: false, missingSystemLibs: true });
    expect(await installBrowser({ full: false, withDeps: false }, run)).toBe(false);
  });
});
