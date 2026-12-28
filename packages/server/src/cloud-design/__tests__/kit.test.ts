import { describe, expect, test } from "bun:test";
import { bundleFailures, CLOUD_KIT_BUNDLE_LIMIT_BYTES } from "../kit.ts";

// What stops cloud setup, and what it says to do about it.
describe("palette bundle failures", () => {
  const path = "bundles/default.js";

  test("a bundle that built and fits uploads", () => {
    expect(bundleFailures(path, { usable: true, errors: [], code: "export {}" })).toEqual([]);
  });

  test("a build failure names the file and the fix", () => {
    const out = bundleFailures(path, {
      usable: false,
      errors: [{ importPath: "@/components/ui/chart", message: "Unexpected token" }],
      code: "",
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.file).toBe("@/components/ui/chart");
    expect(out[0]?.message).toContain("didn't build for the browser");
    expect(out[0]?.fix).toContain("hostApp.components.exclude");
  });

  test("importing a server-only module stops setup even when the rest built", () => {
    const out = bundleFailures(path, {
      usable: true,
      errors: [{ importPath: "@/lib/db", message: 'Could not resolve: "node:fs"' }],
      code: "export {}",
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.file).toBe("@/lib/db");
    expect(out[0]?.message).toContain("only runs on a server");
  });

  test("a bundle over the size limit names its own file", () => {
    const out = bundleFailures(path, {
      usable: true,
      errors: [],
      code: "x".repeat(CLOUD_KIT_BUNDLE_LIMIT_BYTES + 1),
    });
    expect(out.map((f) => f.file)).toEqual([path]);
    expect(out[0]?.message).toContain("over the 10 MB limit");
  });

  test("an ordinary resolve error isn't mistaken for server code", () => {
    const out = bundleFailures(path, {
      usable: false,
      errors: [{ message: 'Could not resolve: "framer-motion"' }],
      code: "",
    });
    expect(out[0]?.message).toContain("didn't build for the browser");
  });
});
