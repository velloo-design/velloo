/**
 * The `ui://` view behind `show_screen`. Self-contained: it speaks the MCP
 * Apps postMessage dialect (JSON-RPC to `window.parent`) directly rather than
 * bundling `@modelcontextprotocol/ext-apps`, and needs no network — every
 * render and comment is a `tools/call` the host relays to this server.
 */
export const SCREEN_VIEW_HTML = /* html */ `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  :root { --fg:#1c1917; --muted:#78716c; --line:#e7e5e4; --bg:#fff; --accent:#e5533d; --ok:#15803d; }
  :root[data-theme=dark] { --fg:#f5f5f4; --muted:#a8a29e; --line:#44403c; --bg:#1c1917; }
  * { box-sizing:border-box; }
  body { margin:0; font:13px/1.4 var(--font-sans, system-ui, sans-serif); color:var(--fg); background:var(--bg); }
  header { display:flex; flex-wrap:wrap; gap:8px; align-items:center; padding:8px 10px; border-bottom:1px solid var(--line); }
  header b { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .dot { width:8px; height:8px; border-radius:50%; background:var(--muted); }
  .dot.live { background:var(--ok); }
  button { font:inherit; border:1px solid var(--line); background:transparent; color:var(--fg); border-radius:6px; padding:3px 8px; cursor:pointer; }
  button:disabled { opacity:.5; cursor:default; }
  button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  #stage { position:relative; margin:10px; border:1px solid var(--line); border-radius:6px; overflow:hidden; cursor:crosshair; min-height:40px; }
  #stage img { display:block; width:100%; }
  #hover { position:absolute; pointer-events:none; outline:2px solid var(--accent); outline-offset:-1px; display:none; }
  .pin { position:absolute; width:20px; height:20px; margin:-10px 0 0 -10px; border-radius:50% 50% 50% 0; background:var(--accent); color:#fff; font-size:11px; display:grid; place-items:center; cursor:default; }
  #composer { position:absolute; display:none; width:240px; background:var(--bg); border:1px solid var(--line); border-radius:8px; padding:8px; box-shadow:0 8px 24px rgba(0,0,0,.18); cursor:default; z-index:2; }
  #composer textarea { width:100%; height:64px; font:inherit; color:var(--fg); background:transparent; border:1px solid var(--line); border-radius:6px; padding:6px; resize:none; }
  #composer .row { display:flex; gap:6px; justify-content:flex-end; margin-top:6px; }
  #status { padding:0 10px 10px; color:var(--muted); font-size:12px; }
  #link { padding:0 10px 10px; color:var(--muted); font-size:12px; user-select:text; overflow-wrap:anywhere; }
  #link a { color:var(--fg); }
</style></head>
<body>
<header><span class="dot" id="dot"></span><b id="title">Velloo</b>
  <button id="open" hidden>Open in Velloo</button>
  <button id="ask" disabled>Ask agent to address comments</button>
  <button id="full" hidden>Expand</button></header>
<div id="stage"><img id="shot" alt=""><div id="hover"></div>
  <div id="composer"><textarea id="body" placeholder="Comment on this element"></textarea>
    <div class="row"><button id="cancel">Cancel</button><button class="primary" id="post">Comment</button></div></div></div>
<div id="status">Waiting for the screen…</div>
<div id="link" hidden></div>
<script>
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
// Poll fast after a change and back off while nothing moves; a hidden view
// does not poll at all.
const BASE_MS = 2000, MAX_MS = 15000;
const state = { screenId: null, boardId: null, frameId: null, version: null, data: null, timer: null, delay: BASE_MS, target: null, mode: "inline", canOpenLinks: false, canvasUrl: null };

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
function schedule(ms) {
  clearTimeout(state.timer);
  if (!document.hidden && state.screenId) state.timer = setTimeout(refresh, ms);
}
async function refresh() {
  if (!state.screenId) return;
  try {
    const d = await callTool("screen_view_render", { screenId: state.screenId, boardId: state.boardId, frameId: state.frameId, ...(state.version ? { since: state.version } : {}) });
    $("dot").className = "dot live";
    if (d.unchanged) {
      state.delay = Math.min(MAX_MS, state.delay * 1.5);
    } else {
      state.data = d; state.version = d.version; state.delay = BASE_MS;
      $("shot").src = "data:" + (d.mimeType || "image/png") + ";base64," + d.png;
      $("shot").alt = d.name;
      $("title").textContent = d.name;
    }
    if (state.data) { state.data.threads = d.threads || []; drawPins(); }
    const open = (d.threads || []).length;
    $("ask").disabled = open === 0;
    $("status").textContent = "Live · " + open + " open comment" + (open === 1 ? "" : "s") + " · click any element to comment";
  } catch (err) {
    $("dot").className = "dot";
    $("status").textContent = "Render failed: " + err.message;
    state.delay = MAX_MS;
  }
  schedule(state.delay);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); else clearTimeout(state.timer); });

const scale = () => $("shot").clientWidth / (state.data ? state.data.viewport.w : 1);
function hit(x, y) {
  let best = null;
  for (const r of (state.data && state.data.rects) || []) {
    if (x >= r.x && y >= r.y && x <= r.x + r.w && y <= r.y + r.h && (!best || r.w * r.h < best.w * best.h)) best = r;
  }
  return best;
}
function rectAt(event) {
  const box = $("shot").getBoundingClientRect(), s = scale();
  return hit((event.clientX - box.left) / s, (event.clientY - box.top) / s);
}
function place(el, r) {
  const s = scale();
  Object.assign(el.style, { left: r.x * s + "px", top: r.y * s + "px", width: r.w * s + "px", height: r.h * s + "px" });
}
function drawPins() {
  document.querySelectorAll(".pin").forEach((p) => p.remove());
  const s = scale();
  state.data.threads.forEach((t, i) => {
    const pin = document.createElement("div");
    pin.className = "pin"; pin.textContent = String(i + 1); pin.title = t.body;
    pin.style.left = (t.bounds.x + t.bounds.w) * s + "px"; pin.style.top = t.bounds.y * s + "px";
    $("stage").appendChild(pin);
  });
}
const composing = () => $("composer").style.display === "block";
function closeComposer() { $("composer").style.display = "none"; $("hover").style.display = "none"; }
$("stage").addEventListener("mousemove", (event) => {
  if (!state.data || composing()) return;
  const r = rectAt(event);
  $("hover").style.display = r ? "block" : "none";
  if (r) place($("hover"), r);
});
$("stage").addEventListener("click", (event) => {
  if (!state.data || event.target.closest("#composer") || event.target.closest(".pin")) return;
  const r = rectAt(event);
  if (!r) return;
  state.target = r;
  place($("hover"), r); $("hover").style.display = "block";
  const s = scale(), c = $("composer");
  c.style.left = Math.max(0, Math.min(r.x * s, $("shot").clientWidth - 250)) + "px";
  c.style.top = (r.y + r.h) * s + 6 + "px";
  c.style.display = "block";
  $("body").value = ""; $("body").focus();
});
$("cancel").onclick = closeComposer;
$("body").addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeComposer();
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) $("post").click();
});
$("post").onclick = async () => {
  const body = $("body").value.trim();
  if (!body || !state.target) return;
  const { path, x, y, w, h } = state.target;
  try {
    await callTool("screen_view_comment", { screenId: state.screenId, boardId: state.boardId, frameId: state.frameId, path, bounds: { x, y, w, h }, body });
    closeComposer();
    request("ui/update-model-context", { content: [{ type: "text", text: "The person commented on frame " + state.frameId + " of screen " + state.screenId + " from the inline view; read the threads with list_comment_threads." }] }).catch(() => {});
    state.delay = BASE_MS;
    refresh();
  } catch (err) {
    $("status").textContent = "Comment failed: " + err.message;
    // The likeliest cause is a render that trailed an edit: draw it again.
    state.version = null; refresh();
  }
};
$("ask").onclick = () => request("ui/message", {
  role: "user",
  content: [{ type: "text", text: "I left comments on the " + $("title").textContent + " screen in Velloo. Please read the open comment threads and address them." }],
}).catch((err) => { $("status").textContent = "The host did not take the message: " + err.message; });
function showOpen() { $("open").hidden = !(state.canOpenLinks && state.canvasUrl); }
// A host can accept the request and still open nothing (Claude Desktop does
// for the loopback canvas), so the address stays on screen to open by hand.
function showLink(lead) {
  const a = document.createElement("a");
  a.href = state.canvasUrl; a.target = "_blank"; a.rel = "noopener"; a.textContent = state.canvasUrl;
  $("link").replaceChildren(lead, a);
  $("link").hidden = false;
}
$("open").onclick = () => request("ui/open-link", { url: state.canvasUrl }).then((r) => {
  showLink(r && r.isError ? "The host would not open Velloo. Open it in your browser: " : "If Velloo didn't open, it's at ");
}, () => showLink("The host would not open Velloo. Open it in your browser: "));
$("full").onclick = async () => {
  try {
    const r = await request("ui/request-display-mode", { mode: state.mode === "fullscreen" ? "inline" : "fullscreen" });
    state.mode = r.mode;
    $("full").textContent = r.mode === "fullscreen" ? "Collapse" : "Expand";
  } catch {}
};

function applyContext(c) {
  if (!c) return;
  if (c.theme) document.documentElement.dataset.theme = c.theme;
  const vars = c.styles && c.styles.variables;
  if (vars) for (const k in vars) if (vars[k]) document.documentElement.style.setProperty(k, vars[k]);
  if (c.displayMode) state.mode = c.displayMode;
}
new ResizeObserver(() => {
  notify("ui/notifications/size-changed", { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight });
  if (state.data) drawPins();
}).observe(document.documentElement);

// The frame comes with the result, not the input: show_screen picks it when
// the agent names none.
function start(screenId, boardId, frameId) {
  if (!screenId || !boardId || !frameId) return;
  if (state.screenId === screenId && state.boardId === boardId && state.frameId === frameId) return;
  state.screenId = screenId; state.boardId = boardId; state.frameId = frameId; state.version = null; state.delay = BASE_MS;
  refresh();
}
handlers["ui/notifications/tool-result"] = (p) => {
  const result = (p && p.structuredContent) || {};
  if (p && p.isError) { $("status").textContent = errorText(p) || "show_screen failed"; return; }
  if (result.canvasUrl) { state.canvasUrl = result.canvasUrl; showOpen(); }
  start(result.screenId, result.boardId, result.frameId);
};
handlers["ui/notifications/host-context-changed"] = applyContext;
handlers["ui/resource-teardown"] = () => { clearTimeout(state.timer); state.screenId = null; return {}; };

request("ui/initialize", {
  protocolVersion: "2026-01-26",
  appInfo: { name: "velloo-screen-view", version: "1" },
  appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] },
}).then((r) => {
  applyContext(r.hostContext);
  state.canOpenLinks = Boolean(r.hostCapabilities && r.hostCapabilities.openLinks);
  showOpen();
  if (((r.hostContext && r.hostContext.availableDisplayModes) || []).includes("fullscreen")) $("full").hidden = false;
  notify("ui/notifications/initialized", {});
}).catch((err) => { $("status").textContent = "The host did not initialize the view: " + err.message; });
</script></body></html>`;
