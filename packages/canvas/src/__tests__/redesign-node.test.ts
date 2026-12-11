import { beforeEach, expect, test } from "bun:test";
import { nodeStart } from "../components/Sketchbook/redesign-node.ts";
import { useCanvas } from "../store.ts";

beforeEach(() => {
  useCanvas.setState({
    design: { screens: [{ id: "pricing", name: "Pricing" }] } as never,
    screens: { pricing: { route: "/pricing" } } as never,
  });
});

const page = { label: "Pricing", screenId: "pricing", route: "/pricing" };

test("the root of a screen is the page, not a component", () => {
  expect(nodeStart({ screenId: "pricing", path: "" }, { $ref: "Box" })).toEqual({
    kind: "page",
    page,
  });
});

test("a component is named by its ref and id, on its page", () => {
  expect(
    nodeStart({ screenId: "pricing", path: "0.2" }, { $ref: "Card", $id: "plan-pro" } as never),
  ).toEqual({ kind: "component", page, component: "Card “plan-pro”" });
});

test("an app's own component is named by its export", () => {
  expect(
    nodeStart({ screenId: "pricing", path: "1" }, {
      $ref: "PlanCard",
      $repo: { importPath: "@/components/plan-card", exportName: "PlanCard" },
    } as never),
  ).toEqual({ kind: "component", page, component: "PlanCard" });
});
