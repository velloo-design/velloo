import { randomUUID } from "node:crypto";
import type { BoardLimit, WatchEvent } from "@velloo/protocol";
import type { CanvasPublishResult } from "./cloud.ts";
import type { PublishRunner, PublishRunState } from "./publish-run.ts";

/**
 * A publish an agent asked for and a person has yet to decide.
 *
 * Publishing puts a design where anyone with the link can read it, and on a
 * free plan there is no other kind of link. An MCP permission can't stand in
 * for that decision: the Agent tab approves every Velloo tool in advance, and
 * through `call_velloo` a publish would share its permission with `compose`.
 * So an agent only ever files a request. The canvas opens its Publish dialog
 * filled in from it, and the run starts from the person's own click there.
 */
export type PublishRequestOutcome =
  | { state: "waiting" }
  | { state: "publishing" }
  | { state: "published"; result: CanvasPublishResult; boardIds: string[]; warnings: string[] }
  | {
      state: "failed";
      message: string;
      signInRequired?: "signed-out" | "expired";
      boardLimit?: BoardLimit;
      componentsNotRendered?: true;
    }
  /** The person closed the dialog without publishing. */
  | { state: "dismissed" }
  /** Nobody looked at it in time, so it no longer opens over whatever they do next. */
  | { state: "expired" };

export interface PublishRequestView {
  id: string;
  boards: { id: string; name: string }[];
  title?: string;
  requestedAt: string;
  outcome: PublishRequestOutcome;
}

/** How long a request waits for someone to open the canvas. */
const WAIT_MS = 30 * 60_000;

/** One at a time per daemon, like the publish it leads to; a newer one replaces it. */
export class PublishRequests {
  private request: PublishRequestView | null = null;

  constructor(
    readonly runner: PublishRunner,
    private readonly broadcast: (event: WatchEvent) => void,
    private readonly now: () => number = Date.now,
  ) {}

  current(): PublishRequestView | null {
    const { request } = this;
    if (
      request?.outcome.state === "waiting" &&
      this.now() - Date.parse(request.requestedAt) > WAIT_MS
    ) {
      request.outcome = { state: "expired" };
    }
    return request;
  }

  /** File a request, or null while a publish is already running. */
  file(asked: {
    boards: { id: string; name: string }[];
    title?: string | undefined;
  }): PublishRequestView | null {
    if (this.runner.running()) return null;
    const request: PublishRequestView = {
      id: randomUUID(),
      boards: asked.boards,
      ...(asked.title ? { title: asked.title } : {}),
      requestedAt: new Date(this.now()).toISOString(),
      outcome: { state: "waiting" },
    };
    this.request = request;
    this.changed();
    return request;
  }

  /** The person clicked Publish on this request: its run has started. */
  begin(id: string): void {
    this.resolve(id, { state: "publishing" });
  }

  /** That run ended. What was published is what they left ticked, not what was asked for. */
  settle(id: string, boardIds: string[], run: PublishRunState): void {
    if (run.state === "done") {
      this.resolve(id, {
        state: "published",
        result: run.result,
        boardIds,
        warnings: run.warnings,
      });
    } else if (run.state === "error") {
      this.resolve(id, {
        state: "failed",
        message: run.message,
        ...(run.signInRequired ? { signInRequired: run.signInRequired } : {}),
        ...(run.boardLimit ? { boardLimit: run.boardLimit } : {}),
        ...(run.componentsNotRendered ? { componentsNotRendered: true as const } : {}),
      });
    }
  }

  /** Closing the dialog declines a request nobody has acted on; a run in progress carries on. */
  dismiss(id: string): void {
    if (this.current()?.outcome.state === "waiting") this.resolve(id, { state: "dismissed" });
  }

  private resolve(id: string, outcome: PublishRequestOutcome): void {
    if (this.request?.id !== id) return;
    this.request.outcome = outcome;
    this.changed();
  }

  private changed(): void {
    this.broadcast({ type: "publish-request-changed" });
  }
}
