import { afterEach, expect, test } from "bun:test";
import { loadDesignFolder } from "../../design-folder.ts";
import { type TestContext, testContext } from "../../testing/design-folder.ts";
import { createMutateRouter } from "../mutate.ts";

let t: TestContext | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

const post = (ctx: TestContext["ctx"], body: unknown) =>
  createMutateRouter(() => ctx).fetch(
    new Request("http://localhost/update_screen", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

/** The canvas renames a screen from its frame menu through this route. */
test("POST /update_screen renames the screen and keeps its id", async () => {
  t = await testContext({ screens: { home: true } });
  const res = await post(t.ctx, { screenId: "home", patch: { name: "Checkout" } });
  expect(res.status).toBe(200);
  expect((await loadDesignFolder(t.root)).screens.get("home")?.name).toBe("Checkout");
  expect(t.events).toContainEqual({ type: "screen-changed", screenId: "home" });
});

test("POST /update_screen refuses an empty name", async () => {
  t = await testContext({ screens: { home: true } });
  const res = await post(t.ctx, { screenId: "home", patch: { name: "" } });
  expect(res.status).toBe(400);
});
