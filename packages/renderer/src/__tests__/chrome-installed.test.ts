import { describe, expect, test } from "bun:test";
import { chromeCandidates, chromeInstalled } from "../browser-install.ts";

describe("chromeInstalled", () => {
  test("looks where Playwright's chrome channel launches from on each platform", () => {
    expect(chromeCandidates("darwin", {})).toEqual([
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ]);
    expect(chromeCandidates("linux", {})).toEqual(["/opt/google/chrome/chrome"]);
    expect(
      chromeCandidates("win32", {
        LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
        PROGRAMFILES: "C:\\Program Files",
      }),
    ).toEqual([
      "C:\\Users\\me\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    ]);
  });

  test("is true only when one of those files exists", () => {
    expect(chromeInstalled("linux", {}, (p) => p === "/opt/google/chrome/chrome")).toBe(true);
    expect(chromeInstalled("linux", {}, () => false)).toBe(false);
    expect(chromeInstalled("freebsd", {}, () => true)).toBe(false);
  });
});
