import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  DESIGN_MD_SECTIONS,
  designMdSection,
  markdownSections,
} from "@velloo/codegen/design-md-sections";
import type { DesignFolder } from "./design-folder.ts";
import { type FolderReader, fsFolderReader, readerOf } from "./folder-store.ts";
import { hostAppRootFrom } from "./live/bundle-core.ts";
import { localDesignOf } from "./project-location.ts";

/**
 * The design-system document a folder follows — the repo's `DESIGN.md`.
 *
 * Resolved and read live, never copied in. The file is the repo's, it keeps
 * being edited there, and a snapshot taken at import time would quietly stop
 * matching the rules it claims to state. So nothing here caches: a session
 * that starts with `velloo run` sees whatever the file says at the moment it
 * is asked, including edits made while the daemon is up.
 *
 * Velloo reads the repo's file and never writes it. The folder's own
 * `guidance.md` is the one document it does write — see `design-rules.ts`.
 */

export interface DesignSystemDoc {
  /** Path relative to the design folder, for showing a human. */
  path: string;
  absolutePath: string;
}

/**
 * A design folder's own notes, when it has no repo `DESIGN.md` to follow — a
 * standalone design has nowhere else to state its intent.
 */
export const GUIDANCE_FILENAME = "guidance.md";

const DESIGN_MD_NAMES = ["DESIGN.md", "design.md"];

/**
 * The sections only a design system has. `Overview`, `Layout` and `Components`
 * are just as much an architecture document's headings, so they don't count.
 */
const VISUAL_SECTIONS = ["color", "typograph", "elevation", "shape", "do's", "dos "];

/**
 * Does this file look like a design system, or just share the name?
 *
 * Worth checking: `DESIGN.md` is a common name for an architecture document,
 * and pointing the design agents at someone's database schema would be worse
 * than pointing them at nothing. Spec frontmatter (a `name:` beside color or
 * type tokens) settles it; so does prose with two of the spec's visual
 * sections, which is how the files on designmd.ai are written — they have no
 * frontmatter at all, and the spec says that half is optional.
 */
function looksLikeDesignSystem(text: string): boolean {
  const frontmatter = frontmatterOf(text);
  if (frontmatter && /^name:/m.test(frontmatter) && /^(colors|typography):/m.test(frontmatter)) {
    return true;
  }
  const headings = Object.keys(markdownSections(text)).map((h) => h.toLowerCase());
  const visual = VISUAL_SECTIONS.filter((s) => headings.some((h) => h.startsWith(s)));
  return visual.length >= 2;
}

/** The YAML between the opening `---` and the closing one, or null without frontmatter. */
function frontmatterOf(text: string): string | null {
  const open = /^---\r?\n/.exec(text);
  if (!open) return null;
  const close = text.indexOf("\n---", open[0].length);
  return text.slice(open[0].length, close < 0 ? undefined : close);
}

/**
 * Enough of the file to judge it. Real ones run long — a token block of a few
 * hundred lines is ordinary — so a short prefix cuts the frontmatter off
 * before its fence; this only guards against reading something enormous.
 */
const SNIFF_BYTES = 256 * 1024;

/** The start of a file, or null when it is gone or unreadable. */
function head(reader: FolderReader, absolutePath: string): string | null {
  try {
    return reader.readSync(absolutePath)?.slice(0, SNIFF_BYTES) ?? null;
  } catch {
    return null;
  }
}

/**
 * The folder's own `guidance.md` needs no such caution: the name is Velloo's,
 * so nothing else is filed under it. Any one of the spec's sections is enough
 * — a design that has only stated its rules has still stated them.
 */
function isGuidance(reader: FolderReader, absolutePath: string): boolean {
  const text = head(reader, absolutePath);
  if (text === null) return false;
  const sections = markdownSections(text);
  return DESIGN_MD_SECTIONS.some((section) => designMdSection(sections, section) !== undefined);
}

/**
 * The first `DESIGN.md` in `dirs` that reads as a design system, absolute.
 * `velloo init` looks with it before any design folder exists, so the file it
 * offers is one the folder will go on to follow.
 */
export function findDesignSystemIn(
  dirs: readonly string[],
  reader: FolderReader = fsFolderReader,
): string | null {
  for (const dir of dirs) {
    for (const name of DESIGN_MD_NAMES) {
      const candidate = join(dir, name);
      const text = head(reader, candidate);
      if (text !== null && looksLikeDesignSystem(text)) return candidate;
    }
  }
  return null;
}

/** The app root, or null when an `app:` root has no checkout bound here. */
function appRootOf(folder: DesignFolder): string | null {
  try {
    return hostAppRootFrom(folder.root, folder.config.hostApp);
  } catch {
    return null;
  }
}

/**
 * `config.designSystem.path` for a file, or null when it cannot be one: the
 * schema only admits paths inside the app root.
 */
export function designSystemConfigPath(folder: DesignFolder, absolutePath: string): string | null {
  const appRoot = appRootOf(folder);
  if (appRoot === null) return null;
  const rel = relative(appRoot, absolutePath);
  if (rel === "" || isAbsolute(rel) || rel.split(sep).includes("..")) return null;
  return rel.split(sep).join("/");
}

function doc(folder: DesignFolder, absolutePath: string): DesignSystemDoc {
  return { path: relative(folder.root, absolutePath).split(sep).join("/"), absolutePath };
}

/**
 * The folder's design-system document, or null. An explicit
 * `config.designSystem` wins; the schema has already confined it to the app.
 * Otherwise the conventional places are tried — the app root, the repo the
 * folder sits in, the folder itself — and each file must look the part.
 */
export function designSystemDoc(folder: DesignFolder): DesignSystemDoc | null {
  const appRoot = appRootOf(folder);
  const configured = folder.config.designSystem?.path;
  if (configured !== undefined) {
    return appRoot === null ? null : doc(folder, resolve(appRoot, configured));
  }
  // A local design lives in ~/.velloo, whose parent is nobody's repo.
  const repoDir = localDesignOf(folder.root) ? null : dirname(folder.root);
  const dirs = [...new Set([appRoot, repoDir].filter((d): d is string => d !== null))];
  const reader = readerOf(folder);
  const found = findDesignSystemIn([...dirs, folder.root], reader);
  if (found) return doc(folder, found);
  const guidance = join(folder.root, GUIDANCE_FILENAME);
  return isGuidance(reader, guidance) ? doc(folder, guidance) : null;
}

/** The document's current text, read fresh. Null when it is gone or unreadable. */
export async function readDesignSystemDoc(folder: DesignFolder): Promise<string | null> {
  const found = designSystemDoc(folder);
  if (!found) return null;
  return readerOf(folder)
    .read(found.absolutePath)
    .catch(() => null);
}
