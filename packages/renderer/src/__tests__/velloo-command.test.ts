import { describe, expect, test } from "bun:test";
import { startedFromPackageRunner, vellooCommand } from "../velloo-command.ts";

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

  test("leaves npx unpinned when no version was registered", () => {
    expect(
      vellooCommand("login", { onPath: false, fromPackageRunner: false, version: undefined }),
    ).toBe("npx -y velloo login");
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
