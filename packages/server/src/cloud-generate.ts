import { readFile } from "node:fs/promises";
import { isAbsolute, join, normalize, relative, resolve } from "node:path";
import {
  type CloudError,
  cloudFailure,
  cloudFetch,
  cloudJson,
  describeCloudError,
  formatCredits,
  GENERATE_STREAM_TYPE,
  GenerateResponseSchema,
  GenerateStreamLineSchema,
  type ImageModels,
  ImageModelsResponseSchema,
  IntentCatalogResponseSchema,
  type IntentPrice,
  insecureCloudUrl,
  invalidRequest,
  loggedOut,
  protocolViolation,
  readFailure,
  SKETCHBOOK_KIND_LABELS,
  type SketchbookKinds,
  unreachable,
} from "@velloo/protocol";
import { err, ok, type Result } from "@velloo/result";
import { svgLooksActive } from "@velloo/schema";
import { recordGeneratedAssets } from "./assets-store.ts";
import { type CloudAuth, currentToken, isLoopbackCloudUrl, isSecureCloudUrl } from "./cloud.ts";
import { askToSignIn } from "./free-account.ts";
import { pngSize, storeAsset, storeAssetAt } from "./fs.ts";

/**
 * Hosted asset generation: POST /v1/assets/generate on velloo-cloud,
 * metered against the account's credit balance. The caller names an INTENT —
 * what the artwork is for — and the cloud picks the model; that seam is why
 * this module carries no model names or prices, and why nothing here reports
 * which model ran: the intent is the contract, and the cloud must stay free to
 * re-point one at a different checkpoint without a velloo release. The cloud returns each result
 * as a base64 data URL; this module decodes them and lands the files in the
 * folder's `assets/` store exactly like `upload_asset` does (same naming, same
 * layout), so the returned `/assets/<name>` URL goes into `<Image src>` — or,
 * for SVG, the decoded markup into `<SVG content>`. Raster results also carry
 * their pixel `width`/`height`, because `<Image>` fills its parent: without a
 * matching `aspect` (or a sized box) it lays out at zero height, which is the
 * one way a paid, fully successful generation can still show nothing.
 *
 * Every failure maps to ONE agent-facing message: the cloud's `message` fields
 * are written for agents, so they pass through verbatim, plus a one-line hint
 * naming the way out (log in, top up, wait, retry). Nothing here throws across
 * the boundary.
 */

/**
 * What the artwork is for, by name ("photo", "vector", …). The cloud owns the
 * list, each intent's shapes and limits, and the model behind it, and may
 * change any of them without a velloo release (`GET /v1/assets/intents`). An
 * unknown intent, a shape the intent doesn't take or a prompt past its limit is
 * a 400 whose message says what would work, passed through verbatim.
 */
type Intent = string;
type Aspect = string;

type GenerateKind = "image" | "svg";

export interface GenerateAssetRequest {
  prompt: string;
  intent: Intent;
  /** Cloud defaults per intent (16:9 for photo, 1:1 for icon/vector, …). */
  aspect?: Aspect | undefined;
  /** Variants to generate, 1..4. Each is charged. */
  count?: number | undefined;
  /**
   * Existing assets to work from, as folder-relative paths ("assets/hero.png")
   * or canvas URLs ("/assets/hero.png"). `edit`/`cutout`/`upscale` require one;
   * `photo`/`illustration`/`graphic` accept them as style guidance.
   */
  reference?: string[] | undefined;
  /** Filename stem for `assets/<stem>.<png|svg>`; defaults to the generation id. */
  filename?: string | undefined;
  /**
   * The asset this generation replaces, recorded in the provenance store.
   * Set by the canvas's regenerate action; agents don't pass it.
   */
  replaces?: string | undefined;
}

interface GeneratedAssetFile {
  assetPath: string;
  url: string;
  bytes: number;
  kind: GenerateKind;
  /** Pixel dimensions (raster only) — what `<Image>` must be sized to. */
  width?: number;
  height?: number;
  /** Decoded SVG markup, ready for `<SVG content>` (svg only). */
  content?: string;
}

export interface GeneratedAsset {
  /** Every stored file, in the order the cloud returned them. */
  assets: GeneratedAssetFile[];
  intent: Intent;
  chargedMicros: number;
  balanceMicros: number;
  /** e.g. "cost 38 credits, balance 11,750 credits" — surfaced verbatim in the tool result. */
  cost: string;
  /** Convenience mirror of assets[0], the common single-result case. */
  assetPath: string;
  url: string;
  kind: GenerateKind;
  width?: number;
  height?: number;
  content?: string;
}

/**
 * Generation fails the same five ways every other cloud call does, so it uses
 * the same union. It used to declare its own — `LoggedOut | Unreachable |
 * CloudRejected | BadResponse | BadRequest` — which was four fifths of
 * `CloudError` under different names, written that way only because the union
 * lived in the CLI where this package could not reach it.
 */
export type GenerateAssetError = CloudError;

/**
 * How long the daemon waits for one generation. It must outlast velloo-cloud's
 * own deadline with room for the reply — the cloud charges for an image it
 * receives, so a daemon that gives up first loses an image that was paid for:
 * 11 minutes against a hosted cloud (its deadline is 10), 35 against one on
 * this machine (30 there: its stand-in draws one image at a time, and a queue
 * of them under load takes that long). VELLOO_IMAGE_TIMEOUT_MINUTES overrides
 * either; set the cloud's ASSETGEN_DEADLINE_MINUTES below it.
 */
export function generationTimeoutMs(
  cloudUrl: string,
  env: Record<string, string | undefined> = process.env,
): number {
  const minutes = Number(env.VELLOO_IMAGE_TIMEOUT_MINUTES);
  if (Number.isFinite(minutes) && minutes > 0) return Math.round(minutes * 60_000);
  return (isLoopbackCloudUrl(cloudUrl) ? 35 : 11) * 60_000;
}

/** Reference images travel inline; the cloud caps each at 4 MB. */
const MAX_REFERENCE_BYTES = 4 * 1024 * 1024;
const MAX_REFERENCES = 3;

const REFERENCE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
};

const NOT_AVAILABLE =
  "This velloo-cloud server can't generate images (it has no image provider set up). Nothing was charged.";

/** One-line, actionable follow-up per failure status (appended after the cloud's message). */
const HINTS: Record<number, string> = {
  400: "Fix the arguments and retry — nothing was generated or charged.",
  // No 401: `cloudFailure` classifies that as `LoggedOut`, which carries its
  // own "run `velloo login`" sentence and never reaches this table.
  402: "Ask the user to top up credits before retrying.",
  404: NOT_AVAILABLE,
  429: "The limit is per-account per minute — wait a minute, then retry.",
  503: NOT_AVAILABLE,
};

/**
 * A network failure that happened before the request left: the connection was
 * refused or the host didn't resolve. Bun puts the code first in the message.
 */
function neverArrived(detail: string): boolean {
  return /^(ECONNREFUSED|ConnectionRefused|FailedToOpenSocket|ENOTFOUND|EAI_AGAIN)\b/.test(detail);
}

/**
 * The agent-facing sentence for a failed generation.
 *
 * Not `describeCloudError`: that renders for a person at a terminal ("run
 * `velloo login`"), while this is read by an agent deciding whether to retry,
 * ask the user for credit, or give up — and the cloud's own `message` fields
 * are already written for that reader, so they pass through verbatim with one
 * hint appended.
 */
export function describeGenerateFailure(error: GenerateAssetError): string {
  // Whether the account was charged is the first thing an agent needs to know
  // before deciding to retry. A request that never arrived cannot have been; one
  // whose connection broke or timed out may have been, because velloo-cloud
  // debits the wallet before it calls the image model.
  if (error.kind === "Unreachable") {
    return neverArrived(error.detail)
      ? `${describeCloudError(error)}. Nothing was generated or charged.`
      : `${describeCloudError(error)}. The request reached velloo-cloud before the connection broke, so it may have been charged without an image coming back: tell the user before retrying.`;
  }
  if (error.kind === "LoggedOut") {
    return `${error.detail ?? "Not signed in to velloo-cloud"}. ${askToSignIn()} Nothing was generated or charged.`;
  }
  if (error.kind !== "HttpFailure") return describeCloudError(error);
  // velloo-cloud's own failures carry a message. A bare 5xx on the POST came
  // from something in front of it (a proxy, a crashed worker) and may have come
  // after the debit; on a read (the model list) nothing was ever charged.
  if (error.operation === "generation" && error.detail === "unknown" && error.status >= 500) {
    return `velloo-cloud returned HTTP ${error.status} without a generation result, so it may have been charged without an image coming back. Check your credit balance before retrying.`;
  }
  const hint = HINTS[error.status];
  // The cloud's messages don't reliably end in punctuation, and run together
  // "…as a data URI Fix the arguments" reads as one mangled sentence.
  // `readFailure`'s "unknown" means the cloud sent no message at all (a proxy
  // page, a bare 500) — the status is then the only thing worth saying.
  // velloo-cloud's public 503 only says the intent "isn't available right
  // now"; the hint says why, and the two together read as a stutter.
  if (error.status === 503 && /isn't available right now\.?$/.test(error.detail.trim())) {
    return NOT_AVAILABLE;
  }
  const detail =
    error.detail === "unknown"
      ? `velloo-cloud failed ${error.operation === "generation" ? "the generation request" : error.operation} (${error.status}).`
      : error.detail.trimEnd();
  const sentence = /[.!?]$/.test(detail) ? detail : `${detail}.`;
  return hint ? `${sentence} ${hint}` : sentence;
}

const DATA_URL = /^data:image\/(png|svg\+xml);base64,([A-Za-z0-9+/=\s]+)$/;
/** A sketchbook image: the cloud sends mood boards and mocks as JPEG (older clouds as PNG). */
const RASTER_DATA_URL = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=\s]+)$/;

/** Pixel size from a JPEG's start-of-frame marker, or null when there is none. */
function jpegSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1] as number;
    const length = bytes.readUInt16BE(i + 2);
    // SOF0–SOF15, less the DHT/JPG/DAC markers that share the range.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) };
    }
    i += 2 + length;
  }
  return null;
}

/**
 * Defense-in-depth on the cloud's sanitized SVG. Generated markup is remote
 * input that ends up executing-capable in two local spots: inlined into the
 * canvas via `<SVG content>` (dangerouslySetInnerHTML) and served from the
 * canvas origin under /assets/ (script-inert CSP there, see server/index.ts).
 * The cloud sanitizes before returning; this gate REFUSES anything that still
 * looks active rather than trying to repair it — a false positive just means
 * regenerating or authoring locally.
 */
// Detector lives in @velloo/schema (shared with the render boundary, codegen
// emit, and the asset store); re-exported so this module's reject gate below
// and existing importers still resolve it from cloud-generate.
export { svgLooksActive };

/**
 * Read a reference image out of the design folder and encode it for transport.
 * Paths are confined to the folder: a reference is agent-supplied and must not
 * become a way to exfiltrate an arbitrary file to the cloud.
 */
async function encodeReference(
  root: string,
  ref: string,
): Promise<Result<string, GenerateAssetError>> {
  // A leading slash is the canvas URL form ("/assets/hero.png"), not a
  // filesystem root — strip it BEFORE the absolute-path check, and let the
  // containment check below be the actual guard.
  const cleaned = ref.replace(/^\/+/, "");
  if (isAbsolute(cleaned) || normalize(cleaned).startsWith("..")) {
    return err(
      invalidRequest(
        `Reference "${ref}" is outside the design folder — pass a folder-relative path like "assets/hero.png".`,
      ),
    );
  }
  const full = resolve(join(root, cleaned));
  const rel = relative(resolve(root), full);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    return err(
      invalidRequest(
        `Reference "${ref}" is outside the design folder — pass a folder-relative path like "assets/hero.png".`,
      ),
    );
  }
  const ext = (full.split(".").pop() ?? "").toLowerCase();
  const mime = REFERENCE_MIME[ext];
  if (!mime) {
    return err(
      invalidRequest(
        `Reference "${ref}" isn't a supported image (expected ${Object.keys(REFERENCE_MIME).join(", ")}).`,
      ),
    );
  }
  let bytes: Buffer;
  try {
    bytes = await readFile(full);
  } catch {
    return err(invalidRequest(`Reference "${ref}" doesn't exist in this design folder.`));
  }
  if (bytes.length > MAX_REFERENCE_BYTES) {
    return err(
      invalidRequest(
        `Reference "${ref}" is ${(bytes.length / (1024 * 1024)).toFixed(1)} MB — the limit is ${MAX_REFERENCE_BYTES / (1024 * 1024)} MB. Use a smaller source image.`,
      ),
    );
  }
  return ok(`data:${mime};base64,${bytes.toString("base64")}`);
}

export type { IntentPrice } from "@velloo/protocol";

/**
 * The cloud's live intent catalogue. Read per request rather than cached: the
 * whole reason prices come from the server is that a repricing there — an env
 * override, no deploy — should reach the picker on the next open.
 */
export async function fetchIntentCatalog(
  cloud: CloudAuth,
): Promise<Result<{ intents: IntentPrice[]; maxCount?: number | undefined }, GenerateAssetError>> {
  const token = await currentToken(cloud);
  if (!token) return err(loggedOut("Not signed in to velloo-cloud"));
  if (!isSecureCloudUrl(cloud.url)) return err(insecureCloudUrl(cloud.url));
  return cloudFetch(`${cloud.url}/v1/assets/intents`, IntentCatalogResponseSchema, {
    operation: "reading the generation catalogue",
    token,
    timeoutMs: 10_000,
  });
}

/** The two kinds every cloud drew before it listed them. */
const FALLBACK_KINDS: IntentPrice[] = [
  {
    intent: "moodboard",
    group: "sketchbook",
    label: SKETCHBOOK_KIND_LABELS.moodboard,
    summary: "A designer's mood board for a direction.",
    priceMicros: 0,
    output: "image",
    aspects: ["3:2"],
    defaultAspect: "3:2",
    reference: "optional",
  },
  {
    intent: "mock",
    group: "sketchbook",
    label: SKETCHBOOK_KIND_LABELS.mock,
    summary: "A full-length page mock of a direction.",
    priceMicros: 0,
    output: "image",
    aspects: ["9:16"],
    defaultAspect: "9:16",
    reference: "optional",
  },
];

/**
 * The kinds of sketchbook image the cloud draws (`?group=sketchbook`), cut to
 * the ones `prompted` has a prompt for. A cloud from before groups ignores the
 * query and lists its assets, none of them in the group; that, or no answer,
 * leaves the mood board and the mock, which every cloud draws.
 */
export async function fetchSketchbookKinds(
  cloud: CloudAuth | undefined,
  prompted: readonly string[],
): Promise<SketchbookKinds> {
  const fallback = { kinds: FALLBACK_KINDS, listed: false };
  if (!cloud?.url) return fallback;
  const token = await currentToken(cloud);
  if (!token || !isSecureCloudUrl(cloud.url)) return fallback;
  const r = await cloudFetch(
    `${cloud.url}/v1/assets/intents?group=sketchbook`,
    IntentCatalogResponseSchema,
    { operation: "reading the sketchbook kinds", token, timeoutMs: 10_000 },
  );
  if (!r.ok) return fallback;
  const kinds = r.value.intents.filter(
    (i) => i.group === "sketchbook" && prompted.includes(i.intent),
  );
  return kinds.length > 0 ? { kinds, listed: true } : fallback;
}

/**
 * The image models a person can pick for a mood board or a page mock, with
 * live prices and lock state. Read per request, like the intent catalogue.
 */
export async function fetchImageModels(
  cloud: CloudAuth,
): Promise<Result<ImageModels, GenerateAssetError>> {
  const token = await currentToken(cloud);
  if (!token) return err(loggedOut("Not signed in to velloo-cloud"));
  if (!isSecureCloudUrl(cloud.url)) return err(insecureCloudUrl(cloud.url));
  return cloudFetch(`${cloud.url}/v1/assets/models`, ImageModelsResponseSchema, {
    operation: "reading the image models",
    token,
    timeoutMs: 10_000,
  });
}

/** What the cloud answered for one generation, before anything is stored. */
type GenerationPayload = Extract<
  ReturnType<typeof GenerateResponseSchema.parse>,
  { assets: unknown }
>;

/**
 * POST one generation and parse the reply. Shared by `generateAsset` (an
 * intent the catalogue maps to a model) and `generateSketchbookImage` (a mood
 * board or mock on a model the person picked).
 */
async function postGeneration(
  root: string,
  cloud: CloudAuth,
  body: {
    prompt: string;
    intent: string;
    model?: string | undefined;
    aspect?: string | undefined;
    count?: number | undefined;
    reference?: string[] | undefined;
  },
  timeoutMs: number,
): Promise<Result<GenerationPayload, GenerateAssetError>> {
  const token = await currentToken(cloud);
  if (!token) return err(loggedOut("Not signed in to velloo-cloud"));

  // Never send the bearer token over a cleartext channel (https or loopback only).
  if (!isSecureCloudUrl(cloud.url)) return err(insecureCloudUrl(cloud.url));

  const refPaths = body.reference ?? [];
  if (refPaths.length > MAX_REFERENCES) {
    return err(
      invalidRequest(
        `At most ${MAX_REFERENCES} reference images per generation (got ${refPaths.length}).`,
      ),
    );
  }
  const references: string[] = [];
  for (const ref of refPaths) {
    const encoded = await encodeReference(root, ref);
    if (!encoded.ok) return encoded;
    references.push(encoded.value);
  }

  let res: Response;
  try {
    res = await fetch(`${cloud.url}/v1/assets/generate`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        // A cloud that can keeps the connection busy while the model draws
        // (GENERATE_STREAM_TYPE); one that can't answers plain JSON.
        accept: `${GENERATE_STREAM_TYPE}, application/json`,
      },
      body: JSON.stringify({
        prompt: body.prompt,
        intent: body.intent,
        ...(body.model ? { model: body.model } : {}),
        ...(body.aspect ? { aspect: body.aspect } : {}),
        ...(body.count && body.count > 1 ? { count: body.count } : {}),
        ...(references.length > 0 ? { reference: references } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
      // Bun drops a connection idle for 5 minutes, and velloo-cloud sends
      // nothing while the model draws: without this, `timeoutMs` never applied
      // past 5 minutes, and a slower image was charged and lost.
      timeout: false,
    });
    if (isGenerateStream(res)) res = await answerOfStream(res);
  } catch (e) {
    const timedOut = e instanceof Error && e.name === "TimeoutError";
    return err(unreachable(e, { url: cloud.url, ...(timedOut ? { timedOut: true } : {}) }));
  }

  if (!res.ok) {
    const { detail, code } = await readFailure(res);
    return err(cloudFailure("generation", res.status, detail, code));
  }
  return cloudJson(res, GenerateResponseSchema, "generation");
}

function isGenerateStream(res: Response): boolean {
  return (
    res.status === 200 && (res.headers.get("content-type") ?? "").startsWith(GENERATE_STREAM_TYPE)
  );
}

/**
 * Follow a cloud's keep-alive lines to its `result`, and hand that back as the
 * plain response it stands for, so everything after reads one shape. A stream
 * that ends without one is a dropped connection: it throws, and the caller
 * reports it as the cloud being unreachable mid-request.
 */
async function answerOfStream(res: Response): Promise<Response> {
  if (!res.body) throw new Error("velloo-cloud's answer had no body");
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of res.body) {
    pending += decoder.decode(chunk, { stream: true });
    let newline = pending.indexOf("\n");
    while (newline !== -1) {
      const text = pending.slice(0, newline).trim();
      pending = pending.slice(newline + 1);
      newline = pending.indexOf("\n");
      if (!text) continue;
      const line = parseStreamLine(text);
      if (!line) throw new Error(`velloo-cloud sent an unreadable line: ${text.slice(0, 120)}`);
      if (line.type === "waiting") continue;
      return new Response(JSON.stringify(line.body ?? null), {
        status: line.status,
        headers: { "content-type": "application/json" },
      });
    }
  }
  throw new Error("velloo-cloud closed the connection before answering");
}

function parseStreamLine(text: string) {
  try {
    const parsed = GenerateStreamLineSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** A mood board or mock from `generateSketchbookImage`, stored at the path it named. */
export interface SketchbookImageFile {
  assetPath: string;
  url: string;
  bytes: number;
  width?: number;
  height?: number;
  /** The model's public id, as the cloud reported it. */
  model: string;
  chargedMicros: number;
  balanceMicros: number;
  cost: string;
}

/**
 * Generate one sketchbook image (a mood board or a page mock) on the model the
 * person picked, and store it at `storeAt` under `assets/`, the extension
 * following what the cloud sent ("sketchbook/poster/board-2" → `.jpg`). The model id is the cloud's public one;
 * omitted, the cloud picks its default.
 */
export async function generateSketchbookImage(
  root: string,
  cloud: CloudAuth,
  req: {
    intent: string;
    prompt: string;
    model?: string | undefined;
    aspect?: string | undefined;
    reference?: string[] | undefined;
    storeAt: string;
  },
): Promise<Result<SketchbookImageFile, GenerateAssetError>> {
  // A sketchbook image is a large model drawing a whole page or board, whether
  // the person picked the model or the cloud's default draws it; the cloud
  // waits on the model, so this waits on the cloud.
  const posted = await postGeneration(root, cloud, req, generationTimeoutMs(cloud.url));
  if (!posted.ok) return posted;
  const payload = posted.value;
  const asset = payload.assets[0];
  const match = asset ? RASTER_DATA_URL.exec(asset.dataUrl) : null;
  if (!match) {
    return err(protocolViolation("velloo-cloud returned something other than a PNG or JPEG image"));
  }
  const bytes = Buffer.from(match[2] as string, "base64");
  const ext = match[1] === "png" ? "png" : "jpg";
  let stored: { assetPath: string; url: string; bytes: number };
  try {
    stored = await storeAssetAt(root, `${req.storeAt}.${ext}`, bytes);
  } catch (e) {
    return err(invalidRequest(`Couldn't store the image: ${(e as Error).message}`));
  }
  return ok({
    ...stored,
    ...((ext === "png" ? pngSize(bytes) : jpegSize(bytes)) ?? {}),
    model: payload.model ?? req.model ?? "",
    chargedMicros: payload.chargedMicros,
    balanceMicros: payload.balanceMicros,
    cost: `cost ${formatCredits(payload.chargedMicros)}, balance ${formatCredits(payload.balanceMicros)}`,
  });
}

export async function generateAsset(
  root: string,
  cloud: CloudAuth,
  req: GenerateAssetRequest,
): Promise<Result<GeneratedAsset, GenerateAssetError>> {
  const refPaths = req.reference ?? [];
  const posted = await postGeneration(root, cloud, req, generationTimeoutMs(cloud.url));
  if (!posted.ok) return posted;
  const payload = posted.value;

  const stem = req.filename?.replace(/\.(png|svg)$/i, "") ?? payload.id;
  const files: GeneratedAssetFile[] = [];
  for (const [i, asset] of payload.assets.entries()) {
    const match = DATA_URL.exec(asset.dataUrl);
    if (!match) {
      return err(
        protocolViolation(
          "velloo-cloud returned a data URL this server doesn't understand (expected base64 png or svg)",
        ),
      );
    }
    const ext = match[1] === "png" ? "png" : "svg";
    const bytes = Buffer.from(match[2] as string, "base64");
    if (ext === "svg" && svgLooksActive(bytes.toString("utf8"))) {
      return err(
        protocolViolation(
          "velloo-cloud returned SVG containing active content (script/event handlers) — refusing to store it; retry the generation",
        ),
      );
    }
    // Single results keep the bare stem; variants get -1, -2, … so a caller's
    // `filename` still names the file they asked for in the common case.
    const name = payload.assets.length === 1 ? stem : `${stem}-${i + 1}`;
    const stored = await storeAsset(root, `${name}.${ext}`, bytes);
    files.push({
      ...stored,
      kind: asset.kind,
      ...(ext === "png" ? (pngSize(bytes) ?? {}) : {}),
      ...(ext === "svg" ? { content: bytes.toString("utf8") } : {}),
    });
  }

  // Provenance is what makes a generated image editable later: without the
  // prompt stored beside the design, re-rolling it means reconstructing the
  // prompt from memory. Never fail a paid, already-stored generation over it.
  await recordGeneratedAssets(
    root,
    Object.fromEntries(
      files.map((f) => [
        f.assetPath,
        {
          prompt: req.prompt,
          intent: req.intent,
          ...(req.aspect ? { aspect: req.aspect } : {}),
          ...(f.width && f.height ? { width: f.width, height: f.height } : {}),
          generatedAt: new Date().toISOString(),
          ...(refPaths.length > 0 ? { reference: refPaths } : {}),
          ...(req.replaces ? { replaces: req.replaces } : {}),
        },
      ]),
    ),
  ).catch(() => {});

  const first = files[0] as GeneratedAssetFile;
  return ok({
    assets: files,
    intent: req.intent,
    chargedMicros: payload.chargedMicros,
    balanceMicros: payload.balanceMicros,
    cost: `cost ${formatCredits(payload.chargedMicros)}, balance ${formatCredits(payload.balanceMicros)}`,
    assetPath: first.assetPath,
    url: first.url,
    kind: first.kind,
    ...(first.width && first.height ? { width: first.width, height: first.height } : {}),
    ...(first.content ? { content: first.content } : {}),
  });
}
