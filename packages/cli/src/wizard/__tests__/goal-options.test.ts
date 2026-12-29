import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { goalOptions as hostGoalOptions } from "../../init-web/goals.ts";
import { findComponentsDir } from "../../scan/detect.ts";
import { discoverScanRoots } from "../../scan/discover.ts";
import { componentsDirFor } from "../components-dir.ts";
import { interactiveLibraryChoices, libraryForApp } from "../provider-registry.ts";

describe("start-menu goals", () => {
  test("a repo with UI code offers the host-reading goals plus the self-contained ones", () => {
    const values = hostGoalOptions(true).map((o) => o.value);
    expect(values).toEqual([
      "redesign-screen",
      "custom",
      "redesign-component",
      "capture-site",
      "sample",
      "setup",
    ]);
  });

  test("the brand / consistency check is gone until it's designed properly", () => {
    expect(hostGoalOptions(true).map((o) => o.value)).not.toContain("brand-check");
  });

  test("a repo with no UI code offers capture plus the starts that need no host app", () => {
    expect(hostGoalOptions(false).map((o) => o.value)).toEqual([
      "sketchbook",
      "capture-site",
      "sample",
      "blank",
    ]);
  });

  test("in an app, starting blank is the setup alone, so it is offered as that", () => {
    // Every start in an app runs the setup first; blank there would be a copy of it.
    expect(hostGoalOptions(true).map((o) => o.value)).not.toContain("blank");
    expect(hostGoalOptions(false).map((o) => o.value)).not.toContain("setup");
  });

  test("a new product starts in a sketchbook: it leads the no-host menu, so the init page picks it", () => {
    expect(hostGoalOptions(false)[0]?.value).toBe("sketchbook");
    // In an app a sketchbook is how a page is redesigned, picked after the page.
    expect(hostGoalOptions(true)[0]?.value).toBe("redesign-screen");
    expect(hostGoalOptions(true).map((o) => o.value)).not.toContain("sketchbook");
  });

  test("quit is gone — Ctrl+C cancels instead", () => {
    for (const hasHost of [true, false]) {
      expect(hostGoalOptions(hasHost).map((o) => o.value)).not.toContain("quit");
    }
  });

  test("every option carries a hint describing it", () => {
    for (const hasHost of [true, false]) {
      for (const option of hostGoalOptions(hasHost)) {
        expect(option.hint.length).toBeGreaterThan(0);
      }
    }
  });

  test("an empty directory reports no host app, so the menu narrows", async () => {
    const dir = await mkdtemp(join(tmpdir(), "velloo-empty-"));
    expect(await discoverScanRoots(dir)).toEqual([]);
    expect(hostGoalOptions((await discoverScanRoots(dir)).length > 0).map((o) => o.value)).toEqual([
      "sketchbook",
      "capture-site",
      "sample",
      "blank",
    ]);
  });

  test("the library list includes every supported provider in display order", () => {
    expect(interactiveLibraryChoices()).toEqual([
      {
        value: "shadcn-upstream",
        label: "shadcn",
        hint: "Real shadcn, Tailwind classes. Recommended.",
      },
      {
        value: "html",
        label: "HTML + htmx",
        hint: "Native HTML styled by your app's own CSS.",
      },
      {
        value: "antd",
        label: "Ant Design",
        hint: "Real antd v6, inline style objects.",
      },
      {
        value: "chakra",
        label: "Chakra UI",
        hint: "Real Chakra v3, css styling.",
      },
      {
        value: "mui",
        label: "Material UI",
        hint: "Real @mui/material, sx styling.",
      },
      {
        value: "none",
        label: "No library",
        hint: "Plain Box / Stack / Text primitives.",
      },
    ]);
  });

  test("no library hint promises to write components into the user's app", () => {
    for (const choice of interactiveLibraryChoices()) {
      expect(choice.hint).not.toMatch(/added to your app/i);
    }
  });

  test("a directory holding a React app reports a host app", async () => {
    const dir = await mkdtemp(join(tmpdir(), "velloo-app-"));
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({ name: "app", dependencies: { react: "^18.0.0" } }),
    );
    expect((await discoverScanRoots(dir)).length).toBeGreaterThan(0);
  });
});

describe("components directory detection", () => {
  test("an empty app root has none, so there's nothing to ask about", async () => {
    const dir = await mkdtemp(join(tmpdir(), "velloo-nocomp-"));
    expect(findComponentsDir(dir)).toBeUndefined();
  });

  test("a conventional layout answers the question without asking", async () => {
    const dir = await mkdtemp(join(tmpdir(), "velloo-comp-"));
    await mkdir(join(dir, "src/components/ui"), { recursive: true });
    expect(findComponentsDir(dir)).toBe("src/components/ui");
  });

  test("a rootless layout is found too", async () => {
    const dir = await mkdtemp(join(tmpdir(), "velloo-comp2-"));
    await mkdir(join(dir, "components/ui"), { recursive: true });
    expect(findComponentsDir(dir)).toBe("components/ui");
  });
});

describe("where the components are is found, never asked", () => {
  test("an app with none of the usual directories gets the conventional path", async () => {
    const dir = await mkdtemp(join(tmpdir(), "velloo-nocomp-"));
    expect(componentsDirFor(dir)).toBe("src/components/ui");
  });

  test("in a monorepo it is under the app that was scanned, not the root", async () => {
    const dir = await mkdtemp(join(tmpdir(), "velloo-mono-"));
    await mkdir(join(dir, "apps/web/components/ui"), { recursive: true });
    expect(componentsDirFor(dir, join(dir, "apps/web"))).toBe("apps/web/components/ui");
  });

  test("a second design in the repo keeps the first one's answer", async () => {
    const dir = await mkdtemp(join(tmpdir(), "velloo-second-"));
    await mkdir(join(dir, "components/ui"), { recursive: true });
    expect(componentsDirFor(dir, dir, "src/ui")).toBe("src/ui");
  });
});

describe("the library a design for an app is built on", () => {
  const none = { shadcn: false, tailwindMajor: 4 as const };

  test("an app with no UI library is a no-library design, not a shadcn one", () => {
    const adopted = libraryForApp(none);
    expect(adopted.library).toBe("none");
    expect(adopted.note).toContain("the setup step finds the components your app has");
  });

  test("the framework the app uses still claims it", () => {
    expect(libraryForApp({ ...none, shadcn: true, uiLibrary: "shadcn" }).library).toBe(
      "shadcn-upstream",
    );
    expect(libraryForApp({ ...none, uiLibrary: "mui" }).library).toBe("mui");
    expect(libraryForApp({ ...none, unsupportedUi: "Mantine" }).note).toContain("Mantine");
  });
});
