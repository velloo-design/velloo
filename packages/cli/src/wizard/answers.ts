/**
 * Typed answers shape the wizard produces and `init.ts` consumes. Each
 * field here corresponds to one prompt in the interactive flow and one
 * `--flag` in non-interactive mode.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { SketchbookPage, SketchbookScope } from "@velloo/schema";
import type { AgentWiring } from "../connect/index.ts";
import type { ScannedRoute } from "../scan/types.ts";

export type LibraryId = "shadcn-upstream" | "none" | "html" | "mui" | "antd" | "chakra";

/**
 * Where the library's component sources live.
 *
 *   "binary"  — bundled with the velloo binary (no install). Init never
 *               writes components to disk, so every fresh folder records
 *               `binary`; the real upstream install is deferred to the
 *               post-init agent step (see `WizardAnswers.componentsRelative`).
 *   "in-repo" — components live in the user's app (written later, by the agent).
 *   "cache"   — copied to `~/.velloo/<projectId>/components/` (legacy).
 */
export type LibrarySource = "binary" | "in-repo" | "cache";

/**
 * What init scaffolds into the design folder.
 *
 * The setup page's starts map onto `redesign-screen`, `component`, `custom`,
 * `sketchbook`, `sample` and `blank`; `scan` remains for `--start=scan` (legacy multi-route).
 */
export type InitialContent =
  | "sample"
  | "blank"
  | "scan"
  | "redesign-screen"
  | "component"
  | "custom"
  | "sketchbook";

/** What `scan` detected about the host app — surfaced to the user and the agent handoff. */
export interface DetectedHost {
  /** A shadcn `components.json` was found. */
  shadcn: boolean;
  /** shadcn style (`new-york` / `default`) from components.json, if present. */
  shadcnStyle?: string | undefined;
  /** Host Tailwind major version, or null if undetectable. */
  tailwindMajor: 3 | 4 | null;
  /** Resolved path to the host's global stylesheet, if found. */
  globalsCssPath?: string | undefined;
  /**
   * Resolved path to a Google Labs `DESIGN.md` at the app or repo root, if one
   * reads as a design system. The wizard offers it as the theme source ahead
   * of the stylesheet.
   */
  designMdPath?: string | undefined;
  /**
   * The host's UI framework, inferred from dependencies — drives which adapter
   * a scanned folder defaults to (the "existing project" flow). `mui` / `antd`
   * / `chakra` ⇒ that framework is installed; `shadcn` ⇒ a shadcn
   * `components.json` is present; undefined ⇒ none of them, so the caller
   * keeps the explicit/default library.
   */
  uiLibrary?: "shadcn" | "html" | "mui" | "antd" | "chakra" | undefined;
  /**
   * A UI framework velloo doesn't adapt yet (Mantine, NextUI, …), by
   * display name. Set only when no supported framework was found. The scan
   * flow falls back to the no-framework adapter for primitives; the app's own
   * components render as repository components. Undefined ⇒ no unsupported
   * framework detected.
   */
  unsupportedUi?: string | undefined;
}

export interface WizardAnswers {
  /**
   * Absolute path to the user's app root — where Velloo is being installed.
   * The init positional arg, or the current directory when omitted.
   */
  appRoot: string;
  /**
   * Absolute path the scan reads from — `appRoot` for most apps, but a nested
   * UI folder (e.g. `web/frontend`) when the app lives in a subfolder, picked
   * by `--scan-dir` or auto-discovery. Velloo still installs at `appRoot`;
   * only route detection + theme import use this. Equals `appRoot` off the
   * scan flow.
   */
  scanRoot: string;
  /** Absolute path to the design folder being created (under the directory init ran in). */
  folder: string;
  library: LibraryId;
  source: LibrarySource;
  /**
   * Subfolder inside the app where upstream components will live, relative
   * to `appRoot` (e.g. `src/components/ui`). Only meaningful for upstream;
   * the actual write happens post-init so init never touches the app.
   */
  componentsRelative: string;
  initialContent: InitialContent;
  /**
   * Typed screen name for `redesign-screen` when the user didn't pick a
   * scanned route (or to override the display name).
   */
  screenName?: string | undefined;
  /** For `sketchbook` in an app: the page picked to redesign, when one was. */
  sketchbookPage?: SketchbookPage | undefined;
  /** For `sketchbook`: something new for the app, in the person's words. */
  sketchbookRequest?: string | undefined;
  /** For `sketchbook`: a component or region to redesign, the rest of its page kept. */
  sketchbookComponent?: string | undefined;
  /** For `sketchbook` on something the app has: `layout` keeps its palette and type. */
  sketchbookScope?: SketchbookScope | undefined;
  /** For `custom` scope: what to change, in the person's words. */
  sketchbookChanges?: string | undefined;
  /** Free-text target for `component` redesign. */
  componentDescription?: string | undefined;
  /** Free-text job for `custom` mode. */
  customRequest?: string | undefined;
  /**
   * A live site to design from. The setup page opens a capture window on it
   * before the canvas; when nothing was captured there, the agent starts with
   * a capture session of its own.
   */
  captureUrl?: string | undefined;
  /** Pages captured from `captureUrl` before the agent started, by URL. */
  captured?: string[] | undefined;
  /** Built-in theme preset id. Undefined → the default sample theme. */
  themePreset?: string | undefined;
  /**
   * Whether a detected DESIGN.md seeds the theme. The wizard asks; `false`
   * keeps the stylesheet / preset path, and `--no-design-md` answers up front.
   */
  useDesignMd?: boolean | undefined;
  /**
   * The host app's stack (see `wizard/stacks.ts`). Sets
   * `codegen.componentsAlias` in the folder config so `emit_code` mentions
   * imports under the alias the app actually uses. Undefined ⇒ codegen's
   * `@/components/ui` default.
   */
  stack?: string | undefined;
  /** Host detection result (populated for scan / redesign-screen from routes). */
  detected?: DetectedHost | undefined;
  /**
   * Routes chosen for redesign-screen or legacy scan. Interactive redesign
   * keeps at most one; non-interactive `--start=scan` may keep every route.
   */
  selectedRoutes?: ScannedRoute[] | undefined;
  /**
   * Cloud feedback opt-in, set by the interactive wizard only after the user
   * signs in. `contactOk` records consent to be contacted about the feedback.
   * Absent ⇒ feedback disabled (and always so on the non-interactive path).
   */
  feedback?: { enabled: boolean; contactOk: boolean } | undefined;
  /**
   * Agent-wiring choices, asked early in the wizard (config before content)
   * but applied by init only after the scaffold is written — cancelling the
   * wizard must still mean no files were touched. Absent under --no-connect
   * and on the non-interactive path (which wires the project defaults).
   */
  agentWiring?: AgentWiring | undefined;
}

/**
 * Is there an app here for the design to match? Then setting the design up
 * for it is the first thing worth asking an agent to do. The app may be nested
 * below the directory init ran in (`web/` in a repo with no package.json of
 * its own), which is where `scanRoot` then points. The welcome sample matches
 * no app: it is Velloo's travel app in its own theme, and setting it up would
 * paint it in the app's.
 */
export function hasAppToMatch(
  answers: Pick<WizardAnswers, "appRoot" | "scanRoot" | "detected" | "initialContent">,
): boolean {
  if (answers.initialContent === "sample") return false;
  const detected = answers.detected;
  return (
    existsSync(join(answers.appRoot, "package.json")) ||
    existsSync(join(answers.scanRoot, "package.json")) ||
    Boolean(detected?.globalsCssPath || detected?.uiLibrary || detected?.unsupportedUi)
  );
}
