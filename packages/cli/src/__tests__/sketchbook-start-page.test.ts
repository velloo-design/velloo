import { expect, test } from "bun:test";
import { sketchbookStartPage } from "../commands/init/create.ts";
import type { WizardAnswers } from "../wizard/answers.ts";

const answers = (more: Partial<WizardAnswers>) =>
  ({ initialContent: "sketchbook", ...more }) as WizardAnswers;

test("a capture start's sketchbook knows the URL until the page is captured", () => {
  expect(sketchbookStartPage(answers({ captureUrl: "http://localhost:3000/pricing" }))).toEqual({
    label: "http://localhost:3000/pricing",
    captureUrl: "http://localhost:3000/pricing",
  });
});

test("a picked page wins, and with neither the agent asks", () => {
  const page = { label: "/pricing", route: "/pricing" };
  expect(sketchbookStartPage(answers({ sketchbookPage: page, captureUrl: "http://x/" }))).toBe(
    page,
  );
  expect(sketchbookStartPage(answers({}))).toBeNull();
});
