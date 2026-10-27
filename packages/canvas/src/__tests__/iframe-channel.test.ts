import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  type ChildMessage,
  IframeChannel,
  type NodeRect,
  type ParentMessage,
} from "../iframe-channel.ts";
import { setRenderOrigin } from "../render-origin.ts";

const RENDER_ORIGIN = "http://127.0.0.1:7400";

/**
 * The iframe channel is small but easy to wedge: a stale `ready` flag
 * after an iframe reload means the parent's `__velloo_init` never
 * re-sends, and the new iframe sits mute. These tests pin the
 * handshake contract — most importantly that `attach()` always starts
 * a fresh handshake.
 */

interface PostedInit {
  port: MessagePort;
}

/**
 * Synthetic stand-in for an iframe. The MessageChannel handshake works
 * on its `contentWindow.postMessage`. Records every init the parent
 * sends so tests can simulate a child runtime that replies (or doesn't).
 */
class FakeWindow {
  posted: PostedInit[] = [];
  origins: string[] = [];
  postMessage(msg: { type?: string }, origin: string, transfer: Transferable[]): void {
    this.origins.push(origin);
    if (msg?.type === "__velloo_init" && transfer.length > 0) {
      const port = transfer[0] as MessagePort;
      this.posted.push({ port });
    }
  }
  /** Drain ready+arbitrary replies through the most recent port. */
  reply(msg: ChildMessage): void {
    const last = this.posted[this.posted.length - 1];
    if (!last) throw new Error("no init posted yet");
    last.port.postMessage(msg);
  }
}

class FakeIframe {
  private listeners: Record<string, ((ev: Event) => void)[]> = {};
  constructor(private readonly attributes: Record<string, string> = {}) {}
  hasAttribute(name: string): boolean {
    return name in this.attributes;
  }
  contentWindow = new FakeWindow();
  contentDocument = { readyState: "loading" as "loading" | "complete" };
  addEventListener(type: string, fn: (ev: Event) => void): void {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(fn);
  }
  removeEventListener(type: string, fn: (ev: Event) => void): void {
    this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn);
  }
  fireLoad(): void {
    for (const fn of this.listeners.load ?? []) fn(new Event("load"));
  }
}

let prevMC: typeof globalThis.MessageChannel | undefined;

beforeEach(() => {
  setRenderOrigin(RENDER_ORIGIN);
  // Bun/node MessageChannel exists in recent versions; make explicit.
  prevMC = (globalThis as { MessageChannel?: typeof MessageChannel }).MessageChannel;
});

afterEach(() => {
  const g = globalThis as { MessageChannel?: typeof MessageChannel };
  // Restore by deleting rather than assigning undefined — the global is either
  // there or it is not, which is what the optional property means.
  if (prevMC) g.MessageChannel = prevMC;
  else delete g.MessageChannel;
});

async function tick(): Promise<void> {
  await new Promise<void>((r) => setTimeout(r, 0));
}

describe("IframeChannel", () => {
  test("first attach() does the handshake and flushes buffered messages", async () => {
    const iframe = new FakeIframe();
    const seen: ParentMessage[] = [];
    const channel = new IframeChannel(iframe as unknown as HTMLIFrameElement, {});
    // Buffer a message before attach.
    channel.send({ type: "applyHover", path: "0.1" });

    channel.attach();
    expect(iframe.contentWindow.posted).toHaveLength(1);
    // Child runtime echoes via the port (simulated).
    iframe.contentWindow.posted[0]?.port.addEventListener("message", (e) => {
      seen.push((e as MessageEvent).data as ParentMessage);
    });
    iframe.contentWindow.posted[0]?.port.start();

    iframe.contentWindow.reply({ type: "ready" });
    await tick();
    // The buffered message should have been flushed.
    expect(seen).toEqual([{ type: "applyHover", path: "0.1" }]);
    channel.destroy();
  });

  test("second attach() after iframe reload starts a fresh handshake", async () => {
    const iframe = new FakeIframe();
    const channel = new IframeChannel(iframe as unknown as HTMLIFrameElement, {});

    // First handshake.
    channel.attach();
    iframe.contentWindow.reply({ type: "ready" });
    await tick();
    expect(iframe.contentWindow.posted).toHaveLength(1);

    // Simulate iframe reload: the channel doesn't know about the
    // reload, but the canvas re-fires `attach()` on the load event.
    channel.attach();
    // A new init should have been posted with fresh ports.
    expect(iframe.contentWindow.posted).toHaveLength(2);
    expect(iframe.contentWindow.posted[0]?.port).not.toBe(iframe.contentWindow.posted[1]?.port);
    channel.destroy();
  });

  test("the board's zoom reaches every document the frame loads, once per change", async () => {
    const iframe = new FakeIframe();
    const channel = new IframeChannel(iframe as unknown as HTMLIFrameElement, {});
    const received = (index: number) => {
      const seen: ParentMessage[] = [];
      const port = iframe.contentWindow.posted[index]?.port;
      port?.addEventListener("message", (e) =>
        seen.push((e as MessageEvent).data as ParentMessage),
      );
      port?.start();
      return seen;
    };
    channel.setChromeScale(0.2);
    channel.attach();
    const first = received(0);
    iframe.contentWindow.reply({ type: "ready" });
    await tick();
    channel.setChromeScale(0.2);
    channel.setChromeScale(0.5);
    await tick();
    expect(first).toEqual([
      { type: "setChromeScale", scale: 0.2 },
      { type: "setChromeScale", scale: 0.5 },
    ]);
    // A reload is a fresh runtime with rings sized for no zoom at all.
    channel.attach();
    const second = received(1);
    iframe.contentWindow.reply({ type: "ready" });
    await tick();
    expect(second).toEqual([{ type: "setChromeScale", scale: 0.5 }]);
    channel.destroy();
  });

  test("messages buffered between attach() and ready survive the wait", async () => {
    const iframe = new FakeIframe();
    const seen: ParentMessage[] = [];
    const channel = new IframeChannel(iframe as unknown as HTMLIFrameElement, {});

    channel.attach();
    iframe.contentWindow.posted[0]?.port.addEventListener("message", (e) => {
      seen.push((e as MessageEvent).data as ParentMessage);
    });
    iframe.contentWindow.posted[0]?.port.start();

    // Parent sends before child says ready.
    channel.send({ type: "applyHighlight", path: "0" });
    channel.send({ type: "clearHover" });

    iframe.contentWindow.reply({ type: "ready" });
    await tick();

    expect(seen).toEqual([{ type: "applyHighlight", path: "0" }, { type: "clearHover" }]);
    channel.destroy();
  });

  test("destroy() prevents further sends and retries", () => {
    const iframe = new FakeIframe();
    const channel = new IframeChannel(iframe as unknown as HTMLIFrameElement, {});
    channel.attach();
    channel.destroy();
    const beforeCount = iframe.contentWindow.posted.length;
    channel.attach(); // no-op after destroy
    expect(iframe.contentWindow.posted.length).toBe(beforeCount);
  });

  test("child messages route to handlers", async () => {
    const iframe = new FakeIframe();
    const rectsSeen: NodeRect[][] = [];
    const channel = new IframeChannel(iframe as unknown as HTMLIFrameElement, {
      onSelect(path) {
        rectsSeen.push([{ path: path ?? "(null)", x: 0, y: 0, w: 0, h: 0 }]);
      },
    });
    channel.attach();
    iframe.contentWindow.reply({ type: "ready" });
    iframe.contentWindow.reply({ type: "select", path: "1.2" });
    await tick();
    expect(rectsSeen.at(-1)?.[0]?.path).toBe("1.2");
    channel.destroy();
  });

  test("the port goes only to the render origin, and nowhere while there is none", () => {
    const iframe = new FakeIframe();
    const channel = new IframeChannel(iframe as unknown as HTMLIFrameElement, {});
    channel.attach();
    expect(iframe.contentWindow.origins).toEqual([RENDER_ORIGIN]);
    channel.destroy();

    // Unknown — never the canvas's own origin in its place.
    setRenderOrigin(null);
    const blind = new FakeIframe();
    const waiting = new IframeChannel(blind as unknown as HTMLIFrameElement, {});
    waiting.attach();
    expect(blind.contentWindow.origins).toEqual([]);
    waiting.destroy();
  });

  test("an error document's headline reaches onReady, and a screen's is null", async () => {
    const iframe = new FakeIframe();
    const errors: (string | null)[] = [];
    const channel = new IframeChannel(iframe as unknown as HTMLIFrameElement, {
      onReady: ({ renderError }) => errors.push(renderError),
    });
    channel.attach();
    iframe.contentWindow.reply({ type: "ready", version: 1, renderError: "Too many broken" });
    await tick();
    channel.attach();
    iframe.contentWindow.reply({ type: "ready", version: 1 });
    await tick();
    expect(errors).toEqual(["Too many broken", null]);
    channel.destroy();
  });

  test("a click's measured box and text come with the selection, for a comment", async () => {
    const iframe = new FakeIframe();
    const anchors: unknown[] = [];
    const channel = new IframeChannel(iframe as unknown as HTMLIFrameElement, {
      onSelect: (_path, _snippet, _instance, anchor) => anchors.push(anchor),
    });
    channel.attach();
    iframe.contentWindow.reply({ type: "ready" });
    iframe.contentWindow.reply({
      type: "select",
      path: "0.1",
      bounds: { x: 1, y: 2, w: 3, h: 4 },
      text: "Hello",
    });
    await tick();
    expect(anchors).toEqual([{ bounds: { x: 1, y: 2, w: 3, h: 4 }, text: "Hello" }]);
    channel.destroy();
  });

  test("a sandboxed frame's keystrokes never reach canvas shortcuts; its selection does", async () => {
    const key = {
      type: "key" as const,
      key: "Backspace",
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    };
    for (const [attributes, expected] of [
      [{ sandbox: "allow-scripts" }, 0],
      [{}, 1],
    ] as const) {
      const iframe = new FakeIframe(attributes);
      const keys: KeyboardEventInit[] = [];
      const selected: (string | null)[] = [];
      const channel = new IframeChannel(iframe as unknown as HTMLIFrameElement, {
        onKey: (init) => keys.push(init),
        onSelect: (path) => selected.push(path),
      });
      channel.attach();
      iframe.contentWindow.reply({ type: "ready" });
      iframe.contentWindow.reply(key);
      iframe.contentWindow.reply({ type: "select", path: "0.1" });
      await tick();
      await tick();
      expect(keys.length).toBe(expected);
      expect(selected).toEqual(["0.1"]);
      channel.destroy();
    }
  });
});
