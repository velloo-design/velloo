import { expect, test } from "bun:test";
import { renderSlotsFor } from "../browser-pool.ts";

test("renders at once scale with the machine: half its cores, from 3 to 12", () => {
  expect(renderSlotsFor(2)).toBe(3);
  expect(renderSlotsFor(8)).toBe(4);
  expect(renderSlotsFor(18)).toBe(9);
  expect(renderSlotsFor(64)).toBe(12);
});
