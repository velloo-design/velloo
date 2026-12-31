import { describe, expect, test } from "bun:test";
import type { MutationError, ThemeError } from "@velloo/protocol";
import { type ApiError, describeApiError, isSignInRequired } from "../api/errors.ts";
import { toApiError } from "../api/http.ts";

/**
 * The canvas renders the server's typed failures. It used to read a `message`
 * field that 23 of the 28 `MutationError` variants do not have, so most
 * failures reached the user as "mutate/add_node: 404". These assert the
 * variants that carry no `message` still produce a real sentence, and that the
 * detail the server took the trouble to compute actually reaches the toast.
 */

const MUTATION_SAMPLES: MutationError[] = [
  { kind: "ScreenNotFound", screenId: "landing" },
  { kind: "BoardNotFound", boardId: "main" },
  { kind: "FrameNotFound", boardId: "main", frameId: "f1" },
  { kind: "BoardGroupNotFound", groupId: "g1" },
  { kind: "BoardArchived", boardId: "main", hint: "Ask the person to unarchive it." },
  { kind: "UnknownComponent", ref: "Buton", suggestions: ["Button", "Badge"] },
  { kind: "InvalidPath", reason: "path [0,9] does not resolve" },
  { kind: "InvalidMove", reason: "cannot move a node into itself" },
  { kind: "LastScreen", screenId: "landing" },
  { kind: "ScreenIdConflict", screenId: "landing" },
  { kind: "ScreenIdExhausted", base: "landing" },
  { kind: "BoardIdConflict", boardId: "main" },
  { kind: "BoardIdExhausted", base: "main" },
  { kind: "FrameIdConflict", boardId: "main", frameId: "f1" },
  { kind: "BadRequest", message: "Request body failed validation." },
  { kind: "SnippetNotFound", snippetId: "hero" },
  { kind: "SnippetParamMismatch", snippetId: "hero", reason: "missing required param `title`" },
  { kind: "SnippetCycle", snippetId: "hero", viaPath: ["hero", "cta"] },
  { kind: "SnippetInUse", snippetId: "hero", screenIds: ["landing"], snippetIds: ["shell"] },
  { kind: "SnippetIdConflict", snippetId: "hero" },
  { kind: "IdNotFound", screenId: "landing", id: "cta" },
  { kind: "IdConflict", screenId: "landing", id: "cta", paths: [[0], [1]] },
  { kind: "AnnotationConflict", screenId: "landing", locator: [0], existingId: "a1" },
  { kind: "AnnotationNotFound", screenId: "landing", annotationId: "a1" },
  { kind: "CanvasNoteNotFound", noteId: "n1" },
  { kind: "ExtensionIdConflict", extensionId: "chart", message: "Extension exists." },
  { kind: "ExtensionNotFound", extensionId: "chart", message: "No such extension." },
  { kind: "ExtensionInUse", extensionId: "chart", message: "Still referenced.", references: [] },
  { kind: "InvalidExtensionProp", extensionId: "chart", message: "Bad prop.", prop: "series" },
  {
    kind: "ShadowedComponent",
    nodes: [{ at: "root", ref: "Text", appComponent: "Mantine.Text", props: ["size"] }],
    message: "Text takes no size.",
    hint: "Write <Mantine.Text>.",
  },
];

const THEME_SAMPLES: ThemeError[] = [
  { kind: "InvalidColor", reason: "not a color" },
  { kind: "InvalidThemePath", reason: "unknown token path" },
  { kind: "UnknownPreset", presetName: "midnight" },
  { kind: "BadRequest", message: "Request body failed validation." },
  {
    kind: "BulkTokensInvalid",
    applied: ["colors.primary"],
    failed: [{ path: "colors.accent", reason: "not a color" }],
  },
];

describe("describeApiError", () => {
  test("every MutationError variant renders a non-empty sentence", () => {
    for (const error of MUTATION_SAMPLES) {
      const message = describeApiError(error);
      expect(message.length, `${error.kind} rendered empty`).toBeGreaterThan(0);
      expect(message, `${error.kind} fell through to the generic message`).not.toBe(
        "The change could not be applied.",
      );
    }
  });

  test("every ThemeError variant renders a non-empty sentence", () => {
    for (const error of THEME_SAMPLES) {
      expect(describeApiError(error).length).toBeGreaterThan(0);
    }
  });

  test("the sample list covers the whole MutationError union", () => {
    // Guards against a variant being added to the protocol and silently going
    // untested here — `describeApiError`'s own `never` guard covers the render.
    const kinds = new Set(MUTATION_SAMPLES.map((e) => e.kind));
    expect(kinds.size).toBe(MUTATION_SAMPLES.length);
    expect(kinds.size).toBe(30);
  });

  test("UnknownComponent surfaces the server's suggestions", () => {
    const message = describeApiError({
      kind: "UnknownComponent",
      ref: "Buton",
      suggestions: ["Button", "Badge"],
    });
    expect(message).toContain("Buton");
    expect(message).toContain("Button");
    expect(message).toContain("Badge");
  });

  test("a hint is appended when the server sent one", () => {
    const withHint: ApiError = {
      kind: "ScreenIdConflict",
      screenId: "landing",
      hint: "Build into it instead.",
    };
    expect(describeApiError(withHint)).toContain("Build into it instead.");
  });

  test("BulkTokensInvalid says nothing was saved", () => {
    const message = describeApiError({
      kind: "BulkTokensInvalid",
      applied: [],
      failed: [{ path: "colors.accent", reason: "not a color" }],
    });
    expect(message).toContain("colors.accent");
    expect(message).toContain("Nothing was saved.");
  });
});

/**
 * Cloud-backed routes (asset generation) re-serve a `CloudError` kind with the
 * sentence already written for it. They used to send `{ code, message }`, which
 * the client's `kind` check dropped on the floor — so "sign in again", "top up
 * credits" and "retry" all arrived as "/api/assets/generate: <status>".
 */
describe("failures a cloud-backed route re-serves", () => {
  test("the sentence written at the source reaches the user unchanged", () => {
    const failures: ApiError[] = [
      { kind: "LoggedOut", message: "velloo-cloud rejected the stored credential." },
      { kind: "HttpFailure", message: "Top up credits before retrying." },
      { kind: "Unreachable", message: "cannot reach the cloud. Nothing was charged." },
      { kind: "AssetInUse", message: "hero.png is used on 2 screens." },
    ];
    for (const failure of failures) {
      expect(describeApiError(failure)).toBe((failure as { message: string }).message);
    }
  });

  test("only a LoggedOut asks the canvas for a sign-in", () => {
    const withPayload = (payload: ApiError): Error =>
      Object.assign(new Error(describeApiError(payload)), { payload });

    expect(isSignInRequired(withPayload({ kind: "LoggedOut", message: "session ended" }))).toBe(
      true,
    );
    expect(isSignInRequired(withPayload({ kind: "HttpFailure", message: "out of credits" }))).toBe(
      false,
    );
    expect(isSignInRequired(withPayload({ kind: "ScreenNotFound", screenId: "landing" }))).toBe(
      false,
    );
    // A bare network Error carries no payload and must not open a dialog.
    expect(isSignInRequired(new Error("Failed to fetch"))).toBe(false);
    expect(isSignInRequired("not an error")).toBe(false);
  });
});

describe("an Agent tab failure", () => {
  test("an unexpected one shows the daemon's sentence, not a status code", async () => {
    const res = Response.json(
      {
        error: {
          kind: "BadRequest",
          code: "internal",
          message: "Something went wrong in the Agent tab: the history file is locked",
        },
      },
      { status: 500 },
    );
    const err = await toApiError(res, "/api/agent/history");
    expect(err.message).toBe("Something went wrong in the Agent tab: the history file is locked");
  });
});

describe("a failure the server answers with a plain sentence", () => {
  test("shows the sentence, and falls back to the status only without one", async () => {
    const shown = async (error: unknown) =>
      (await toApiError(Response.json({ error }, { status: 400 }), "/api/publish")).message;
    expect(await shown("password must be at least 3 characters")).toBe(
      "password must be at least 3 characters",
    );
    expect(await shown("")).toBe("/api/publish: 400");
    expect(await shown(undefined)).toBe("/api/publish: 400");
  });
});
