// Subpaths, not the codegen index: this sits under the mutations, which hosts
// other than the daemon load without codegen (see core.ts).
import type { CodegenTarget, EmitCodeOptions } from "@velloo/codegen";
import { frameworkTarget } from "@velloo/codegen/target";
import {
  type ComponentProvider,
  type CssFramework,
  type FrameworkAdapter,
  type PropDescriptor,
  styleChannelOf,
} from "@velloo/provider";
import type { Screen, Snippet } from "@velloo/schema";
import { providerForScreen } from "./extensions/registry.ts";

/**
 * What emitting a screen needs to know about its framework — resolved in one
 * place so the MCP tool, the CLI's `velloo emit` and the tests can't drift into
 * three different answers.
 */

/**
 * A provider's codegen target, read off its own manifest. Every framework gets
 * one on the same terms: the ids it owns are the ones it declares (`source` is
 * anything but `"velloo"` — the reused helpers belong to the velloo primitives),
 * each component's JSX identifier is its `nativeExport` when the two differ, and
 * provisioning is its `registryName` when the library ships components as
 * installable files (shadcn) or its `codegenModule` when the app installs the
 * library whole (MUI, antd, chakra). A unit the provider's `catalog()` reports
 * as already installed in the host app is provisioned as present, so emit never
 * tells the agent to `shadcn add` a file the app already has.
 *
 * A provider whose every component is a velloo primitive (`none`) owns nothing
 * here, which is the right answer rather than a special case: its `Card` and
 * `Button` lower to plain HTML like the rest of the velloo set.
 */
export async function codegenTargetFor(provider: FrameworkAdapter): Promise<CodegenTarget> {
  const module = provider.codegenModule;
  const manifest = await provider.loadManifest();
  const catalog = provider.catalog ? await provider.catalog().catch(() => []) : [];
  const installed = new Set(catalog.filter((e) => e.installed).map((e) => e.id));
  return frameworkTarget(
    manifest
      .filter((c) => c.source !== "velloo")
      .map((c) => ({
        id: c.id,
        ...(c.nativeExport ? { jsxName: c.nativeExport } : {}),
        ...(c.registryName ? { install: c.registryName } : {}),
        ...(installed.has(c.id) ? { installed: true } : {}),
        ...(module ? { module } : {}),
        ...nativePropsOf(c.props),
      })),
  );
}

/** The props a descriptor emits under the framework's own name, if any. */
function nativePropsOf(props: readonly PropDescriptor[]): {
  nativeProps?: Record<string, string>;
} {
  const renamed = props.filter((p) => p.nativeName !== undefined && p.nativeName !== p.name);
  if (renamed.length === 0) return {};
  return { nativeProps: Object.fromEntries(renamed.map((p) => [p.name, p.nativeName as string])) };
}

export interface EmitFrameworkContext {
  /**
   * The framework's half of `emitCode` / `emitSnippet`'s options — its codegen
   * target, and `inlineStyle` when the velloo primitives lower to inline
   * `style` rather than Tailwind classes. Spread into the call as-is.
   */
  emit: Pick<EmitCodeOptions, "target" | "inlineStyle">;
  /** Tailwind class diagnostics apply — the screen's classes are utilities. */
  tailwind: boolean;
  /** The adapter emits native markup instead of JSX (`emitHtml`). */
  html: boolean;
}

/** Resolve a screen or snippet's framework context for emit. */
export async function emitFrameworkContextFor(
  thing: Pick<Screen, "library"> | Pick<Snippet, "library">,
  providers: Record<string, ComponentProvider>,
  defaultProvider: ComponentProvider,
  folderCss?: CssFramework,
): Promise<EmitFrameworkContext> {
  // Every provider is a `FrameworkAdapter`; the adapter-only fields are all
  // optional, so an adapter that declares none of them reads as absent.
  const provider: FrameworkAdapter = providerForScreen(thing, providers, defaultProvider);
  const channel = styleChannelOf(provider, folderCss).kind;
  return {
    emit: {
      target: await codegenTargetFor(provider),
      ...(channel === "style" ? { inlineStyle: true } : {}),
    },
    tailwind: channel === "tailwind-classname",
    html: provider.codegenFormat === "html",
  };
}
