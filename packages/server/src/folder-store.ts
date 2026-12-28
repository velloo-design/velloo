import { readFileSync } from "node:fs";
import { readdir, readFile, rename, rm } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { writeJsonAtomic, writeText } from "./fs.ts";

/**
 * Where a design folder's bytes live. The daemon reads and writes files under
 * the folder's root. A host without a working tree — Velloo cloud, which holds
 * a design as versions of a file map — loads the folder from memory and
 * collects each mutation's writes as a changeset for its next version, through
 * the same mutations. Paths are absolute, under the folder's root.
 */
export interface FolderStore {
  writeJson(path: string, value: unknown): Promise<void>;
  /** A text file the folder holds as text: custom CSS, design rules. */
  writeText(path: string, text: string): Promise<void>;
  remove(path: string): Promise<void>;
  /**
   * Move a file. Only a rename that changes letter case needs this rather than
   * write-then-remove: on a disk that ignores case they are one file.
   */
  rename(from: string, to: string): Promise<void>;
}

const fsFolderStore: FolderStore = {
  writeJson: writeJsonAtomic,
  writeText,
  remove: (path) => rm(path, { force: true }),
  rename: (from, to) => rename(from, to),
};

export const storeOf = (folder: { store?: FolderStore | undefined }): FolderStore =>
  folder.store ?? fsFolderStore;

/** The files under `root` as folder-relative paths with forward slashes. */
const relativeTo = (root: string, path: string) => relative(root, path).split(sep).join("/");

/**
 * A store that writes nothing and remembers what would have changed:
 * folder-relative path → the file's new text, or null for a removal. Writes
 * serialize exactly as the daemon's files do, so a changeset replays to the
 * same bytes.
 */
export function collectingFolderStore(root: string): {
  store: FolderStore;
  changes: Map<string, string | null>;
} {
  const changes = new Map<string, string | null>();
  return {
    changes,
    store: {
      writeJson: async (path, value) => {
        changes.set(relativeTo(root, path), `${JSON.stringify(value, null, 2)}\n`);
      },
      writeText: async (path, text) => {
        changes.set(relativeTo(root, path), text);
      },
      remove: async (path) => {
        changes.set(relativeTo(root, path), null);
      },
      // The caller writes the new file next; in a file map the old one simply goes.
      rename: async (from) => {
        changes.set(relativeTo(root, from), null);
      },
    },
  };
}

/** How a design folder is read when it loads. */
export interface FolderReader {
  /** The file's text, or null when there is none. */
  read(path: string): Promise<string | null>;
  /** `read`, for the callers that can't wait. */
  readSync(path: string): string | null;
  /** A directory's entry names, or null when there is no such directory. */
  list(dir: string): Promise<string[] | null>;
}

const missing = (err: unknown) => (err as NodeJS.ErrnoException).code === "ENOENT";

export const fsFolderReader: FolderReader = {
  async read(path) {
    try {
      return await readFile(path, "utf8");
    } catch (err) {
      if (missing(err)) return null;
      throw err;
    }
  },
  readSync(path) {
    try {
      return readFileSync(path, "utf8");
    } catch (err) {
      if (missing(err)) return null;
      throw err;
    }
  },
  async list(dir) {
    try {
      return await readdir(dir);
    } catch (err) {
      if (missing(err)) return null;
      throw err;
    }
  },
};

/** A design folder held in memory: folder-relative path → file text. */
export function memoryFolderReader(root: string, files: ReadonlyMap<string, string>): FolderReader {
  const base = resolve(root);
  return {
    read: async (path) => files.get(relativeTo(base, path)) ?? null,
    readSync: (path) => files.get(relativeTo(base, path)) ?? null,
    async list(dir) {
      const prefix = relativeTo(base, dir);
      const names = new Set<string>();
      for (const path of files.keys()) {
        if (!path.startsWith(`${prefix}/`)) continue;
        const name = path.slice(prefix.length + 1).split("/")[0];
        if (name) names.add(name);
      }
      return names.size > 0 ? [...names] : null;
    },
  };
}

/** How a folder's files are read after it loaded: the reader it loaded with. */
export const readerOf = (folder: { reader?: FolderReader | undefined }): FolderReader =>
  folder.reader ?? fsFolderReader;
