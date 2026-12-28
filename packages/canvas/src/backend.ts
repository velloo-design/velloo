/**
 * Where the canvas gets its design from.
 *
 * Locally that is the velloo daemon: same-origin `/api/*`, a `/ws` socket for
 * live updates, frames from `/api/render/*`, and every local surface
 * (publishing, cloud setup, signing in, self-update). Velloo cloud serves
 * this same canvas against its own backend, so a host page can set
 * `window.__VELLOO_BACKEND__` before the canvas boots:
 *
 * - `apiBase` — prefixed to every `/api/*` path;
 * - `frameUrl` — turns a frame's `/api/render/*` path into the URL to load
 *   (the cloud's frames live on another origin and carry a token). Without it
 *   frames load from the daemon's render origin (`render-origin.ts`);
 * - `frameSandbox` — the frames' `sandbox` attribute, for frames that run an
 *   uploaded component bundle;
 * - `events` — server-sent events instead of the socket;
 * - `requestHeaders` — added to every API request (the cloud's edits name the
 *   version they were made against);
 * - `capabilities` — local-only surfaces to hide;
 * - `onResponse` / `onEvent` — see every API response and live-update frame,
 *   so the host can follow what version of the design the canvas is showing.
 *
 * With nothing set the canvas behaves exactly as it does against the daemon.
 */

interface CanvasCapabilities {
  /** Publish boards as share links, and manage published boards. */
  publish: boolean;
  /** "Design in the cloud": set this design up in Velloo cloud from the repository. */
  cloudSetup: boolean;
  /** Sign in to and out of Velloo cloud from the account menu. */
  accountSignIn: boolean;
  /** Offer to update Velloo itself. */
  updates: boolean;
  /** Export screens and code to files. */
  export: boolean;
  /** Send feedback about Velloo from the canvas. */
  feedback: boolean;
  /** Sketchbooks, which draw and build on the design from the daemon. */
  sketchbook: boolean;
  /** Generate, edit and pick images, which are files in the design folder on this computer. */
  images: boolean;
  /**
   * The Agent tab's agents are CLIs on this computer (Codex, Claude Code, ACP
   * agents). Off in the cloud, where the one agent is Velloo's own.
   */
  localAgents: boolean;
}

export interface CanvasBackend {
  apiBase: string;
  frameUrl?: ((renderPath: string) => string) | undefined;
  frameSandbox?: string | undefined;
  events: { kind: "ws" } | { kind: "sse"; url: string };
  requestHeaders?: (() => Record<string, string>) | undefined;
  onResponse?: ((res: Response) => void) | undefined;
  onEvent?: ((data: unknown) => void) | undefined;
  capabilities: CanvasCapabilities;
}

export type CanvasBackendConfig = Partial<Omit<CanvasBackend, "capabilities">> & {
  capabilities?: Partial<CanvasCapabilities>;
};

declare global {
  interface Window {
    __VELLOO_BACKEND__?: CanvasBackendConfig;
  }
}

const LOCAL: CanvasBackend = {
  apiBase: "",
  events: { kind: "ws" },
  capabilities: {
    publish: true,
    cloudSetup: true,
    accountSignIn: true,
    updates: true,
    export: true,
    feedback: true,
    sketchbook: true,
    images: true,
    localAgents: true,
  },
};

function resolve(config: CanvasBackendConfig | undefined): CanvasBackend {
  if (!config) return LOCAL;
  return {
    ...LOCAL,
    ...config,
    capabilities: { ...LOCAL.capabilities, ...config.capabilities },
  };
}

/** The backend this canvas runs against. Tests swap it with `setCanvasBackend`. */
export let backend: CanvasBackend = resolve(
  typeof window === "undefined" ? undefined : window.__VELLOO_BACKEND__,
);

export function setCanvasBackend(config: CanvasBackendConfig | undefined): void {
  backend = resolve(config);
}

/** An `/api/*` path as this backend serves it; anything else passes through. */
export function apiUrl(path: string): string {
  return path.startsWith("/api/") ? `${backend.apiBase}${path}` : path;
}

/** Headers every API request carries for this backend. */
function apiHeaders(): Record<string, string> {
  return backend.requestHeaders?.() ?? {};
}

/** `fetch` against this backend: its API base and headers on every `/api/*` request. */
export function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  for (const [name, value] of Object.entries(apiHeaders())) {
    if (!headers.has(name)) headers.set(name, value);
  }
  return fetch(apiUrl(path), { ...init, headers }).then((res) => {
    backend.onResponse?.(res);
    return res;
  });
}
