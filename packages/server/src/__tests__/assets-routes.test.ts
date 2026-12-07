import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetPathFromSrc } from "@velloo/schema";
import { createProvider as createShadcnProvider } from "@velloo/shadcn-snapshot";
import { createApp } from "../app.ts";
import {
  assetReferences,
  deleteGeneratedAsset,
  readAssetsFile,
  recordGeneratedAssets,
} from "../assets-store.ts";
import { type DesignFolder, loadDesignFolder } from "../design-folder.ts";
import { serveNonApi } from "../index.ts";
import { CanvasBundler } from "../live/canvas-bundler.ts";
import { LiveBundler, liveExtensions } from "../live/component-bundler.ts";
import type { MutationContext } from "../mutations/index.ts";
import { TailwindJit } from "../styles/tailwind-jit.ts";
import { designConfig, designTheme } from "../testing/design-folder.ts";

/**
 * Generated-asset provenance: the store behind the canvas's image panel.
 * Covers the two properties the panel depends on — a record survives the
 * round trip intact, and a folder with no (or a corrupt) assets.json degrades
 * to "nothing was generated" rather than failing.
 */

const provider = createShadcnProvider();

const sampleConfig = designConfig();

const sampleTheme = designTheme();

const record = {
  prompt: "a stylized ceramic teapot on a warm cream background",
  intent: "illustration",
  aspect: "1:1",
  width: 1024,
  height: 1024,
  generatedAt: "2026-08-22T14:00:00.000Z",
};

let tmp: string;
let folder: DesignFolder;
/** A daemon with no velloo-cloud connection at all. */
let app: ReturnType<typeof createApp>;
/** A signed-in daemon whose cloud is unreachable — port 1 always refuses. */
let appOffline: ReturnType<typeof createApp>;

beforeEach(async () => {
  tmp = join(tmpdir(), `velloo-assets-routes-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(join(tmp, ".design"), { recursive: true });
  await mkdir(join(tmp, "theme"), { recursive: true });
  await mkdir(join(tmp, "screens"), { recursive: true });
  await writeFile(join(tmp, ".design/config.json"), JSON.stringify(sampleConfig), "utf8");
  await writeFile(join(tmp, "theme/default.json"), JSON.stringify(sampleTheme), "utf8");
  folder = await loadDesignFolder(tmp);
  const jit = new TailwindJit(provider, join(folder.root, "screens"));
  const bundler = new LiveBundler(
    folder.root,
    () => folder.config,
    () => liveExtensions(folder.config.extensions),
  );
  const canvasBundler = new CanvasBundler(
    folder.root,
    () => folder.config.hostApp,
    () => undefined,
  );
  const ctx: MutationContext = {
    folder,
    providers: { default: provider },
    defaultProvider: provider,
    broadcast: () => undefined,
  };
  app = createApp(() => ctx, jit, bundler, canvasBundler);
  appOffline = createApp(() => ctx, jit, bundler, canvasBundler, undefined, undefined, {
    url: "http://127.0.0.1:1",
    token: "vlk_test",
  });
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const get = (path: string) => app.fetch(new Request(`http://localhost${path}`));

describe("assets store", () => {
  test("a folder that has never generated reports nothing, rather than failing", async () => {
    expect(await readAssetsFile(tmp)).toEqual({ version: 1, generated: {} });
  });

  test("a record survives the write/read round trip whole", async () => {
    await recordGeneratedAssets(tmp, { "assets/a.png": record });
    expect((await readAssetsFile(tmp)).generated["assets/a.png"]).toEqual(record);
  });

  test("recording merges rather than replacing", async () => {
    await recordGeneratedAssets(tmp, { "assets/a.png": record });
    await recordGeneratedAssets(tmp, { "assets/b.png": { ...record, prompt: "a mug" } });
    const { generated } = await readAssetsFile(tmp);
    expect(Object.keys(generated).sort()).toEqual(["assets/a.png", "assets/b.png"]);
  });

  test("concurrent writes don't drop a generation", async () => {
    // `count` and batched agent calls both land generations at once; a plain
    // read-modify-write would lose all but the last.
    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        recordGeneratedAssets(tmp, { [`assets/n${i}.png`]: record }),
      ),
    );
    expect(Object.keys((await readAssetsFile(tmp)).generated).length).toBe(8);
  });

  test("a corrupt assets.json reads as empty instead of throwing", async () => {
    await writeFile(join(tmp, "assets.json"), "{ not json", "utf8");
    expect(await readAssetsFile(tmp)).toEqual({ version: 1, generated: {} });
    // A schema-valid-but-wrong shape degrades the same way.
    await writeFile(join(tmp, "assets.json"), JSON.stringify({ version: 9 }), "utf8");
    expect(await readAssetsFile(tmp)).toEqual({ version: 1, generated: {} });
  });

  test("a corrupt store is replaced, not merged into, on the next write", async () => {
    await writeFile(join(tmp, "assets.json"), "{ not json", "utf8");
    await recordGeneratedAssets(tmp, { "assets/a.png": record });
    const raw = JSON.parse(await readFile(join(tmp, "assets.json"), "utf8"));
    expect(raw).toEqual({ version: 1, generated: { "assets/a.png": record } });
  });
});

describe("deleting a generated asset", () => {
  const screenUsing = (src: string) => ({
    id: "s1",
    name: "S1",
    tree: { $ref: "Image", props: { src } },
  });

  const withAsset = async (name: string) => {
    await mkdir(join(tmp, "assets"), { recursive: true });
    await writeFile(join(tmp, "assets", name), "x", "utf8");
    await recordGeneratedAssets(tmp, { [`assets/${name}`]: record });
  };

  test("a superseded version is removed from disk and from provenance", async () => {
    await withAsset("old.png");
    const r = await deleteGeneratedAsset(folder, "assets/old.png");
    expect(r.ok).toBe(true);
    expect(
      await access(join(tmp, "assets/old.png")).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    expect((await readAssetsFile(tmp)).generated["assets/old.png"]).toBeUndefined();
  });

  test("an image a screen still points at is refused, and stays on disk", async () => {
    await withAsset("live.png");
    folder.screens.set("s1", screenUsing("/assets/live.png") as never);
    const r = await deleteGeneratedAsset(folder, "assets/live.png");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toContain('screen "s1"');
    expect(
      await access(join(tmp, "assets/live.png")).then(
        () => true,
        () => false,
      ),
    ).toBe(true);
  });

  test("a snippet counts as a user — its body renders into every screen using it", async () => {
    await withAsset("insnippet.png");
    folder.snippets.set("card", {
      id: "card",
      name: "Card",
      params: [],
      tree: { $ref: "Image", props: { src: "/assets/insnippet.png" } },
    } as never);
    const r = await deleteGeneratedAsset(folder, "assets/insnippet.png");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('snippet "card"');
  });

  test("a path outside the asset store is refused before touching the disk", async () => {
    for (const bad of ["../../etc/hosts", "assets/../../secrets", "theme/default.json"]) {
      const r = await deleteGeneratedAsset(folder, bad);
      expect(r.ok).toBe(false);
    }
  });

  test("deleting an asset already gone still clears its provenance", async () => {
    await recordGeneratedAssets(tmp, { "assets/ghost.png": record });
    const r = await deleteGeneratedAsset(folder, "assets/ghost.png");
    expect(r.ok).toBe(true);
    expect((await readAssetsFile(tmp)).generated["assets/ghost.png"]).toBeUndefined();
  });

  test("assetReferences finds both the /assets and assets forms", () => {
    folder.screens.set("a", screenUsing("/assets/x.png") as never);
    folder.screens.set("b", screenUsing("assets/x.png") as never);
    expect(assetReferences(folder, "assets/x.png").length).toBe(2);
    expect(assetReferences(folder, "assets/other.png")).toEqual([]);
  });
});

describe("POST /api/assets/delete", () => {
  test("refusing to delete a used asset is a 409 that names the user", async () => {
    await mkdir(join(tmp, "assets"), { recursive: true });
    await writeFile(join(tmp, "assets/used.png"), "x", "utf8");
    folder.screens.set("s1", {
      id: "s1",
      name: "S1",
      tree: { $ref: "Image", props: { src: "/assets/used.png" } },
    } as never);
    const res = await app.fetch(
      new Request("http://localhost/api/assets/delete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ assetPath: "assets/used.png" }),
      }),
    );
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error?: { kind?: string; message?: string } };
    expect(body.error?.kind).toBe("AssetInUse");
    expect(body.error?.message).toContain('screen "s1"');
  });

  test("a missing assetPath is a 400 in the canvas's envelope", async () => {
    const res = await app.fetch(
      new Request("http://localhost/api/assets/delete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error?: { kind?: string } }).error?.kind).toBe("BadRequest");
  });
});

describe("the image pane's references", () => {
  const upload = (filename: string, data: string) =>
    app.fetch(
      new Request("http://localhost/api/assets/upload", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ filename, data }),
      }),
    );

  test("a dropped file lands in assets/ under a fresh name, never over one in use", async () => {
    await mkdir(join(tmp, "assets"), { recursive: true });
    await writeFile(join(tmp, "assets/hero.png"), "original", "utf8");
    const res = await upload("hero.png", Buffer.from("dropped").toString("base64"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ assetPath: "assets/hero-2.png" });
    expect(await readFile(join(tmp, "assets/hero.png"), "utf8")).toBe("original");
    expect(await readFile(join(tmp, "assets/hero-2.png"), "utf8")).toBe("dropped");
  });

  test("a name with no Latin letters keeps its type", async () => {
    const res = await upload("фото.png", Buffer.from("x").toString("base64"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ assetPath: "assets/asset.png" });
  });

  test("a file that isn't an asset type is refused in the canvas's envelope", async () => {
    const res = await upload("notes.txt", Buffer.from("hi").toString("base64"));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error?: { kind?: string } }).error?.kind).toBe("BadRequest");
  });

  test("the folder's files are listed as list_assets lists them, provenance included", async () => {
    await mkdir(join(tmp, "assets/host"), { recursive: true });
    await writeFile(join(tmp, "assets/a.png"), "x", "utf8");
    await writeFile(join(tmp, "assets/host/app.css"), "x", "utf8");
    await recordGeneratedAssets(tmp, { "assets/a.png": record });
    const res = await get("/api/assets/files");
    const { assets } = (await res.json()) as { assets: { url: string; generated?: unknown }[] };
    expect(assets.map((a) => a.url)).toEqual(["/assets/a.png"]);
    expect(assets[0]?.generated).toMatchObject({ prompt: record.prompt });
  });
});

describe("GET /api/assets/intents", () => {
  test("a daemon with no cloud answers with an empty catalogue, not an error", async () => {
    // Prices are a nicety: the picker still generates without them.
    const res = await get("/api/assets/intents");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ intents: [] });
  });
});

describe("GET /api/assets", () => {
  test("serves the provenance the canvas looks images up in", async () => {
    await recordGeneratedAssets(tmp, { "assets/a.png": record });
    const res = await get("/api/assets");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ generated: { "assets/a.png": record } });
  });

  test("an empty folder answers with an empty map, not a 404", async () => {
    const res = await get("/api/assets");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ generated: {} });
  });
});

describe("POST /api/assets/generate", () => {
  const generate = (body: unknown, target = app) =>
    target.fetch(
      new Request("http://localhost/api/assets/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  /**
   * The canvas reads `{ error: { kind, message } }` — the envelope every other
   * velloo route uses — and falls back to a bare "<route>: <status>" without a
   * `kind`. Every failure on this path carries a written next step (sign in,
   * top up, retry), and this router used to send `code` instead, so all of them
   * arrived on screen as an opaque status code.
   */
  test("failures use the envelope the canvas can read a message out of", async () => {
    // createApp above is built without CloudAuth — the logged-out daemon.
    const res = await generate({ prompt: "a teapot", intent: "illustration" });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error?: { kind?: string; message?: string } };
    expect(body.error?.kind).toBe("LoggedOut");
    expect(body.error?.message).toContain("velloo login");
  });

  test("a malformed body is a 400 with a reason, before any cloud call", async () => {
    const res = await generate({ prompt: "", intent: "illustration" }, appOffline);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: { kind?: string; message?: string } };
    expect(body.error?.kind).toBe("BadRequest");
    expect(body.error?.message).toBeTruthy();
  });

  test("which intents exist is the cloud's to say; only a malformed body stops here", async () => {
    const res = await generate({ prompt: "a teapot" }, appOffline);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error?: { kind?: string } }).error?.kind).toBe("BadRequest");
    // An intent this velloo has never heard of goes on to the cloud.
    const unknown = await generate({ prompt: "a teapot", intent: "nonsense" }, appOffline);
    expect(((await unknown.json()) as { error?: { kind?: string } }).error?.kind).toBe(
      "Unreachable",
    );
  });

  test("an unreachable cloud explains itself rather than showing a bare status", async () => {
    // The failure a user actually hits when their cloud isn't running. It has
    // to arrive as a sentence, not as "/api/assets/generate: 502".
    const res = await generate({ prompt: "a teapot", intent: "illustration" }, appOffline);
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error?: { kind?: string; message?: string } };
    expect(body.error?.kind).toBe("Unreachable");
    // Names the host it could not reach, rather than "the cloud".
    expect(body.error?.message).toContain("cannot reach http://");
    expect(body.error?.message).toContain("Nothing was generated or charged");
  });
});

describe("serving /assets/*", () => {
  /** A stand-in canvas build: its bundles share the /assets/ namespace with the folder's. */
  const canvasDist = () => join(tmp, "canvas-dist");
  const serve = (path: string) =>
    serveNonApi(new Request(`http://localhost${path}`), tmp, canvasDist());

  test("an existing asset is served with its own content type", async () => {
    await mkdir(join(tmp, "assets"), { recursive: true });
    await writeFile(join(tmp, "assets/a.png"), "x", "utf8");
    const res = await serve("/assets/a.png");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
  });

  test("a deleted asset is a 404, not the canvas's index.html", async () => {
    // Falling through to the SPA answered 200 with an HTML document, so an
    // <img> pointed at a deleted asset was indistinguishable from a decode
    // failure — and anything checking existence got a false positive.
    const res = await serve("/assets/gone.png");
    expect(res.status).toBe(404);
    expect(res.headers.get("Content-Type")).toContain("text/plain");
  });

  test("the canvas's OWN bundles still resolve under /assets/", async () => {
    // /assets/ is a shared namespace — Vite emits the SPA's JS/CSS there. A
    // 404 raised before the dist handler took the whole canvas down.
    await mkdir(join(canvasDist(), "assets"), { recursive: true });
    await writeFile(join(canvasDist(), "assets/index-abc123.js"), "export {}", "utf8");
    const res = await serve("/assets/index-abc123.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/javascript");
  });

  test("an encoded path escaping the asset store is a 404, not a file read", async () => {
    // ".." — and even "%2e%2e" — is normalized away by the URL parser before
    // the handler sees it. Encoding the SLASH too survives normalization, so
    // this is the shape the containment check is actually for.
    const res = await serve("/assets/%2e%2e%2ftheme/default.json");
    expect(res.status).toBe(404);
  });

  test("a non-asset route still reaches the SPA", async () => {
    await mkdir(canvasDist(), { recursive: true });
    await writeFile(join(canvasDist(), "index.html"), "<!doctype html>", "utf8");
    const res = await serve("/some/board");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/html");
  });

  test("no other site can frame the canvas app", async () => {
    // Framed invisibly, the canvas is a click-target for agent approvals and
    // publish. Both the SPA fallback and `/` itself carry the policy.
    await mkdir(canvasDist(), { recursive: true });
    await writeFile(join(canvasDist(), "index.html"), "<!doctype html>", "utf8");
    for (const path of ["/", "/some/board"]) {
      const res = await serve(path);
      const csp = res.headers.get("Content-Security-Policy") ?? "";
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("base-uri 'none'");
      expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    }
  });
});

describe("assetPathFromSrc", () => {
  test("maps the canvas's src forms onto store keys", () => {
    expect(assetPathFromSrc("/assets/hero.png")).toBe("assets/hero.png");
    expect(assetPathFromSrc("assets/hero.png")).toBe("assets/hero.png");
    expect(assetPathFromSrc("./assets/hero.png")).toBe("assets/hero.png");
    // A cache-buster is not part of the stored name.
    expect(assetPathFromSrc("/assets/hero.png?v=2")).toBe("assets/hero.png");
  });

  test("anything outside the folder's asset store has no provenance key", () => {
    expect(assetPathFromSrc("https://cdn.example.com/hero.png")).toBeNull();
    expect(assetPathFromSrc("/static/hero.png")).toBeNull();
    expect(assetPathFromSrc("/assets/")).toBeNull();
    expect(assetPathFromSrc("")).toBeNull();
  });
});
