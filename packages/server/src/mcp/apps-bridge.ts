/**
 * What every Velloo `ui://` view is built on. A view is self-contained: it
 * speaks the MCP Apps postMessage dialect (JSON-RPC to `window.parent`)
 * directly rather than bundling `@modelcontextprotocol/ext-apps`, and needs no
 * network — everything it shows or changes is a `tools/call` the host relays
 * to this server.
 *
 * A view's page has a `#status` line and a hidden `#full` button, sets its
 * `handlers`, and ends with `connect("<its name>")`.
 */

export const BASE_CSS = /* css */ `  :root { --fg:#1c1917; --muted:#78716c; --line:#e7e5e4; --bg:#fff; --accent:#e5533d; --action:#c2412c; --ok:#15803d; }
  :root[data-theme=dark] { --fg:#f5f5f4; --muted:#a8a29e; --line:#44403c; --bg:#1c1917; }
  * { box-sizing:border-box; }
  body { margin:0; font:13px/1.4 var(--font-sans, system-ui, sans-serif); color:var(--fg); background:var(--bg); }
  header { display:flex; flex-wrap:wrap; gap:8px; align-items:center; padding:8px 10px; border-bottom:1px solid var(--line); }
  header b { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .dot { width:8px; height:8px; border-radius:50%; background:var(--muted); }
  .dot.live { background:var(--ok); }
  button { font:inherit; border:1px solid var(--line); background:transparent; color:var(--fg); border-radius:6px; padding:3px 8px; cursor:pointer; }
  button:disabled { opacity:.5; cursor:default; }
  button.primary { background:var(--action); border-color:var(--action); color:#fff; }`;

export const BRIDGE_JS = /* js */ `
let nextId = 1;
const pending = new Map();
const handlers = {};
const send = (msg) => window.parent.postMessage(msg, "*");
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
function request(method, params) {
  const id = nextId++;
  send({ jsonrpc: "2.0", id, method, params });
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
window.addEventListener("message", (event) => {
  if (event.source !== window.parent) return;
  const m = event.data;
  if (!m || m.jsonrpc !== "2.0") return;
  if (m.id !== undefined && (m.result !== undefined || m.error !== undefined)) {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
    return;
  }
  const handler = handlers[m.method];
  if (m.id !== undefined) {
    Promise.resolve(handler ? handler(m.params) : {}).then((result) => send({ jsonrpc: "2.0", id: m.id, result: result ?? {} }));
  } else if (handler) handler(m.params);
});

const $ = (id) => document.getElementById(id);
let displayMode = "inline";

async function callTool(name, args) {
  const r = await request("tools/call", { name, arguments: args });
  if (r.isError) throw new Error(errorText(r) || name + " failed");
  return r.structuredContent || {};
}
// Errors arrive as a JSON-encoded kinded object; show its sentence, not the JSON.
function errorText(r) {
  const text = r.content && r.content[0] && r.content[0].text;
  try {
    const e = JSON.parse(text);
    return e.hint || e.message || e.reason || text;
  } catch { return text; }
}
/** Say something in the conversation as the person, so the agent acts on it. */
const tell = (text) => request("ui/message", { role: "user", content: [{ type: "text", text }] })
  .then((r) => { if (r && r.isError) throw new Error("it was refused"); });
$("full").onclick = async () => {
  try {
    const r = await request("ui/request-display-mode", { mode: displayMode === "fullscreen" ? "inline" : "fullscreen" });
    displayMode = r.mode;
    $("full").textContent = r.mode === "fullscreen" ? "Collapse" : "Expand";
  } catch {}
};

function applyContext(c) {
  if (!c) return;
  if (c.theme) document.documentElement.dataset.theme = c.theme;
  const vars = c.styles && c.styles.variables;
  if (vars) for (const k in vars) if (vars[k]) document.documentElement.style.setProperty(k, vars[k]);
  if (c.displayMode) displayMode = c.displayMode;
}
/** Say hello to the host; name is the view's own. */
const connect = (name) => request("ui/initialize", {
  protocolVersion: "2026-01-26",
  appInfo: { name, version: "1" },
  appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] },
}).then((r) => {
  applyContext(r.hostContext);
  if (((r.hostContext && r.hostContext.availableDisplayModes) || []).includes("fullscreen")) $("full").hidden = false;
  notify("ui/notifications/initialized", {});
}).catch((err) => { $("status").textContent = "The host did not initialize the view: " + err.message; });
`;
