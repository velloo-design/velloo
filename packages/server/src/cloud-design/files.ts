import { lstat, readdir } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";
import type { CloudUploadKind } from "@velloo/protocol/cloud-design";

/**
 * Which of a design folder's files cloud setup uploads, decided before anything
 * leaves the machine.
 *
 * A design folder is JSON, CSS, Markdown, images and fonts. Anything else in it
 * is left out and named, so the person running setup sees it: a secret-shaped
 * file someone dropped in, a symlink that could point anywhere, the preview
 * entry (app source — it ships compiled, inside the component bundle).
 */

/** What setup never sends, whatever the folder holds. Shown before every upload. */
export const NEVER_UPLOADED: readonly string[] = [
  "Your app's source code. Only the browser bundle built from your components is uploaded.",
  "Environment files (.env and the like), keys, certificates and other secrets.",
  "node_modules, build output, and anything outside the design folder.",
  "Your Git history.",
];

const SECRET_NAMES: ReadonlyArray<readonly [RegExp, string]> = [
  [/(^|\/)\.env($|\.)/i, "environment file"],
  [/\.(pem|key|p12|pfx|jks|keystore|crt|cer|der)$/i, "key or certificate"],
  [/(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i, "SSH key"],
  [/(^|\/)\.(npmrc|netrc|pypirc|htpasswd)$/i, "credentials file"],
  // Whole words only: `design-tokens.json` is a design file, `auth-token.json` is not.
  [
    /(^|[/._-])(secrets?|credentials?|passw(or)?ds?|private[-_]?keys?|api[-_]?keys?|(access|auth|refresh|bearer)[-_]?tokens?|service[-_]?account)([._-]|$)/i,
    "name suggests a secret",
  ],
];

const DESIGN_EXTENSIONS = new Set([".json", ".css", ".md"]);
const ASSET_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".svg",
  ".avif",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
]);
const SKIPPED_DIRS = new Map([
  [".design/cache", "local cache"],
  ["node_modules", "dependencies"],
  [".git", "Git history"],
]);

export interface DesignFolderUploadFile {
  /** Relative to the design folder, with forward slashes. */
  path: string;
  bytes: number;
  kind: Extract<CloudUploadKind, "design" | "asset">;
}

export interface DesignFolderUpload {
  files: DesignFolderUploadFile[];
  skipped: { path: string; reason: string }[];
}

/** Why a design-folder file is left out, or null when it is uploaded. */
export function skipReason(path: string): string | null {
  for (const [pattern, reason] of SECRET_NAMES) if (pattern.test(path)) return reason;
  const ext = extname(path).toLowerCase();
  if (DESIGN_EXTENSIONS.has(ext) || ASSET_EXTENSIONS.has(ext)) return null;
  if (ext === ".ts" || ext === ".tsx" || ext === ".js" || ext === ".jsx") {
    return "source code (it ships compiled, in the component bundle)";
  }
  return "not a design file";
}

export async function designFolderUpload(root: string): Promise<DesignFolderUpload> {
  const files: DesignFolderUploadFile[] = [];
  const skipped: DesignFolderUpload["skipped"] = [];
  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      const path = relative(root, abs).split(sep).join("/");
      const dirReason = SKIPPED_DIRS.get(path) ?? SKIPPED_DIRS.get(entry.name);
      if (entry.isDirectory() && dirReason) {
        skipped.push({ path: `${path}/`, reason: dirReason });
        continue;
      }
      if (entry.isSymbolicLink()) {
        skipped.push({ path, reason: "symbolic link (it could point outside the folder)" });
        continue;
      }
      if (entry.isDirectory()) {
        await walk(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      const reason = skipReason(path);
      if (reason) {
        skipped.push({ path, reason });
        continue;
      }
      const ext = extname(path).toLowerCase();
      files.push({
        path,
        bytes: (await lstat(abs)).size,
        kind: ASSET_EXTENSIONS.has(ext) ? "asset" : "design",
      });
    }
  }
  await walk(root);
  return { files, skipped };
}
