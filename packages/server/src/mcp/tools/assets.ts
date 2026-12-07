import { isAbsolute, join, relative, resolve } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { listFolderAssets, MAX_UPLOAD_BYTES, uploadAsset } from "../../assets-store.ts";
import {
  exactAssetPath,
  isAllowedAssetExt,
  sanitizeFilename,
  storeAsset,
  storeAssetAt,
} from "../../fs.ts";
import type { MutationContext } from "../../mutations/index.ts";
import { errorResult, jsonResult } from "./result.ts";

const MAX_BYTES = MAX_UPLOAD_BYTES;

export function registerAssetTools(mcp: McpServer, ctx: MutationContext): void {
  mcp.registerTool(
    "list_assets",
    {
      description:
        "List the folder's assets/ files — the `/assets/<name>` URL for <Image src>, size, whether any screen or snippet still references it, and the originating prompt for anything `generate_asset` produced. Check here before spending on art you may already have.",
      inputSchema: {
        unusedOnly: z.boolean().optional().describe("Only assets nothing references"),
      },
    },
    async ({ unusedOnly }) =>
      jsonResult({ assets: await listFolderAssets(ctx.folder, { unusedOnly }) }),
  );

  mcp.registerTool(
    "upload_asset",
    {
      description:
        "Write base64 data into assets/ and get the `/assets/<name>` URL for <Image src>. Author SVG art directly and upload it — never fall back to stock placeholders for intentional imagery. Max 5MB. For files already on disk, prefer `import_assets`.",
      inputSchema: {
        filename: z.string().describe('e.g. "hero-grain.svg", "cover.png"'),
        data: z.string().describe("base64-encoded file contents"),
        overwrite: z.boolean().optional().describe("Default true"),
      },
    },
    async ({ filename, data, overwrite }) => {
      const r = await uploadAsset(
        ctx.folder.root,
        filename,
        data,
        overwrite === false ? "refuse" : "overwrite",
      );
      return r.ok ? jsonResult(r.value) : errorResult(`upload_asset: ${r.error}`);
    },
  );

  mcp.registerTool(
    "import_assets",
    {
      description:
        "Import image/SVG files into assets/ by path or glob (`paths: ['../explore/*.png']`, relative to `baseDir`), no base64; returns each file's `/assets/<name>` URL. Files land flat unless `root` keeps their directories. Max 5MB each; a bad file is reported per entry.",
      inputSchema: {
        paths: z
          .array(z.string())
          .min(1)
          .describe(
            "Absolute or relative file paths and/or globs, e.g. ['../gen/*.png', '/abs/logo.svg']",
          ),
        baseDir: z.string().optional().describe("Default: process cwd"),
        root: z
          .string()
          .optional()
          .describe(
            "Keep directories below this one: 'public/assets' stores public/assets/icons/a.svg at /assets/icons/a.svg",
          ),
        overwrite: z.boolean().optional().describe("Default true"),
      },
    },
    async ({ paths, baseDir, root, overwrite }) => {
      const base = baseDir ?? process.cwd();
      const dir = join(ctx.folder.root, "assets");
      const keepBelow = root === undefined ? null : resolve(base, root);

      // expand globs + resolve relatives
      const sources: string[] = [];
      for (const p of paths) {
        if (p.includes("*") || p.includes("?") || p.includes("[")) {
          try {
            for await (const f of new Bun.Glob(p).scan({ cwd: base, absolute: true }))
              sources.push(f);
          } catch {
            /* malformed glob — skip, reported as zero matches */
          }
        } else {
          sources.push(isAbsolute(p) ? p : join(base, p));
        }
      }

      const results: Record<string, unknown>[] = [];
      // Stored path → the source that claimed it in this call. Two files that
      // differ only by directory would otherwise overwrite each other and both
      // report success.
      const claimed = new Map<string, string>();
      for (const src of sources) {
        try {
          const file = Bun.file(src);
          if (!(await file.exists())) {
            results.push({ path: src, error: "not found" });
            continue;
          }
          if (!isAllowedAssetExt(src)) {
            results.push({ path: src, error: "not an allowed image/font asset type" });
            continue;
          }
          const size = file.size;
          if (size === 0 || size > MAX_BYTES) {
            results.push({ path: src, error: `size ${size} bytes outside (0, ${MAX_BYTES}]` });
            continue;
          }
          let safe: string;
          if (keepBelow === null) {
            safe = sanitizeFilename(src);
          } else {
            const below = relative(keepBelow, src);
            const kept = below.startsWith("..") || isAbsolute(below) ? null : exactAssetPath(below);
            if (kept === null) {
              results.push({
                path: src,
                error:
                  below.startsWith("..") || isAbsolute(below)
                    ? "outside `root`"
                    : "can't keep this path as it is (plain letters, digits and . _ @ ~ + - only)",
              });
              continue;
            }
            if (kept.startsWith("host/")) {
              results.push({ path: src, error: "assets/host/ is reserved for store_host_files" });
              continue;
            }
            safe = kept;
          }
          const earlier = claimed.get(safe);
          if (earlier !== undefined) {
            results.push({
              path: src,
              error: `same name as ${earlier} — both would be /assets/${safe}. Pass \`root\` to keep their directories.`,
            });
            continue;
          }
          claimed.set(safe, src);
          if (overwrite === false && (await Bun.file(join(dir, safe)).exists())) {
            results.push({ path: src, error: "exists (overwrite: false)" });
            continue;
          }
          const bytes = Buffer.from(await file.arrayBuffer());
          const stored =
            keepBelow === null
              ? await storeAsset(ctx.folder.root, safe, bytes)
              : await storeAssetAt(ctx.folder.root, safe, bytes);
          results.push({ path: src, ...stored });
        } catch (e) {
          results.push({ path: src, error: String((e as Error).message ?? e) });
        }
      }

      const imported = results.filter((r) => "url" in r).length;
      return jsonResult({ imported, matched: sources.length, results });
    },
  );
}
