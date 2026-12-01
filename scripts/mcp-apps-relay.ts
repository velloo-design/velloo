// Demo-only relay for trying the inline screen view in the MCP Apps reference
// host (ext-apps/examples/basic-host). Usage:
//   bun scripts/mcp-apps-relay.ts <daemon MCP URL> [port=3001]
// It does two things the reference host needs and a real host doesn't:
// - takes the browser's cross-origin requests, which the daemon's
//   DNS-rebinding guard rightly refuses, and forwards them without an Origin;
// - adds `io.modelcontextprotocol/ui` to the client's `initialize`, because
//   the reference host renders views without advertising the extension, and
//   the daemon offers `show_screen` only to a client that does.
const target = process.argv[2];
if (!target) throw new Error("usage: bun scripts/mcp-apps-relay.ts <daemon MCP URL> [port]");
const port = Number(process.argv[3] ?? 3001);
const UI = { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } };
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "GET,POST,DELETE,OPTIONS",
  "access-control-expose-headers": "mcp-session-id, mcp-protocol-version",
};

function advertiseApps(raw: string): string {
  try {
    const body = JSON.parse(raw) as unknown;
    for (const message of Array.isArray(body) ? body : [body]) {
      const m = message as { method?: string; params?: { capabilities?: Record<string, unknown> } };
      if (m.method !== "initialize" || !m.params) continue;
      const capabilities = m.params.capabilities ?? {};
      m.params.capabilities = {
        ...capabilities,
        extensions: { ...(capabilities.extensions as object | undefined), ...UI },
      };
    }
    return JSON.stringify(body);
  } catch {
    return raw;
  }
}

Bun.serve({
  port,
  hostname: "127.0.0.1",
  idleTimeout: 255,
  async fetch(req) {
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    const headers = new Headers(req.headers);
    headers.delete("origin");
    headers.delete("referer");
    headers.set("host", new URL(target).host);
    headers.delete("content-length");
    const body = req.method === "POST" ? advertiseApps(await req.text()) : null;
    const res = await fetch(target, { method: req.method, headers, body });
    const out = new Headers(res.headers);
    for (const [k, v] of Object.entries(cors)) out.set(k, v);
    out.delete("content-encoding");
    out.delete("content-length");
    return new Response(res.body, { status: res.status, headers: out });
  },
});
console.error(`relay on http://localhost:${port}/mcp -> ${target}`);
