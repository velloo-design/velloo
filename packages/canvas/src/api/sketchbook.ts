import type {
  BuildSketchbookBody,
  CreateSketchbookBody,
  GenerateSketchbookBody,
  ImageModels,
  IntentPrice,
  ProposalCheck,
  SketchbookChatResult,
  SketchbookGenerateResult,
  SketchbookLinks,
  SketchbookList,
  SketchbookPages,
  SketchbookState,
  UpdateSketchbookBody,
} from "@velloo/protocol";
import type { SketchbookFile } from "@velloo/schema";
import { apiFetch } from "../backend.ts";
import { onRenderOrigin } from "../render-origin.ts";
import { getJson } from "./discovery.ts";
import { postJson, toApiError } from "./http.ts";

const proposalQuery = (id: string, direction: string, theme: string) =>
  new URLSearchParams({
    sketchbook: id,
    direction,
    ...(theme === "default" ? {} : { theme }),
  }).toString();

/** The specimen drawn with a direction's proposed tokens over `theme`, in memory. */
export function proposalSpecimenSrc(
  id: string,
  direction: string,
  theme: string,
  scheme: "light" | "dark",
  version: string,
): string {
  return onRenderOrigin(
    `/api/render/specimen?mode=${scheme}&${proposalQuery(id, direction, theme)}&v=${encodeURIComponent(version)}`,
  );
}

export const sketchbook = {
  /** Every sketchbook, the most recently changed first. */
  list(): Promise<SketchbookList> {
    return getJson("/api/sketchbook", "sketchbooks");
  },
  /** Null when there is no such sketchbook (deleted, or a stale link). */
  async fetch(id: string): Promise<SketchbookState | null> {
    const res = await apiFetch(`/api/sketchbook/state?id=${encodeURIComponent(id)}`);
    if (res.status === 404) return null;
    if (!res.ok) throw await toApiError(res, "sketchbook");
    return (await res.json()) as SketchbookState;
  },
  create(body: CreateSketchbookBody): Promise<SketchbookState> {
    return postJson("/api/sketchbook/create", body);
  },
  /** A direction's proposed tokens over `theme`, scored for contrast. */
  proposal(id: string, direction: string, theme: string): Promise<ProposalCheck> {
    return getJson(`/api/sketchbook/proposal?${proposalQuery(id, direction, theme)}`, "proposal");
  },
  /** What each screen and board came from. */
  links(): Promise<SketchbookLinks> {
    return getJson("/api/sketchbook/links", "sketchbook links");
  },
  /** The app's routes, captured pages and canvas screens, to pick the page to redesign. */
  pages(): Promise<SketchbookPages> {
    return getJson("/api/sketchbook/pages", "pages");
  },
  /** The image models with live prices, and the kinds the cloud draws; `models` is null while signed out. */
  models(): Promise<{
    models: ImageModels | null;
    kinds?: IntentPrice[];
    signedOut?: boolean;
    problem?: string;
  }> {
    return getJson("/api/sketchbook/models", "image models");
  },
  update(id: string, body: UpdateSketchbookBody): Promise<SketchbookFile> {
    return postJson("/api/sketchbook/update", { id, ...body });
  },
  continueInChat(id: string, text: string): Promise<SketchbookChatResult> {
    return postJson("/api/sketchbook/continue-in-chat", { id, text });
  },
  chatRequest(id: string, request: string, withdraw = false): Promise<SketchbookChatResult> {
    return postJson("/api/sketchbook/chat-request", { id, request, withdraw });
  },
  generate(id: string, body: GenerateSketchbookBody): Promise<SketchbookGenerateResult> {
    return postJson("/api/sketchbook/generate", { id, ...body });
  },
  /** Stop the draws: the images not yet sent are dropped; the ones being drawn still land. */
  stop(id: string): Promise<{ stopped: number }> {
    return postJson("/api/sketchbook/stop", { id });
  },
  /** Draw one failed image again, as it was asked for. */
  retry(id: string, failure: string): Promise<SketchbookGenerateResult> {
    return postJson("/api/sketchbook/retry", { id, failure });
  },
  dismissFailure(id: string, failure: string): Promise<{ dismissed: true }> {
    return postJson("/api/sketchbook/dismiss-failure", { id, failure });
  },
  /** Each kept direction's board and Look, by direction id; `boardId` is the first one's board. */
  build(
    id: string,
    body: BuildSketchbookBody,
  ): Promise<{ boardId: string; boards: Record<string, string>; looks: Record<string, string> }> {
    return postJson("/api/sketchbook/build", { id, ...body });
  },
  remove(id: string): Promise<{ deleted: true }> {
    return postJson("/api/sketchbook/delete", { id });
  },
  removeImage(id: string, path: string): Promise<SketchbookFile> {
    return postJson("/api/sketchbook/remove-image", { id, path });
  },
};
