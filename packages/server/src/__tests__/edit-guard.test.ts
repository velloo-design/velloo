import { describe, expect, test } from "bun:test";
import { editConflicts } from "../edit-guard.ts";

// An edit made against the version its author read goes through unless what it
// changes was changed by someone else since.

const node = (ref: string, props: Record<string, unknown> = {}, children: unknown[] = []) => ({
  $ref: ref,
  props,
  children,
});
const screen = (tree: unknown, name = "Login") =>
  JSON.stringify({ id: "login", name, tree }, null, 2);
const card = (title: string) => node("Card", {}, [node("Heading", { children: title })]);
const page = (a: string, b: string) => node("Box", {}, [card(a), card(b)]);

function check(base: string, head: string, next: string, path = "screens/login.json") {
  return editConflicts({
    base: new Map([[path, base]]),
    head: new Map([[path, head]]),
    changes: new Map([[path, next]]),
  });
}

describe("the edit guard", () => {
  test("nothing changed since it was read: the edit goes through", () => {
    const v = screen(page("A", "B"));
    expect(check(v, v, screen(page("A2", "B")))).toEqual([]);
  });

  test("someone changed a different node: both edits stand", () => {
    const base = screen(page("A", "B"));
    const head = screen(page("A", "B renamed")); // theirs: card 2's title
    const next = screen(page("A mine", "B renamed")); // mine: card 1's title, applied to head
    expect(check(base, head, next)).toEqual([]);
  });

  test("someone changed the same node: refused, naming it", () => {
    const base = screen(page("A", "B"));
    const head = screen(page("A theirs", "B"));
    const next = screen(page("A mine", "B"));
    expect(check(base, head, next)).toEqual([{ path: "screens/login.json", nodes: ["[0,0]"] }]);
  });

  test("someone added or removed nodes around mine: refused, since my paths were read before they moved", () => {
    const base = screen(page("A", "B"));
    const head = screen(node("Box", {}, [card("New"), card("A"), card("B")]));
    const next = screen(node("Box", {}, [card("New mine"), card("A"), card("B")]));
    expect(check(base, head, next)).toHaveLength(1);
  });

  test("I restructured a subtree someone edited inside: refused", () => {
    const base = screen(page("A", "B"));
    const head = screen(page("A theirs", "B"));
    const next = screen(node("Box", {}, [card("A theirs")]));
    expect(check(base, head, next)).toHaveLength(1);
  });

  test("a screen's own fields changed on both sides: refused", () => {
    const base = screen(page("A", "B"), "Login");
    const head = screen(page("A", "B"), "Sign in");
    const next = screen(page("A", "B"), "Log in");
    expect(check(base, head, next)).toEqual([{ path: "screens/login.json" }]);
  });

  test("other files compare whole", () => {
    const path = "boards/main.json";
    expect(check('{"frames":[1]}', '{"frames":[1]}', '{"frames":[2]}', path)).toEqual([]);
    expect(check('{"frames":[1]}', '{"frames":[3]}', '{"frames":[2]}', path)).toEqual([{ path }]);
  });

  test("a file someone deleted can't be edited, and a file I delete must be the one I read", () => {
    const base = screen(page("A", "B"));
    expect(
      editConflicts({
        base: new Map([["screens/login.json", base]]),
        head: new Map(),
        changes: new Map([["screens/login.json", screen(page("A2", "B"))]]),
      }),
    ).toHaveLength(1);
    expect(check(base, screen(page("A theirs", "B")), null as unknown as string)).toHaveLength(1);
  });
});
