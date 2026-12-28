/**
 * Parent side of the Storybook-style channel between canvas and design iframes.
 * One channel per iframe; owns its own MessageChannel ports.
 *
 * The message contract lives in @velloo/renderer's iframe-protocol module
 * — the same package whose runtime string is injected into the iframe —
 * so the two sides can't drift independently.
 */
import {
  type ChildMessage,
  INIT_MESSAGE_TYPE,
  type NodeRect,
  type ParentMessage,
  PROTOCOL_VERSION,
} from "@velloo/renderer/iframe-protocol";
import { renderTargetOrigin } from "./render-origin.ts";

export type { ChildMessage, NodeRect, ParentMessage };

/** What a click lands on, for a comment to anchor to: measured in the frame. */
export interface SelectAnchor {
  bounds?: { x: number; y: number; w: number; h: number };
  text?: string;
}

export interface ChannelHandlers {
  /**
   * `snippetPath` is present only while a snippet is focused and the click
   * landed inside one of its instances — it addresses the definition, not the
   * instance.
   */
  onSelect?(
    path: string | null,
    snippetPath?: string,
    instance?: number,
    anchor?: SelectAnchor,
  ): void;
  onHover?(path: string | null, snippetPath?: string): void;
  /** Double-click. `snippetId` is set when the target sits inside an instance. */
  onEnter?(path: string, snippetId?: string): void;
  /** Double-click outside the focused snippet — leave the mode. */
  onExit?(): void;
  /** A keystroke the iframe declined, so canvas shortcuts survive focus in a frame. */
  onKey?(init: KeyboardEventInit): void;
  /** `renderError` is set when the frame holds the error document, not a screen. */
  onReady?(info: { renderError: string | null }): void;
  onRects?(rects: NodeRect[]): void;
  /** The selected node's resolved CSS — what the HUD shows for an unset slot. */
  onComputed?(path: string, values: Record<string, string>): void;
  /**
   * Cmd/Ctrl + wheel forwarded from the iframe (pinch-zoom).
   * clientX/Y are coordinates inside the iframe document; the
   * receiver translates them to canvas coords via the iframe's
   * bounding rect to anchor zoom on the cursor.
   */
  onParentZoom?(deltaY: number, clientX: number, clientY: number): void;
  /** Plain wheel/trackpad-scroll forwarded from the iframe (pan). */
  onParentPan?(deltaX: number, deltaY: number): void;
  /** Debounced document scroll offset — saved for post-reload restore. */
  onScrollPos?(x: number, y: number): void;
}

const INIT_RETRY_MS = 150;
const INIT_MAX_ATTEMPTS = 20;

/**
 * How long a board's zoom has to hold still before its frames hear of it. The
 * ring widths follow the zoom, and posting to every frame on each wheel tick of
 * a board of hundreds is what made zooming stall; the ring is briefly off-size
 * mid-gesture instead.
 */
export const CHROME_SCALE_SETTLE_MS = 120;

export class IframeChannel {
  private port: MessagePort | null = null;
  private buffered: ParentMessage[] = [];
  private ready = false;
  private destroyed = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private chromeScale: number | null = null;

  constructor(
    private readonly iframe: HTMLIFrameElement,
    private readonly handlers: ChannelHandlers,
  ) {}

  /**
   * Begin (or restart) the handshake. Safe to call multiple times —
   * extra calls reset `ready` and start a fresh handshake. This is
   * critical for iframe reloads: when the iframe src changes (e.g. a
   * prop edit bumps `screenVersion` and we cache-bust), the iframe
   * loads new HTML with a fresh runtime that doesn't know about the
   * old port. Without re-handshaking, the new iframe is mute — clicks
   * and hovers never reach the parent and the canvas pointer-tool
   * appears stuck.
   *
   * Retries every `INIT_RETRY_MS` until the child posts `ready` or
   * attempts run out. Defeats the race where `__velloo_init` lands
   * before the iframe runtime has registered its `message` listener.
   */
  attach(): void {
    if (this.destroyed) return;
    this.cancelRetry();
    // Close the previous port so the old runtime stops receiving on a
    // dead channel; reset `ready` so handleMessage will re-fire onReady
    // and we'll re-send any buffered messages once the new child
    // acknowledges.
    this.port?.close();
    this.port = null;
    this.ready = false;
    this.attempts = 0;
    this.sendInit();
  }

  private sendInit(): void {
    if (this.destroyed || this.ready) return;
    const w = this.iframe.contentWindow;
    const target = renderTargetOrigin();
    if (!w || target === null) {
      this.scheduleRetry();
      return;
    }
    this.attempts += 1;
    // Each attempt creates fresh ports so the old port (if any) gets
    // garbage-collected when we re-try. The previous port's onmessage
    // never fires because the child hasn't kept a reference yet.
    this.port?.close();
    const channel = new MessageChannel();
    this.port = channel.port1;
    this.port.onmessage = (ev: MessageEvent) => this.handleMessage(ev.data);
    // Only to the render origin: should the frame be showing anything else —
    // not loaded yet, or navigated away — the port is not delivered.
    w.postMessage({ type: INIT_MESSAGE_TYPE, version: PROTOCOL_VERSION }, target, [channel.port2]);
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    if (this.destroyed || this.ready) return;
    if (this.attempts >= INIT_MAX_ATTEMPTS) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.ready || this.destroyed) return;
      this.sendInit();
    }, INIT_RETRY_MS);
  }

  private cancelRetry(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private handleMessage(raw: unknown): void {
    if (!raw || typeof raw !== "object") return;
    if (typeof (raw as { type?: unknown }).type !== "string") return;
    const msg = raw as ChildMessage;
    if (msg.type === "ready") {
      if (msg.version !== PROTOCOL_VERSION) {
        // Stale iframe doc (cached HTML from an older runtime). Keep
        // operating best-effort, but say so — silent protocol drift is
        // exactly what the version field exists to catch.
        console.error(
          `velloo: iframe protocol mismatch — canvas v${PROTOCOL_VERSION}, iframe v${msg.version ?? "<unversioned>"}. Reload the page.`,
        );
      }
      this.ready = true;
      this.cancelRetry();
      for (const queued of this.buffered) this.port?.postMessage(queued);
      this.buffered = [];
      // A fresh document starts with rings sized for no zoom at all.
      if (this.chromeScale !== null) {
        this.port?.postMessage({ type: "setChromeScale", scale: this.chromeScale });
      }
      this.handlers.onReady?.({ renderError: msg.renderError ?? null });
      return;
    }
    // A sandboxed frame runs an uploaded component bundle in the same realm as
    // the runtime, so it can post on this port too. What it may tell the
    // canvas is limited to what the person sees — selection, hover, sizes,
    // zoom and scroll — never keystrokes, which drive edits like delete and
    // undo. Focus stays on the canvas when a frame is clicked, so its
    // shortcuts still work without them.
    if (msg.type === "key" && this.sandboxed()) return;
    if (msg.type === "select") {
      const anchor = {
        ...(msg.bounds && { bounds: msg.bounds }),
        ...(msg.text && { text: msg.text }),
      };
      this.handlers.onSelect?.(msg.path, msg.snippetPath, msg.instance, anchor);
    } else if (msg.type === "hover") this.handlers.onHover?.(msg.path, msg.snippetPath);
    else if (msg.type === "enter") this.handlers.onEnter?.(msg.path, msg.snippetId);
    else if (msg.type === "exit") this.handlers.onExit?.();
    else if (msg.type === "key") {
      const { type: _type, ...init } = msg;
      this.handlers.onKey?.(init);
    } else if (msg.type === "nodeRects") this.handlers.onRects?.(msg.rects);
    else if (msg.type === "nodeComputed")
      this.handlers.onComputed?.(msg.computed.path, msg.computed.values);
    else if (msg.type === "parentZoom")
      this.handlers.onParentZoom?.(msg.deltaY, msg.clientX, msg.clientY);
    else if (msg.type === "parentPan") this.handlers.onParentPan?.(msg.deltaX, msg.deltaY);
    else if (msg.type === "scrollPos") this.handlers.onScrollPos?.(msg.x, msg.y);
  }

  private sandboxed(): boolean {
    return this.iframe.hasAttribute?.("sandbox") === true;
  }

  send(msg: ParentMessage): void {
    if (!this.ready || !this.port) {
      this.buffered.push(msg);
      return;
    }
    this.port.postMessage(msg);
  }

  /**
   * The board zoom the frame is shown at, so the runtime's rings stay one width
   * on screen: the iframe is scaled with the board, and a fixed 1px hover ring
   * is a fifth of a pixel at 20%. Kept, and sent again to every document the
   * frame loads after this.
   */
  setChromeScale(scale: number): void {
    if (scale === this.chromeScale) return;
    this.chromeScale = scale;
    if (this.ready && this.port) this.port.postMessage({ type: "setChromeScale", scale });
  }

  destroy(): void {
    this.destroyed = true;
    this.cancelRetry();
    this.port?.close();
    this.port = null;
    this.buffered = [];
    this.ready = false;
  }
}
