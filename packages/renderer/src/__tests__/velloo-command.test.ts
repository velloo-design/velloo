import { describe, expect, test } from "bun:test";
import {
  pinnableVersion,
  shellArg,
  startedFromPackageRunner,
  vellooCommand,
} from "../velloo-command.ts";

describe("vellooCommand", () => {
  test("names the installed CLI when there is one", () => {
    expect(
      vellooCommand("browser install", {
        onPath: true,
        fromPackageRunner: false,
        version: "0.11.0",
      }),
    ).toBe("velloo browser install");
  });

  test("pins npx to this version for a plugin install with nothing on PATH", () => {
    expect(
      vellooCommand("browser install", {
        onPath: false,
        fromPackageRunner: true,
        version: "0.11.0",
      }),
    ).toBe("npx -y velloo@0.11.0 browser install");
  });

  test("stays on npx when a global velloo exists beside the plugin's own", () => {
    // The global may be another version, with another playwright pin: its
    // `browser install` would fetch a Chromium this process won't launch.
    expect(
      vellooCommand("login", { onPath: true, fromPackageRunner: true, version: "0.11.0" }),
    ).toBe("npx -y velloo@0.11.0 login");
  });

  test("leaves npx unpinned when a package-runner copy has no version to pin", () => {
    expect(
      vellooCommand("login", { onPath: false, fromPackageRunner: true, version: undefined }),
    ).toBe("npx -y velloo login");
  });

  test("a source or local build off PATH is named bare, never pinned to an unpublished version", () => {
    expect(
      vellooCommand("upgrade", { onPath: false, fromPackageRunner: false, version: undefined }),
    ).toBe("velloo upgrade");
  });
});

describe("pinnableVersion", () => {
  test("a release, or a dev-channel prerelease, pins to itself", () => {
    expect(pinnableVersion("0.11.0")).toBe("0.11.0");
    expect(pinnableVersion("0.12.0-dev.3 (abc1234 · 2026-12-11)")).toBe("0.12.0-dev.3");
  });

  test("a from-source run or a local-channel build has nothing on npm to pin to", () => {
    expect(pinnableVersion("0.0.0")).toBeUndefined();
    expect(pinnableVersion("0.1.0 (abc1234-dirty · 2026-12-11)")).toBeUndefined();
    expect(pinnableVersion("garbage")).toBeUndefined();
  });
});

describe("startedFromPackageRunner", () => {
  test("recognises npx's and bunx's caches", () => {
    expect(
      startedFromPackageRunner(["/Users/a/.npm/_npx/0c9f1e7d2a/node_modules/velloo/dist/cli.js"]),
    ).toBe(true);
    expect(
      startedFromPackageRunner(["/private/tmp/bunx-501-velloo@0.11.0/node_modules/velloo/bun"]),
    ).toBe(true);
    expect(
      startedFromPackageRunner([
        "C:\\Users\\a\\AppData\\Local\\npm-cache\\_npx\\0c9f1e7d2a\\node_modules\\velloo\\dist\\cli.js",
      ]),
    ).toBe(true);
    expect(
      startedFromPackageRunner([
        "C:/Users/a/AppData/Local/npm-cache/_npx/0c9f/node_modules/velloo/dist/cli.js",
      ]),
    ).toBe(true);
  });

  test("a global install is not a package-runner copy", () => {
    expect(
      startedFromPackageRunner([
        "/opt/homebrew/lib/node_modules/velloo/dist/cli.js",
        "/Users/a/.velloo/bin/velloo",
      ]),
    ).toBe(false);
  });
});

describe("shellArg", () => {
  test("leaves a plain path unquoted", () => {
    expect(shellArg("/Users/a/web-app_1/.design", "linux")).toBe("/Users/a/web-app_1/.design");
  });

  test("quotes a path with a space", () => {
    expect(shellArg("/Users/a/My Designs/web", "linux")).toBe("'/Users/a/My Designs/web'");
  });

  test("escapes an embedded single quote", () => {
    expect(shellArg("/Users/a/Bob's designs", "linux")).toBe("'/Users/a/Bob'\\''s designs'");
  });

  test("quotes shell metacharacters and the empty string", () => {
    expect(shellArg("/tmp/a$(id)&b", "linux")).toBe("'/tmp/a$(id)&b'");
    expect(shellArg("", "linux")).toBe("''");
  });

  test("leaves a plain Windows path unquoted", () => {
    expect(shellArg("C:\\Users\\a\\web", "win32")).toBe("C:\\Users\\a\\web");
  });

  test("double-quotes Windows paths with spaces or shell metacharacters", () => {
    expect(shellArg("C:\\My Designs\\web", "win32")).toBe('"C:\\My Designs\\web"');
    expect(shellArg("C:\\R&D\\web", "win32")).toBe('"C:\\R&D\\web"');
  });

  test("preserves trailing backslashes in a quoted Windows path", () => {
    expect(shellArg("C:\\My Designs\\", "win32")).toBe('"C:\\My Designs\\\\"');
    expect(shellArg("C:\\My Designs\\\\", "win32")).toBe('"C:\\My Designs\\\\\\\\"');
  });
});
