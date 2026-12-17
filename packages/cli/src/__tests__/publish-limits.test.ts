import { afterEach, expect, test } from "bun:test";
import { fetchPublishLimits } from "../cloud.ts";
import { jsonNodeCount, overLimits } from "../publish/core.ts";

/**
 * What one publish may hold is the cloud's to say, on the caller's plan: the
 * CLI holds no number of its own. A bundle that won't fit has to say so, and
 * which part is too big, before it is sent rather than after.
 */

let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => {
  await server?.stop(true);
  server = undefined;
});

function cloud(answer: (req: Request) => Response): string {
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: answer });
  return `http://127.0.0.1:${server.port}`;
}

test("the limits are the cloud's, read with the caller's token", async () => {
  let auth: string | null = null;
  const url = cloud((req) => {
    auth = req.headers.get("authorization");
    return Response.json({ maxFiles: 2000, maxPublishBytes: 200 * 1024 * 1024, extra: true });
  });
  expect(await fetchPublishLimits(url, "tok")).toEqual({
    maxFiles: 2000,
    maxPublishBytes: 200 * 1024 * 1024,
  });
  expect(auth as string | null).toBe("Bearer tok");
});

test("the limits asked for are those of the team the publish goes to", async () => {
  let asked = "";
  const url = cloud((req) => {
    asked = new URL(req.url).search;
    return Response.json({});
  });
  await fetchPublishLimits(url, "tok", "8f6b7c1e-0000-4000-8000-000000000000");
  expect(asked).toBe("?team=8f6b7c1e-0000-4000-8000-000000000000");
});

test("a cloud that states none leaves every check to its own upload", async () => {
  const url = cloud(() => new Response("not found", { status: 404 }));
  expect(await fetchPublishLimits(url, "tok")).toEqual({});
  expect(
    overLimits(
      {},
      { files: 10_000, storedAsIsBytes: 1e12, designNodes: 1e9, frozenFiles: 0, previews: 0 },
    ),
  ).toBeNull();
});

test("a bundle over a stated limit says which, and what it is made of", () => {
  const bundle = {
    files: 945,
    storedAsIsBytes: 30e6,
    designNodes: 90_000,
    frozenFiles: 810,
    previews: 120,
  };
  const files = overLimits({ maxFiles: 500 }, bundle);
  expect(files).toContain("945 files");
  expect(files).toContain("810 pages and stylesheets");
  expect(files).toContain("120 previews");
  expect(files).toContain("at most 500");

  expect(overLimits({ maxPublishBytes: 20 * 1024 * 1024 }, bundle)).toContain("over your plan's");
  expect(overLimits({ maxJsonNodes: 80_000 }, bundle)).toContain("design.json holds 90000 values");
  expect(
    overLimits({ maxFiles: 1000, maxPublishBytes: 200e6, maxJsonNodes: 100_000 }, bundle),
  ).toBeNull();
});

test("values are counted as the cloud counts them: every value, containers included", () => {
  expect(jsonNodeCount({})).toBe(1);
  expect(jsonNodeCount({ a: 1, b: [1, 2] })).toBe(5);
  expect(jsonNodeCount([{ x: null }])).toBe(3);
  // An undefined field is not in the JSON the cloud reads.
  expect(jsonNodeCount({ a: 1, b: undefined })).toBe(jsonNodeCount(JSON.parse('{"a":1}')));
});
