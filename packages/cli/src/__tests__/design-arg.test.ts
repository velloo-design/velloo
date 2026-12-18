import { describe, expect, test } from "bun:test";
import { shellArg } from "@velloo/renderer/velloo-command";
import { formatDesignArg } from "../connect/design-arg.ts";

describe("formatDesignArg", () => {
  test("quotes a design argument with a space", () => {
    expect(formatDesignArg("My Designs/web")).toBe(` ${shellArg("My Designs/web")}`);
  });

  test("leaves a plain design name unquoted", () => {
    expect(formatDesignArg("web")).toBe(" web");
  });

  test("omits the argument when no design is given", () => {
    expect(formatDesignArg(undefined)).toBe("");
  });
});
