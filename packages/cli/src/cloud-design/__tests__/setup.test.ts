import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloudDesignTermsStatus } from "@velloo/protocol/cloud-design";
import { type CloudSetupPlan, describeCloudSetupError, runCloudSetup } from "../setup.ts";

// The consent half of cloud setup, against a stub cloud: nothing is created
// until the terms in force are accepted, by someone allowed to accept them.
const calls: { path: string; body: unknown }[] = [];
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    const body = req.method === "GET" ? null : await req.json();
    calls.push({ path: url.pathname, body });
    if (url.pathname === "/v1/cloud-design/terms/accept") {
      return Response.json({ ...terms(true), current: true });
    }
    if (url.pathname === "/v1/cloud-designs") {
      return Response.json(
        {
          created: true,
          design: {
            id: "d1",
            name: "Checkout",
            folderId: "f1",
            organizationId: "o1",
            teamId: null,
            createdAt: "2026-10-27T00:00:00.000Z",
            createdBy: "a1",
            headVersionId: null,
            kitId: null,
            baseCommitSha: null,
            url: "https://velloo.ai/designs/d1",
          },
        },
        { status: 201 },
      );
    }
    if (url.pathname.endsWith("/objects/missing")) return Response.json({ missing: [] });
    if (url.pathname.endsWith("/kit")) return Response.json({ kitId: "k1", changed: true });
    if (url.pathname.endsWith("/setup-version")) {
      return Response.json({ versionId: "v1", changed: true, kept: false });
    }
    return new Response("not found", { status: 404 });
  },
});
afterAll(() => server.stop(true));
const cloud = { url: `http://localhost:${server.port}`, token: "vlk_test" };

function terms(current: boolean, canAccept = true): CloudDesignTermsStatus {
  return {
    version: "2026-10-27",
    url: "https://velloo.design/terms/#cloud-design",
    organizationId: "11111111-1111-4111-8111-111111111111",
    organizationName: "Acme",
    accepted: null,
    current,
    canAccept,
  };
}

const plan = (t: CloudDesignTermsStatus): CloudSetupPlan => ({
  root: "/tmp/not-written",
  name: "Checkout",
  folderId: "f1",
  manifest: { entries: [], totalBytes: 0, skipped: [], neverUploaded: [], problems: [] },
  terms: t,
  base: { commitSha: null, repo: null, folder: null },
  kit: { format: 1, files: [], libraries: {}, problems: [], failures: [] },
  design: { files: [], skipped: [] },
});

describe("cloud setup consent", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  test("terms nobody accepted stop setup before anything is sent", async () => {
    const out = await runCloudSetup(plan(terms(false)), cloud, { acceptTerms: false });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error.kind).toBe("TermsNotConfirmed");
      expect(describeCloudSetupError(out.error)).toContain("version 2026-10-27");
    }
    expect(calls).toEqual([]);
  });

  test("someone who can't accept for the organization is told who can", async () => {
    const out = await runCloudSetup(plan(terms(false, false)), cloud, { acceptTerms: true });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error.kind).toBe("TermsNotAccepted");
      expect(describeCloudSetupError(out.error)).toContain("owner or an admin");
    }
    expect(calls).toEqual([]);
  });

  test("accepting records the version shown, then sets the design up against it", async () => {
    const out = await runCloudSetup(plan(terms(false)), cloud, {
      acceptTerms: true,
      fidelity: false,
    });
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.value.acceptedTerms).toBe("2026-10-27");
    // No files in this plan, so nothing to ask about or send: the kit and the
    // folder are still named, against the terms version shown.
    expect(calls.map((c) => c.path)).toEqual([
      "/v1/cloud-design/terms/accept",
      "/v1/cloud-designs",
      "/v1/cloud-designs/d1/kit",
      "/v1/cloud-designs/d1/setup-version",
    ]);
    expect(calls.at(-1)?.body).toMatchObject({ termsVersion: "2026-10-27" });
    expect(calls[0]?.body).toMatchObject({ version: "2026-10-27" });
    expect(calls[1]?.body).toMatchObject({ folderId: "f1", termsVersion: "2026-10-27" });
  });

  test("an organization that already accepted goes straight to setup", async () => {
    const out = await runCloudSetup(plan(terms(true)), cloud, {
      acceptTerms: false,
      fidelity: false,
    });
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.value.acceptedTerms).toBeNull();
    expect(calls[0]?.path).toBe("/v1/cloud-designs");
  });

  test("a kit that failed to build stops setup before anything is sent", async () => {
    const failing = plan(terms(true));
    failing.kit.failures.push({
      file: "@/lib/db",
      message: "imports a module that only runs on a server",
      fix: "Move it.",
    });
    const out = await runCloudSetup(failing, cloud, { acceptTerms: false });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error.kind).toBe("KitFailed");
      expect(describeCloudSetupError(out.error)).toContain("@/lib/db");
    }
    expect(calls).toEqual([]);
  });
});

describe("the first cloud setup of a design that was never published", () => {
  let root: string;
  const config = () => join(root, ".design", "config.json");
  beforeEach(async () => {
    calls.length = 0;
    root = await mkdtemp(join(tmpdir(), "velloo-setup-"));
    await mkdir(join(root, ".design"));
    await writeFile(config(), '{"name":"Checkout"}\n');
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  const unpublished = async (): Promise<CloudSetupPlan> => ({
    ...plan(terms(true)),
    root,
    folderId: undefined,
    design: {
      files: [{ path: ".design/config.json", bytes: (await stat(config())).size, kind: "design" }],
      skipped: [],
    },
  });
  const run = (p: CloudSetupPlan) =>
    runCloudSetup(p, cloud, { acceptTerms: false, fidelity: false });

  test("gives the folder an id and uploads the file it wrote it to", async () => {
    const reviewed = await unpublished();
    const out = await run(reviewed);
    expect(out.ok ? "" : describeCloudSetupError(out.error)).toBe("");
    const { folderId } = JSON.parse(await readFile(config(), "utf8"));
    const created = () => calls.filter((c) => c.path === "/v1/cloud-designs").map((c) => c.body);
    expect(created()).toMatchObject([{ folderId }]);
    // Trying again finds the same design.
    expect((await run(reviewed)).ok).toBe(true);
    expect(created()).toMatchObject([{ folderId }, { folderId }]);
  });

  test("still stops when the file was edited after the review", async () => {
    const reviewed = await unpublished();
    await writeFile(config(), '{"name":"Checkout, edited"}\n');
    const out = await run(reviewed);
    expect(out).toMatchObject({ ok: false, error: { kind: "ChangedSinceReview" } });
    expect(calls).toEqual([]);
  });
});
