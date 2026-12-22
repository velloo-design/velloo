import { randomUUID } from "node:crypto";
import type { SketchbookChatResult } from "@velloo/protocol";
import type { DesignFolder } from "../design-folder.ts";

/** Claude Desktop stops a view for some 15 seconds when the person opens its browser beside the chat. */
const LIVE_MS = 20_000;
const DELIVERY_MS = 10_000;
/** `press`: the host refused it unasked, so the view offers it as a button. */
type ChatRequest = { id: string; text: string; press?: true };
type Receipt = { id: string; delivered: boolean };
interface Pending {
  request: ChatRequest;
  claimed: boolean;
  finish(status: SketchbookChatResult["status"]): void;
}
interface View {
  key: string;
  chatId: string;
  seen: number | null;
  pending?: Pending;
}

/**
 * The chat a request came from, "" from a host that names none. ChatGPT names
 * its conversation and can share one MCP session between several. Claude
 * Desktop names none, and its views call over another MCP session than its
 * agent does, so a view is known by its key and never by its session.
 */
export function sketchbookChatId(meta: Readonly<Record<string, unknown>> | undefined): string {
  const id = meta?.["openai/session"];
  return typeof id === "string" && id.trim() ? id : "";
}

export class SketchbookChatRelay {
  private readonly views = new Map<string, View>();
  /** The chat each sketchbook began in, for as long as the daemon runs. */
  private readonly started = new Map<string, string>();
  /** Requests a press delivered, until the canvas asks after them. */
  private readonly pressed = new Set<string>();

  session() {
    const shown = new Map<string, View>();
    return {
      started: (id: string, chatId: string) => {
        this.started.set(id, chatId);
      },
      show: (id: string, chatId: string) => {
        // A named chat must be the one that began this sketchbook. With no name
        // to go by, the chat is the one its agent showed the sketchbook in last.
        if ((this.started.get(id) ?? "") !== chatId) return undefined;
        // Showing it again replaces the earlier view, which may have been torn
        // down: only the newest key can claim, so a request is never told twice.
        const view: View = { key: randomUUID(), chatId, seen: null };
        const earlier = this.views.get(id);
        const pending = earlier?.pending;
        if (pending?.request.press) {
          // Not told yet: its button moves to the view the person now has.
          delete earlier?.pending;
          view.pending = pending;
        } else {
          pending?.finish(pending.claimed ? "unconfirmed" : "unavailable");
        }
        shown.set(id, view);
        this.views.set(id, view);
        return view.key;
      },
      poll: (
        id: string,
        chatId: string,
        key: string,
        receipt?: Receipt,
      ): { linked: boolean; request?: ChatRequest } => {
        const view = this.views.get(id);
        const linked = view?.key === key && view.chatId === chatId;
        if (!view || !linked) return { linked: false };
        view.seen = Date.now();
        const pending = view.pending;
        if (!pending) return { linked };
        if (receipt) {
          if (!pending.claimed || receipt.id !== pending.request.id) return { linked };
          if (receipt.delivered) {
            if (pending.request.press) this.pressed.add(receipt.id);
            pending.finish("sent");
          } else {
            pending.finish("press");
          }
          return { linked };
        }
        if (pending.claimed && !pending.request.press) return { linked };
        pending.claimed = true;
        return { linked, request: pending.request };
      },
      close: () => {
        for (const [id, view] of shown) {
          const pending = view.pending;
          pending?.finish(pending.claimed ? "unconfirmed" : "unavailable");
          // Another session may have shown it since: that view is still live.
          if (this.views.get(id) === view) this.views.delete(id);
        }
        shown.clear();
      },
    };
  }

  async send(id: string, text: string): Promise<SketchbookChatResult> {
    const view = this.views.get(id);
    if (!view || view.seen === null || Date.now() - view.seen > LIVE_MS) {
      return { status: "unavailable" };
    }
    // One still waiting for a press gives way: the newest thing asked is what they want.
    if (view.pending && !view.pending.request.press) return { status: "busy" };
    return new Promise((resolve) => {
      const request: ChatRequest = { id: randomUUID(), text };
      const timer = setTimeout(
        () => finish(pending.claimed ? "unconfirmed" : "unavailable"),
        DELIVERY_MS,
      );
      timer.unref();
      const finish = (status: SketchbookChatResult["status"]) => {
        clearTimeout(timer);
        if (status === "press") {
          request.press = true;
          resolve({ status, request: request.id });
          return;
        }
        // The view it waits in by now, which may not be the one it was sent to.
        const holder = [view, this.views.get(id)].find((v) => v?.pending === pending);
        delete holder?.pending;
        resolve({ status });
      };
      const pending: Pending = { request, claimed: false, finish };
      view.pending = pending;
    });
  }

  /** What became of a request that waits for a press. */
  check(id: string, request: string): SketchbookChatResult {
    if (this.pressed.delete(request)) return { status: "sent" };
    return this.views.get(id)?.pending?.request.id === request
      ? { status: "press", request }
      : { status: "unavailable" };
  }

  withdraw(id: string, request: string): void {
    this.pressed.delete(request);
    const view = this.views.get(id);
    if (view?.pending?.request.press && view.pending.request.id === request) delete view.pending;
  }
}

export type SketchbookChatSession = ReturnType<SketchbookChatRelay["session"]>;

const relays = new WeakMap<DesignFolder, SketchbookChatRelay>();

export function sketchbookChatFor(folder: DesignFolder): SketchbookChatRelay {
  const existing = relays.get(folder);
  if (existing) return existing;
  const relay = new SketchbookChatRelay();
  relays.set(folder, relay);
  return relay;
}
