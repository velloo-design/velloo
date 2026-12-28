import type { IntentPrice } from "@velloo/protocol";
import { apiFetch } from "../backend.ts";
import { postJson } from "./http.ts";

export type { IntentPrice };

/** Mirrors `GeneratedAsset` in @velloo/schema — the folder's assets.json. */
export interface GeneratedAsset {
  prompt: string;
  intent: string;
  aspect?: string;
  width?: number;
  height?: number;
  generatedAt: string;
  reference?: string[];
  replaces?: string;
}

export interface GenerateRequest {
  prompt: string;
  intent: string;
  aspect?: string | undefined;
  reference?: string[] | undefined;
  replaces?: string | undefined;
}

export interface GenerateResult {
  assetPath: string;
  url: string;
  intent: string;
  cost: string;
  chargedMicros: number;
  balanceMicros: number;
  width?: number | undefined;
  height?: number | undefined;
}

/**
 * The cloud's intent catalogue with live prices. Read fresh each time the
 * picker opens so a repricing on the server shows up straight away; an empty
 * list just means no prices to show, never a broken picker.
 */
export async function fetchIntents(): Promise<IntentPrice[]> {
  const res = await apiFetch("/api/assets/intents");
  if (!res.ok) return [];
  return ((await res.json()) as { intents?: IntentPrice[] }).intents ?? [];
}

/** Delete a generated asset and forget its provenance. Refused while in use. */
export function deleteAsset(assetPath: string): Promise<{ deleted: string }> {
  return postJson<{ deleted: string }>("/api/assets/delete", { assetPath });
}

/** Provenance for every asset velloo generated in this folder, keyed by path. */
export async function fetchGeneratedAssets(): Promise<Record<string, GeneratedAsset>> {
  const res = await apiFetch("/api/assets");
  if (!res.ok) throw new Error(`assets: ${res.status}`);
  return ((await res.json()) as { generated: Record<string, GeneratedAsset> }).generated;
}

/**
 * Generate one image against the user's credit balance. Errors carry the
 * cloud's own agent-facing message (sign in, top up, retry), so call-sites
 * should surface it verbatim rather than substituting their own.
 */
export function generateAsset(req: GenerateRequest): Promise<GenerateResult> {
  return postJson<GenerateResult>("/api/assets/generate", req);
}

/** One file in the folder's assets/ store, as `list_assets` lists it. */
export interface FolderAsset {
  url: string;
  bytes: number;
  usedBy: string[];
  generated?: { prompt: string; intent: string; generatedAt: string };
}

/** Every file in the folder's assets/ store, for the image pane's reference picker. */
export async function fetchFolderAssets(): Promise<FolderAsset[]> {
  const res = await apiFetch("/api/assets/files");
  if (!res.ok) throw new Error(`assets: ${res.status}`);
  return ((await res.json()) as { assets: FolderAsset[] }).assets;
}

/** The daemon's `MAX_UPLOAD_BYTES`: a bigger file would only be read, sent and refused. */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

const readAsBase64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    // A data URL is "data:<mime>;base64,<payload>"; the route takes the payload.
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error ?? new Error(`Couldn't read ${file.name}`));
    reader.readAsDataURL(file);
  });

/**
 * Store a file from the person's disk in assets/, through `upload_asset`'s
 * path. A name already taken gets a fresh one rather than replacing that file.
 */
export async function uploadAssetFile(
  file: File,
): Promise<{ assetPath: string; url: string; bytes: number }> {
  return postJson("/api/assets/upload", { filename: file.name, data: await readAsBase64(file) });
}
