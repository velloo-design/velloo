import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { designFolderUpload, skipReason } from "../files.ts";

describe("which design-folder files cloud setup uploads", () => {
  test("design files and assets go; secrets, code and caches stay", () => {
    expect(skipReason("screens/login.json")).toBeNull();
    expect(skipReason("theme/custom.css")).toBeNull();
    expect(skipReason("guidance.md")).toBeNull();
    expect(skipReason("assets/grid-thumb-design-tokens.svg")).toBeNull();
    expect(skipReason("assets/fonts/Inter.woff2")).toBeNull();
    expect(skipReason(".env")).toBe("environment file");
    expect(skipReason("assets/.env.production")).toBe("environment file");
    expect(skipReason("assets/server.pem")).toBe("key or certificate");
    expect(skipReason("id_ed25519")).toBe("SSH key");
    expect(skipReason(".npmrc")).toBe("credentials file");
    expect(skipReason("assets/auth-token.json")).toBe("name suggests a secret");
    expect(skipReason("credentials.json")).toBe("name suggests a secret");
    expect(skipReason("preview.tsx")).toContain("source code");
    expect(skipReason("notes.txt")).toBe("not a design file");
  });

  test("the walk lists sizes and names everything it leaves out", async () => {
    const root = await mkdtemp(join(tmpdir(), "velloo-cloud-files-"));
    await mkdir(join(root, "screens"), { recursive: true });
    await mkdir(join(root, ".design", "cache"), { recursive: true });
    await mkdir(join(root, "assets"), { recursive: true });
    await writeFile(join(root, ".design", "config.json"), "{}");
    await writeFile(join(root, ".design", "cache", "big.bin"), "x".repeat(100));
    await writeFile(join(root, "screens", "a.json"), '{"id":"a"}');
    await writeFile(join(root, "assets", "logo.png"), "png");
    await writeFile(join(root, ".env"), "SECRET=1");
    await symlink("/etc/hosts", join(root, "assets", "hosts.json"));
    const out = await designFolderUpload(root);
    expect(out.files).toEqual([
      { path: ".design/config.json", bytes: 2, kind: "design" },
      { path: "assets/logo.png", bytes: 3, kind: "asset" },
      { path: "screens/a.json", bytes: 10, kind: "design" },
    ]);
    expect(out.skipped.map((s) => s.path).sort()).toEqual([
      ".design/cache/",
      ".env",
      "assets/hosts.json",
    ]);
  });
});
