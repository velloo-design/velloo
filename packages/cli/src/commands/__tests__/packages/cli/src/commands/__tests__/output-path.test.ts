import { describe, expect, test } from "bun:test";
import { isBareFormat } from "../output-path.ts";

const RENDER = ["html", "png"] as const;
const EXPORT = ["png", "pdf", "html"] as const;

describe("isBareFormat", () => {
  test("reports a bare format so the command can ask for a path", () => {
    expect(isBareFormat("png", RENDER)).toBe("png");
    expect(isBareFormat("html", RENDER)).toBe("html");
  });

  test("ignores case, because the extension check does too", () => {
    expect(isBareFormat("PNG", RENDER)).toBe("png");
    expect(isBareFormat("Html", EXPORT)).toBe("html");
  });

  test("leaves a real file path alone", () => {
    expect(isBareFormat("./index.png", RENDER)).toBeUndefined();
    expect(isBareFormat("index.html", RENDER)).toBeUndefined();
    expect(isBareFormat("/tmp/shot.png", EXPORT)).toBeUndefined();
  });

  test("leaves a nameless path to the extension check that already explains itself", () => {
    expect(isBareFormat("index", RENDER)).toBeUndefined();
  });

  test("only reports formats the command accepts", () => {
    expect(isBareFormat("pdf", RENDER)).toBeUndefined();
    expect(isBareFormat("pdf", EXPORT)).toBe("pdf");
  });
});
