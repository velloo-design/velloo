import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import { type FrameworkAdapter, styleChannelOf } from "@velloo/provider";
import { captureScreenshot, probeCanvasMount } from "@velloo/renderer";
import { type ComponentNode, isComponentNode, repoKey, type Screen } from "@velloo/schema";
import { z } from "zod";
import { themeByName } from "../../design-folder.ts";
import { type CanvasBundler, UNREPORTED_BUNDLE } from "../../live/canvas-bundler.ts";
import type { LiveBundler } from "../../live/component-bundler.ts";
import type { MutationContext } from "../../mutations/index.ts";
import { buildingBlocks, type RepoCatalogEntry } from "../../repo/catalog.ts";
import { libraryComponentsFromAppFiles } from "../../repo/library-files.ts";
import { previewFileCandidates } from "../../repo/preview.ts";
import { pickProbe, probeVerdict } from "../../repo/preview-probe.ts";
import {
  entryStylesheets,
  type UnloadedStylesheet,
  type UnprocessedStylesheet,
  unloadedAppStylesheets,
  unprocessedStylesheets,
} from "../../repo/preview-styles.ts";
import { suggestPreviewEntry } from "../../repo/suggest-preview.ts";
import {
  judgeSweep,
  planSweep,
  repoSweepTarget,
  type SweepTarget,
  type SweepVerdict,
  sweepTargets,
  variantPair,
} from "../../repo/sweep.ts";
import { classNamesIn, libraryInstance } from "../../specimen.ts";
import type { TailwindJit } from "../../styles/tailwind-jit.ts";
import { errorResult, jsonResult } from "./result.ts";
import {
  browserErrorMessage,
  defaultViewport,
  makeCanvasBundle,
  makeLiveUrl,
  recordMount,
  renderForCapture,
  screenMount,
} from "./screenshot-helpers.ts";

const MAX_PREVIEW_BYTES = 100_000;

const APP_ARG = z.string().min(1).optional().describe("A config.hostApps key; default the app");

/**
 * The setup loop for an app's own components: `preview_status` says whether
 * the preview entry (providers + global CSS) is in place and proves it by
 * mounting a real component; `set_preview_entry` writes one and re-probes.
 * Together they replace an init-time scan with one guided agent step.
 */
export function registerRepoTools(
  mcp: McpServer,
  ctx: MutationContext,
  jit: TailwindJit,
  bundler: LiveBundler,
  canvasBundler: CanvasBundler,
  assetOrigin?: string,
): void {
  const status = async (app: string | undefined, component: string | undefined, probe: boolean) => {
    if (!ctx.repo)
      return errorResult({
        kind: "BadRequest",
        message: "This session has no repository-component catalog.",
      });
    const catalog = await ctx.repo.catalog();
    const summary = catalog.apps.find((entry) => (entry.app ?? undefined) === app);
    if (!summary) {
      return errorResult({
        kind: "BadRequest",
        message: `No host app ${JSON.stringify(app)} — see config.hostApps.`,
      });
    }
    const preview = ctx.repo.preview(app);
    const target = pickProbe(catalog, app, component);
    let probeResult: Record<string, unknown> | undefined;
    let state: "absent" | "valid" | "failing" = preview.kind === "none" ? "absent" : "valid";
    if (probe && target) {
      try {
        const outcome = await runProbe(ctx, jit, bundler, canvasBundler, target, assetOrigin);
        const own = outcome.diagnostics.find((entry) => entry.id === target.key);
        const wrapperError = outcome.diagnostics.find((entry) => entry.id === "preview");
        // An entry that does not parse never reaches the browser to throw there.
        const parseError =
          !outcome.mounted && !wrapperError && preview.kind === "file"
            ? await previewParseError(preview.path, ctx.folder.root)
            : undefined;
        const dropped = target.states[0]?.dropped ?? [];
        const { state: verdict, inconclusive } = probeVerdict({
          prior: state,
          mounted: outcome.mounted,
          ownStatus: own?.status,
          ownCode: own?.code,
          wrapperError: wrapperError !== undefined,
          dropped,
        });
        state = verdict;
        probeResult = {
          component: target.id,
          mounted: outcome.mounted,
          ...(own
            ? {
                status: own.status,
                ...(own.code ? { code: own.code } : {}),
                ...(own.note ? { note: own.note } : {}),
                ...(own.remedy ? { remedy: own.remedy } : {}),
              }
            : {}),
          ...(wrapperError
            ? { previewError: wrapperError.note }
            : parseError
              ? { previewError: parseError }
              : {}),
          ...(inconclusive
            ? {
                inconclusive: `${target.id} was mounted without ${dropped.map((name) => `\`${name}\``).join(", ")}, which the app passes as code, and it threw on that — it says nothing about the preview entry. Probe another component with preview_status { component } to check the entry.`,
              }
            : {}),
          ...(outcome.consoleErrors.length > 0
            ? { consoleErrors: outcome.consoleErrors.slice(0, 5) }
            : {}),
        };
      } catch (error) {
        const message =
          browserErrorMessage(error) ?? (error instanceof Error ? error.message : String(error));
        probeResult = { component: target.id, skipped: message };
      }
    }
    // A clean mount says the providers are right, not that the app's own CSS
    // is there: its classes still render as nothing without it.
    const unloaded = unloadedAppStylesheets(summary, preview);
    // Loading a sheet is only half of it: one whose Tailwind syntax can't be
    // expanded loads without the rules that syntax wrote.
    const unprocessed = (
      await unprocessedStylesheets([
        ...entryStylesheets(preview, summary.hostRoot),
        ...unloaded.flatMap((sheet) => (sheet.path ? [sheet.path] : [])),
      ])
    ).map((sheet) => ({
      ...sheet,
      path: relative(ctx.folder.root, sheet.path).split(sep).join("/"),
    }));
    const verdict: PreviewStatus =
      state === "valid" && (unloaded.length > 0 || unprocessed.length > 0) ? "incomplete" : state;
    const suggestion =
      verdict === "valid" && preview.kind === "file"
        ? undefined
        : suggestPreviewEntry(summary, ctx.folder.root);
    return jsonResult({
      ...(app ? { app } : {}),
      state: verdict,
      preview: {
        kind: preview.kind,
        label: preview.label,
        ...(preview.kind === "file"
          ? { path: relative(ctx.folder.root, preview.path).split(sep).join("/") }
          : {}),
      },
      recipes: summary.recipes,
      appWrappers: summary.wrappers.map((wrapper) => ({
        name: wrapper.name,
        from: wrapper.identity.importPath,
        at: wrapper.at,
        ...(wrapper.expressions.length > 0 ? { codeProps: wrapper.expressions } : {}),
      })),
      appStylesheets: summary.globalStyles,
      ...(unloaded.length > 0
        ? { unloadedStylesheets: unloaded.map(({ specifier, at }) => ({ specifier, at })) }
        : {}),
      ...(unprocessed.length > 0 ? { unprocessedStylesheets: unprocessed } : {}),
      components: catalog.entries.filter((entry) => (entry.identity.app ?? undefined) === app)
        .length,
      ...(probeResult ? { probe: probeResult } : {}),
      ...(suggestion ? { suggestedPreviewEntry: suggestion } : {}),
      ...(catalog.warnings.length > 0 ? { warnings: catalog.warnings } : {}),
      next: previewNextStep(
        verdict,
        preview.kind,
        summary.recipes.length > 0,
        unloaded,
        unprocessed,
        summary.wrappers,
      ),
    });
  };

  mcp.registerTool(
    "preview_status",
    {
      description:
        "Check the preview entry the app's components render inside (the providers and global stylesheets they need) by mounting one in a headless browser. Reports `state` (absent / valid / incomplete / failing) with the reason, the wrappers and stylesheets the app's own entry uses, and a `suggestedPreviewEntry`. Run it first when the app has components, then `set_preview_entry`.",
      inputSchema: {
        app: APP_ARG,
        component: z
          .string()
          .min(1)
          .optional()
          .describe("Catalog id to mount; default the first the app uses"),
        probe: z.boolean().optional().describe("Mount one (default true)"),
      },
    },
    async ({ app, component, probe }) => status(app, component, probe ?? true),
  );

  mcp.registerTool(
    "set_preview_entry",
    {
      description:
        "Write the preview entry (`preview.tsx`) and verify it: returns `preview_status`'s report. Omit `source` for the suggested entry. Its default export gets `{ children, colorScheme, theme, recipeTheme }` and returns the providers and fixtures the components need; import the app's global stylesheets at the top. No network calls or credentials.",
      inputSchema: {
        source: z.string().min(1).max(MAX_PREVIEW_BYTES).optional().describe("TSX module source"),
        app: APP_ARG,
      },
    },
    async ({ source: given, app }) => {
      // No source is "use what you suggested": the suggestion is the app's own
      // entry rewritten for a canvas, and for most apps it is the answer.
      let source = given;
      if (source === undefined) {
        const catalog = await ctx.repo?.catalog().catch(() => null);
        const summary = catalog?.apps.find((entry) => (entry.app ?? undefined) === app);
        if (!summary) {
          return errorResult({
            kind: "BadRequest",
            message:
              "Pass `source`: there is no app here to suggest a preview entry from (see config.hostApp).",
          });
        }
        source = suggestPreviewEntry(summary, ctx.folder.root);
      }
      if (!/export\s+default\b/.test(source)) {
        return errorResult({
          kind: "BadRequest",
          message: "The preview entry needs a default export: the wrapper component.",
        });
      }
      if (ctx.repo && app && !ctx.repo.apps().some((entry) => entry.app === app)) {
        return errorResult({
          kind: "BadRequest",
          message: `No host app ${JSON.stringify(app)} — see config.hostApps.`,
        });
      }
      // Only this app's own file: `preview.tsx` belongs to the default app.
      const stem = app ? `preview.${app}.` : "preview.";
      const existing = previewFileCandidates(ctx.folder.root, app)
        .filter((path) => basename(path).startsWith(stem))
        .find((path) => existsSync(path));
      const path = existing ?? join(ctx.folder.root, app ? `preview.${app}.tsx` : "preview.tsx");
      await writeFile(path, source, "utf8");
      ctx.repo?.invalidate();
      canvasBundler.invalidate();
      ctx.broadcast({ type: "config-changed" });
      return status(app, undefined, true);
    },
  );

  mcp.registerTool(
    "check_components",
    {
      description:
        "Mount every component the app gives this design at the props its call sites pass, and say which to trust: `ok`, `problems` (a status, code and remedy, or a flag with its `detail`) and `inconclusive` (went without props or the parent it needs). Returns contact sheets, twenty components each. Run it once the theme is imported and `preview_status` is valid, and after changing either; `ids` re-checks a few at full size.",
      inputSchema: {
        app: APP_ARG,
        ids: z.array(z.string().min(1)).min(1).optional().describe("Default: all"),
        dark: z.boolean().optional(),
        image: z.boolean().optional().describe("Return the contact sheets (default true)"),
      },
    },
    async ({ app, ids, dark, image }) => {
      if (!ctx.repo) {
        return errorResult({
          kind: "BadRequest",
          message: "This session has no repository-component catalog.",
        });
      }
      // A mistyped key sweeps nothing, and "this app has no components of its
      // own" would then be the answer — which reads as leave to skip the setup.
      if (app !== undefined && !ctx.repo.apps().some((entry) => entry.app === app)) {
        return errorResult({
          kind: "BadRequest",
          message: `No host app ${JSON.stringify(app)} — see config.hostApps.`,
        });
      }
      const catalog = await ctx.repo.catalog();
      const library = app === undefined ? await libraryTargets(ctx) : [];
      const libraryById = new Map(library.map((target) => [target.id, target]));
      const unknown = (ids ?? []).filter((id) => !catalog.byId.has(id) && !libraryById.has(id));
      if (unknown.length > 0) {
        return errorResult({
          kind: "BadRequest",
          message: `Not a component this app gives the design: ${unknown.map((id) => JSON.stringify(id)).join(", ")}. list_components has the ids — the Repo shelves, and the library components the app has files for.`,
        });
      }
      const own = sweepTargets(buildingBlocks(catalog), app);
      const targets: SweepTarget[] = ids
        ? ids.flatMap((id) => {
            const entry = catalog.byId.get(id);
            return entry ? [repoSweepTarget(entry)] : (libraryById.get(id) ?? []);
          })
        : [
            // The app's own files, then the library files it keeps, then what
            // it renders from packages.
            ...own.filter((entry) => entry.source === "local").map(repoSweepTarget),
            ...library,
            ...own.filter((entry) => entry.source !== "local").map(repoSweepTarget),
          ];
      if (targets.length === 0) {
        return jsonResult({
          checked: 0,
          note: "This app has no components of its own to check — its Repo shelves hold only pages, a router or icons. Compose with the library; nothing here needs a preview entry.",
        });
      }
      const provider = ctx.defaultProvider as FrameworkAdapter;
      const element = provider.elementComponent ?? "Box";
      const channel = styleChannelOf(provider, ctx.folder.config.styling?.framework);
      // Two columns of real components; a few are worth seeing at full size.
      const viewport = { w: 1600, h: 900 };
      const scale = targets.length <= SWEEP_FULL_SIZE ? 1 : 0.75;
      const batches: SweepTarget[][] = [];
      for (
        let at = 0;
        at < targets.length && batches.length < SWEEP_MAX_SHEETS;
        at += SWEEP_SHEET
      ) {
        batches.push(targets.slice(at, at + SWEEP_SHEET));
      }
      const notChecked = targets.slice(SWEEP_SHEET * SWEEP_MAX_SHEETS).map((target) => target.id);
      const verdict: SweepVerdict = { checked: 0, ok: [], problems: [], inconclusive: [] };
      const sheets: Buffer[] = [];
      const unmounted: string[] = [];
      try {
        for (const batch of batches) {
          const plan = planSweep(batch, { element, channel });
          const html = await renderForCapture(ctx, plan.screen, {
            theme: themeByName(ctx.folder, undefined),
            dark: dark ?? false,
            viewport,
            snapshotCss: await jit.build(classNamesIn(plan.screen.tree)),
            liveUrl: makeLiveUrl(ctx, bundler),
            canvasBundle: unreported(makeCanvasBundle(ctx, canvasBundler)),
            assetOrigin,
          });
          const capture = await captureScreenshot({
            html,
            viewport,
            dom: true,
            deviceScaleFactor: scale,
            fullPage: true,
          });
          if (!capture.canvas?.mounted) {
            unmounted.push(
              capture.canvas?.reason ??
                (await unmountedReason(ctx, canvasBundler, app, plan.screen)) ??
                "no reason given",
            );
          }
          const judged = judgeSweep(
            plan,
            capture.dom?.nodes ?? [],
            capture.canvas?.diagnostics ?? [],
          );
          // A component mounted without props it needs threw on what it was given,
          // not on what it is: recorded, that stood as its status, and
          // component_status called the app's own ReviewCard "unavailable".
          const unjudged = new Set(judged.inconclusive.map((finding) => finding.id));
          const untested = new Set(
            plan.cells
              .filter((cell) => unjudged.has(cell.target.id))
              .map((cell) => cell.target.key),
          );
          recordMount(
            canvasBundler,
            capture.canvas && {
              ...capture.canvas,
              diagnostics: capture.canvas.diagnostics.filter((item) => !untested.has(item.id)),
            },
          );
          verdict.checked += judged.checked;
          verdict.ok.push(...judged.ok);
          verdict.problems.push(...judged.problems);
          verdict.inconclusive.push(...judged.inconclusive);
          sheets.push(capture.png);
        }
      } catch (error) {
        const message =
          browserErrorMessage(error) ?? (error instanceof Error ? error.message : String(error));
        return errorResult({ kind: "RenderFailed", message });
      }
      const parts = catalog.entries.filter(
        (entry) => entry.partOf && (entry.identity.app ?? undefined) === app,
      ).length;
      const report = {
        ...(app ? { app } : {}),
        ...(dark ? { dark: true } : {}),
        mounted: unmounted.length === 0,
        ...(unmounted.length > 0
          ? {
              note: `${unmounted.length === batches.length ? "Nothing" : "One sheet's components never"} mounted (${unmounted[0]}), so ${unmounted.length === batches.length ? "no component below was" : "those were not"} drawn from the app's source. Fix the preview entry first (preview_status), then run this again.`,
            }
          : {}),
        checked: verdict.checked,
        ok: verdict.ok,
        problems: verdict.problems,
        ...(verdict.inconclusive.length > 0 ? { inconclusive: verdict.inconclusive } : {}),
        ...(notChecked.length > 0
          ? {
              notChecked,
              notCheckedNote: `${SWEEP_SHEET * SWEEP_MAX_SHEETS} is the most one call mounts. Pass \`ids\` to check any of the rest.`,
            }
          : {}),
        ...(!ids && parts > 0
          ? {
              partsNote: `${parts} ${parts === 1 ? "part" : "parts"} of other components (a \`PanelBody\`, a \`CommandInput\`) ${parts === 1 ? "was" : "were"} not mounted alone: outside their root they throw or draw a line of text. They are checked when a screen composes them.`,
            }
          : {}),
        sheets: sheets.length,
        next:
          verdict.problems.length === 0
            ? verdict.inconclusive.length === 0
              ? "Every component checked renders from the app's source. Look at the sheets all the same: this measures what was mounted, not whether it is legible."
              : `Nothing checked is broken; ${verdict.inconclusive.length} could not be judged from what the check could give ${verdict.inconclusive.length === 1 ? "it" : "them"} — say so rather than calling ${verdict.inconclusive.length === 1 ? "it" : "them"} verified. Look at the sheets all the same: this measures what was mounted, not whether it is legible.`
            : "Fix what the problems share first — one missing stylesheet, provider or theme colour usually explains several — then re-run with `ids` for the ones that were wrong. A component that genuinely can't render here takes a proxy: `add_snippet { proxyFor }`.",
      };
      return image === false
        ? jsonResult(report)
        : {
            content: [
              { type: "text" as const, text: JSON.stringify(report) },
              ...sheets.map((png) => ({
                type: "image" as const,
                data: png.toString("base64"),
                mimeType: "image/png",
              })),
            ],
          };
    },
  );
}

/** As much of a compile error as a reader needs to find it. */
const REASON_CHARS = 300;

/**
 * Why nothing mounted when the browser cannot say: the bundle never reached
 * it. A preview entry that does not parse is the usual cause, and the bundler
 * reports that as a bare "Syntax Error" with no place — so the entry is parsed
 * here, where the line can be named. Anything else is the build's own reason.
 */
async function unmountedReason(
  ctx: MutationContext,
  canvasBundler: CanvasBundler,
  app: string | undefined,
  screen: Screen,
): Promise<string | undefined> {
  const preview = ctx.repo?.preview(app);
  if (preview?.kind === "file") {
    const problem = await previewParseError(preview.path, ctx.folder.root);
    if (problem) return problem;
  }
  const mount = await screenMount(ctx, canvasBundler, screen).catch(() => undefined);
  if (mount?.kind !== "server") return undefined;
  const first =
    mount.bundle?.diagnostics.find((entry) => entry.status === "unavailable")?.errors?.[0] ??
    mount.bundle?.errors[0]?.message;
  return clip(first && !mount.reason.includes(first) ? `${mount.reason}: ${first}` : mount.reason);
}

/** The preview entry's first syntax error, placed by file, line and column. */
async function previewParseError(path: string, root: string): Promise<string | undefined> {
  let source: string;
  try {
    source = await readFile(path, "utf8");
  } catch {
    return undefined;
  }
  try {
    new Bun.Transpiler({ loader: path.endsWith(".ts") ? "ts" : "tsx" }).transformSync(source);
    return undefined;
  } catch (error) {
    const { message, position } = error as {
      message?: string;
      position?: { line: number; column: number; lineText: string } | null;
    };
    const where = relative(root, path).split(sep).join("/");
    const at = position ? `${where}:${position.line}:${position.column}` : where;
    const line = position?.lineText.trim();
    return clip(
      `the preview entry does not compile: ${message ?? String(error)} at ${at}${line ? ` (\`${line}\`)` : ""}`,
    );
  }
}

function clip(text: string): string {
  return text.length > REASON_CHARS ? `${text.slice(0, REASON_CHARS)}…` : text;
}

/** Components per contact sheet, sheets per call, and how few get a full-size sheet. */
const SWEEP_SHEET = 20;
const SWEEP_MAX_SHEETS = 6;
const SWEEP_FULL_SIZE = 8;

/**
 * The library components the app's own files back. In a shadcn app `Button`
 * is `components/ui/button.tsx` — as much the app's as any `StatCard`, and
 * where its custom variants live — but it is the library's by name, so it is
 * on no Repo shelf.
 */
async function libraryTargets(ctx: MutationContext): Promise<SweepTarget[]> {
  const installed = await libraryComponentsFromAppFiles(ctx);
  if (installed.size === 0) return [];
  const config = ctx.folder.config;
  const provider = ctx.defaultProvider as FrameworkAdapter;
  const manifest = await provider.loadManifest();
  const tailwind =
    styleChannelOf(provider, config.styling?.framework).kind === "tailwind-classname";
  return manifest.flatMap((descriptor): SweepTarget[] => {
    if (!installed.has(descriptor.id) || descriptor.category !== "ui") return [];
    if (descriptor.family !== undefined && descriptor.family !== descriptor.id) return [];
    const node = libraryInstance(descriptor, manifest, tailwind);
    if (!node) return [];
    const root = isComponentNode(node) && node.$ref === descriptor.id ? node : null;
    return [
      {
        id: descriptor.id,
        key: descriptor.id,
        node,
        variant: root ? variantPair(descriptor.props, root.props ?? {}, true) : undefined,
        missing: [],
      },
    ];
  });
}

type PreviewStatus = "absent" | "valid" | "incomplete" | "failing";

export function previewNextStep(
  state: PreviewStatus,
  kind: string,
  recipe: boolean,
  unloaded: readonly UnloadedStylesheet[],
  unprocessed: readonly UnprocessedStylesheet[],
  wrappers: readonly { name: string; at: string; expressions: string[] }[] = [],
): string {
  if (state === "incomplete") {
    const parts: string[] = [];
    if (unloaded.length > 0) {
      const sheets = unloaded
        .map((sheet) => `${sheet.specifier} (imported at ${sheet.at})`)
        .join(", ");
      parts.push(
        `Components mount, but the preview entry doesn't load the app's global stylesheet${unloaded.length > 1 ? "s" : ""} ${sheets} — so the app's own classes and the CSS variables they read render as nothing, even inside its components. Adapt suggestedPreviewEntry, which imports ${unloaded.length > 1 ? "them" : "it"}, and call set_preview_entry { source }.`,
      );
    }
    if (unprocessed.length > 0) {
      const sheets = unprocessed.map((sheet) => `${sheet.path} (${sheet.error})`).join(", ");
      parts.push(
        `${unprocessed.length > 1 ? "These stylesheets need" : "This stylesheet needs"} Tailwind processing Velloo can't do: ${sheets}. ${unprocessed.length > 1 ? "They load" : "It loads"} as written, so its plain CSS and variables apply but every rule written with @apply, @tailwind or the app's Tailwind config does not render — use those utilities directly in className instead.`,
      );
    }
    return parts.join(" ");
  }
  if (state === "valid" && kind === "file") {
    return "The preview entry works. Compose with the app's components (list_components' Repo shelves); author proxies (`add_snippet { proxyFor }`) only for components component_status reports as proxy or unavailable.";
  }
  if (state === "valid") {
    return recipe
      ? "A built-in recipe wraps the components, themed from Velloo's tokens. To use the app's own theme, router or data providers instead, adapt suggestedPreviewEntry and call set_preview_entry { source }."
      : wrappers.length > 0
        ? appWrappersMissing(wrappers, kind === "stylesheets")
        : kind === "stylesheets"
          ? "The app's global stylesheets load with no entry written, and components render without a wrapper. Write one with set_preview_entry { source } only if they need a provider."
          : "Components render without a wrapper. Add one with set_preview_entry { source } if they need a provider or global CSS.";
  }
  if (state === "absent") {
    return "No preview entry yet: adapt suggestedPreviewEntry (the app's own providers and stylesheets) and call set_preview_entry { source }.";
  }
  return "The probe failed — fix what `probe` names (usually a missing provider or stylesheet) in the preview entry via set_preview_entry { source }, then re-check.";
}

/**
 * A mount without the app's own providers still succeeds, so "valid" alone
 * read as done — and a theme built in code (MUI's `createTheme`) left every
 * component in the library's defaults: one eval run recreated a page at 0.91
 * where writing that theme into the entry gave 0.99.
 */
function appWrappersMissing(
  wrappers: readonly { name: string; at: string; expressions: string[] }[],
  stylesheetsLoad: boolean,
): string {
  const named = wrappers.map((w) => `${w.name} (${w.at})`).join(", ");
  const coded = wrappers.flatMap((w) => w.expressions.map((prop) => `\`${prop}\` on ${w.name}`));
  return [
    `Components mount without a wrapper${stylesheetsLoad ? " (the app's global stylesheets load on their own)" : ""}, but the app renders them inside ${named}: without ${wrappers.length > 1 ? "them" : "it"} they render without the app's theme and context, in the library's defaults.`,
    ...(coded.length > 0
      ? [
          `The app builds ${coded.join(", ")} in code, which suggestedPreviewEntry can't copy: recreate ${coded.length > 1 ? "them" : "it"} in the entry from where the app makes ${coded.length > 1 ? "them" : "it"}.`,
        ]
      : []),
    "Adapt suggestedPreviewEntry and call set_preview_entry { source } before composing.",
  ].join(" ");
}

/** The same bundle, marked so the frame's own report of it isn't recorded: the sweep records what it judged. */
function unreported(
  bundle: ReturnType<typeof makeCanvasBundle>,
): ReturnType<typeof makeCanvasBundle> {
  return async (...args) => {
    const made = await bundle(...args);
    return made && { ...made, url: `${made.url}&${UNREPORTED_BUNDLE}=1` };
  };
}

async function runProbe(
  ctx: MutationContext,
  jit: TailwindJit,
  bundler: LiveBundler,
  canvasBundler: CanvasBundler,
  entry: RepoCatalogEntry,
  assetOrigin: string | undefined,
) {
  const state = entry.states[0]?.props ?? {};
  const node: ComponentNode = {
    $ref: entry.name,
    $repo: entry.identity,
    props:
      Object.keys(state).length > 0 ? state : entry.acceptsChildren ? { children: entry.name } : {},
  };
  const screen: Screen = {
    id: `probe-${repoKey(entry.identity).length}`,
    name: `${entry.name} probe`,
    tree: node,
  };
  const viewport = defaultViewport(ctx.folder);
  const html = await renderForCapture(ctx, screen, {
    theme: themeByName(ctx.folder, undefined),
    dark: false,
    viewport,
    snapshotCss: await jit.build(),
    liveUrl: makeLiveUrl(ctx, bundler),
    canvasBundle: makeCanvasBundle(ctx, canvasBundler),
    assetOrigin,
  });
  const outcome = await probeCanvasMount({ html, viewport });
  recordMount(canvasBundler, outcome);
  return outcome;
}
