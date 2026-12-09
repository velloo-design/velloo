import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";

/**
 * velloo-eval imports these from Velloo's source by path: its sketchbook and
 * flow seeders compute each task's prompt and validate each seed with Velloo's
 * own code, and its page score uses the renderer. A rename here leaves the
 * seeder unable to run, and nothing in this repo noticed: #244 replaced
 * `START_FROM_APP` with `startPrompt`, and the next eval pass found the import
 * resolving to `undefined` and every brief task's prompt failing to build.
 *
 * Renaming or removing one of these is fine, with a velloo-eval change to
 * match (`harness/src/seed-sketchbook.ts`, `seed-flow.ts`, `page-compare.ts`);
 * then update this list. velloo-eval's own `seed-sketchbook.test.ts` checks
 * the other direction, against Velloo's main branch.
 */
const SURFACE: Record<string, Record<string, "function" | "object" | "schema">> = {
  "packages/schema/src/index.ts": {
    ThemeSchema: "schema",
    LookSchema: "schema",
    SketchbookFileSchema: "schema",
    ScreenSchema: "schema",
    BoardSchema: "schema",
    flowEdgeProblem: "function",
  },
  "packages/schema/src/sketchbook.ts": { designDirections: "function" },
  "packages/server/src/agent/context.ts": { expandPrompt: "function" },
  "packages/server/src/design-folder.ts": { loadDesignFolder: "function" },
  "packages/server/src/sketchbook/build.ts": { buildSketchbook: "function" },
  "packages/cli/src/wizard/handoff.ts": { buildHandoffPrompt: "function" },
  "packages/canvas/src/sketchbook-steps.ts": { SKETCHBOOK_STEP_LABELS: "object" },
  "packages/canvas/src/components/Sketchbook/prompts.ts": {
    startPrompt: "function",
    proposeDirections: "function",
    designFromDirections: "function",
    reviseDirection: "function",
  },
  "packages/shadcn-snapshot/src/index.ts": { createProvider: "function" },
  "packages/renderer/src/index.ts": {
    captureUrlScreenshot: "function",
    diffPngs: "function",
    sideBySidePng: "function",
  },
};

const root = resolve(import.meta.dir, "..", "..");

describe("what velloo-eval imports from Velloo's source", () => {
  for (const [path, names] of Object.entries(SURFACE)) {
    test(`${path} still exports ${Object.keys(names).join(", ")}`, async () => {
      const mod = (await import(resolve(root, path))) as Record<string, unknown>;
      const wrong = Object.entries(names).flatMap(([name, kind]) => {
        const value = mod[name];
        const ok =
          kind === "function"
            ? typeof value === "function"
            : kind === "schema"
              ? typeof (value as { parse?: unknown } | undefined)?.parse === "function"
              : value !== null && typeof value === "object";
        return ok ? [] : [`${name} (${kind}, got ${typeof value})`];
      });
      expect(wrong).toEqual([]);
    });
  }

  test("the start line a sketchbook from the app sends, which the brief tasks quote", async () => {
    const { startPrompt } = (await import(
      resolve(root, "packages/canvas/src/components/Sketchbook/prompts.ts")
    )) as { startPrompt(subject: string, origin: string, goal: string): string };
    expect(startPrompt("page", "existing", "")).toBe("Start a Velloo sketchbook for this app.");
  });
});
