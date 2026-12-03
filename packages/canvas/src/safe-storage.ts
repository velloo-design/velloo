/**
 * The canvas's one way into `localStorage`.
 *
 * Every preference kept there is a convenience, but merely naming the global
 * can throw: where site data is blocked, `window.localStorage`'s getter raises a
 * SecurityError — `typeof localStorage` included — and several of these reads
 * run while the store is created, where an exception takes the whole canvas
 * down. Here a blocked or missing store reads as empty and writes go nowhere,
 * so a preference that can't be kept still applies to this session.
 */

function store(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function storageGet(key: string): string | null {
  try {
    return store()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function storageSet(key: string, value: string): void {
  try {
    store()?.setItem(key, value);
  } catch {
    // Unpersisted: blocked, or over quota.
  }
}

export function storageRemove(key: string): void {
  try {
    store()?.removeItem(key);
  } catch {
    // Nothing to forget where nothing could be kept.
  }
}

/** Every stored key starting with `prefix`. */
export function storageKeys(prefix: string): string[] {
  try {
    const s = store();
    if (!s) return [];
    const keys: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const key = s.key(i);
      if (key?.startsWith(prefix)) keys.push(key);
    }
    return keys;
  } catch {
    return [];
  }
}

/** A stored JSON value, or null when it is missing or malformed. */
export function storageGetJson(key: string): unknown {
  const raw = storageGet(key);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}
