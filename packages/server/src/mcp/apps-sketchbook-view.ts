import { BASE_CSS, BRIDGE_JS } from "./apps-bridge.ts";

/**
 * The `ui://` view behind `show_sketchbook`: the brief, the directions and
 * their pictures, with the person's choices as buttons. A choice that only
 * changes the sketchbook is a `sketchbook_view_act` call; one the agent has to
 * act on is also said in the conversation as the person. Everything from the
 * sketchbook is set as text, never as markup: an agent wrote it.
 */
export const SKETCHBOOK_VIEW_HTML = /* html */ `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
${BASE_CSS}
  main { padding:12px 10px; display:grid; gap:14px; }
  h2 { font-size:13px; margin:0; } h3 { font-size:14px; margin:0; } p { margin:0; }
  .muted { color:var(--muted); } .small { font-size:12px; }
  .row { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
  .grow { flex:1 1 160px; min-width:0; }
  .panel { border:1px solid var(--line); border-radius:8px; padding:10px; display:grid; gap:8px; }
  details.panel { display:block; } details > :not(summary) { margin-top:8px; }
  summary { cursor:pointer; font-weight:600; }
  .copy { white-space:pre-wrap; max-height:220px; overflow:auto; }
  #cards { display:grid; grid-template-columns:repeat(auto-fill,minmax(250px,1fr)); grid-auto-flow:dense; gap:12px; }
  .card { border:1px solid var(--line); border-radius:8px; overflow:hidden; display:flex; flex-direction:column; }
  .card.kept { border-color:var(--accent); box-shadow:0 0 0 1px var(--accent); }
  .card.aside .shot, .card.aside .strip { opacity:.45; }
  .card .body { padding:10px; display:grid; gap:8px; align-content:start; flex:1; }
  .card .actions { padding:0 10px 10px; }
  .shot { aspect-ratio:1280/900; background:var(--line); border:0; border-radius:0; padding:0; width:100%; display:block; overflow:hidden; }
  .shot img, .tile img { display:block; width:100%; height:100%; object-fit:cover; object-position:top; }
  .blank { display:grid; place-items:center; height:100%; padding:10px; color:var(--muted); font-size:12px; text-align:center; }
  .chips { display:flex; height:16px; border-radius:4px; overflow:hidden; border:1px solid var(--line); }
  .chips i { flex:1; }
  .strip { display:grid; grid-template-columns:repeat(auto-fill,minmax(74px,1fr)); gap:6px; }
  .tile { padding:0; border-radius:6px; overflow:hidden; aspect-ratio:4/3; background:var(--line); }
  .tile.wait { display:grid; place-items:center; font-size:11px; color:var(--muted); border:1px dashed var(--muted); background:transparent; }
  .fail { border:1px solid var(--accent); border-radius:6px; padding:8px; display:grid; gap:6px; }
  #viewer { grid-column:1/-1; }
  #viewer img { display:block; max-width:100%; margin:0 auto; border-radius:6px; }
  input[type=text], input[type=number], select { font:inherit; color:var(--fg); background:var(--bg); border:1px solid var(--line); border-radius:6px; padding:3px 6px; min-width:0; }
  input[type=number] { width:80px; }
  label { display:inline-flex; gap:6px; align-items:center; }
  button[aria-pressed=true] { background:var(--fg); color:var(--bg); border-color:var(--fg); }
  :focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
  #status { padding:0 10px 10px; color:var(--muted); font-size:12px; min-height:28px; }
  #status.bad { color:var(--fg); font-weight:600; }
</style></head>
<body>
<header><span class="dot" id="dot"></span><b id="title">Sketchbook</b>
  <button id="scheme" aria-pressed="false" hidden>Dark</button>
  <button id="full" hidden>Expand</button></header>
<main id="main"></main>
<div id="status" role="status">Waiting for the sketchbook…</div>
<script>
${BRIDGE_JS}
const BASE_MS = 2000, MAX_MS = 15000;
const state = { id: null, chatKey: null, gone: false, version: null, data: null, timer: null, delay: BASE_MS, dark: false, open: null, busy: false, note: null, asked: null, told: null, form: {} };

/** An element with its properties and children; text only ever goes in as text. */
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const k in props || {}) {
    if (k.startsWith("on")) el[k] = props[k];
    else if (k.startsWith("aria-") || k === "for" || k === "role") el.setAttribute(k, props[k]);
    else if (props[k] !== undefined) el[k] = props[k];
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
const credits = (n) => n.toLocaleString("en-US") + (n === 1 ? " credit" : " credits");
const count = (n, one, many) => n + " " + (n === 1 ? one : many || one + "s");
function say(text, bad) { $("status").textContent = text; $("status").className = bad ? "bad" : ""; }
const ref = () => " (Velloo sketchbook " + state.id + ")";
const quoted = (titles) => {
  const all = titles.map((t) => '"' + t + '"');
  return all.length < 2 ? all.join("") : all.slice(0, -1).join(", ") + " and " + all[all.length - 1];
};

// Two pictures at a time: each is a render or a resize on the person's machine.
const shown = new Map(), wanted = new Map();
let loading = 0;
const fill = (boxes, src, why) => boxes.forEach((b) => {
  if (src) b.box.replaceWith(h("img", { src, alt: b.alt })); else b.box.textContent = why;
});
function pump() {
  for (const [key, job] of wanted) {
    if (loading >= 2) return;
    if (job.sent) continue;
    job.sent = true; loading++;
    callTool("sketchbook_view_image", job.args).then((r) => {
      const src = "data:" + r.mimeType + ";base64," + r.data;
      shown.set(key, src); fill(job.boxes, src);
    }, (err) => fill(job.boxes, null, err.message)).finally(() => { wanted.delete(key); loading--; pump(); });
  }
}
/** A picture that fills itself in; stamp is what makes an old one wrong. */
function picture(of, alt, stamp) {
  const key = JSON.stringify([state.id, of, stamp]);
  if (shown.has(key)) return h("img", { src: shown.get(key), alt });
  const box = h("span", { className: "blank" }, "Drawing…");
  const job = wanted.get(key) || { args: { id: state.id, ...of }, boxes: [], sent: false };
  job.boxes.push({ box, alt });
  wanted.set(key, job);
  // After the redraw that asked for it, so what it no longer shows is dropped first.
  queueMicrotask(pump);
  return box;
}

/** Do it, and say whether it was taken: what was typed for it is only cleared then. */
async function act(action, after) {
  if (state.busy) return false;
  state.busy = true; state.note = null;
  document.querySelectorAll("main button").forEach((b) => { b.disabled = true; });
  let failed = null;
  try {
    take(await callTool("sketchbook_view_act", { id: state.id, action }));
    if (after) {
      await tell(after).catch((err) => { throw new Error("Your choice is saved, but the chat didn't take the message: " + err.message + ". Tell your agent yourself."); });
    }
  } catch (err) { failed = err.message; state.version = null; }
  // Kept under every redraw until the next thing they do, so it can be read.
  state.note = failed; state.busy = false; state.delay = BASE_MS;
  draw();
  // What was refused was pressed on an old state (a price that moved): read it again now.
  if (failed) await refresh(); else schedule(BASE_MS);
  return !failed;
}
const ask = (text) => tell(text + ref()).then(() => { state.note = null; say("Sent to your agent."); return true; }, (err) => { state.note = "The chat didn't take the message: " + err.message; say(state.note, true); return false; });

/**
 * A line of text and the button that sends it. Not a form: a host may sandbox
 * the view without allow-forms, and then submitting one does nothing. What was
 * typed stays until send says it was taken.
 */
function lineBox(key, label, placeholder, button, send) {
  const go = h("button", { disabled: !(state.form[key] || "").trim(), onclick: () => {
    const text = input.value.trim();
    if (!text || go.disabled) return;
    go.disabled = true;
    send(text).then((taken) => {
      if (taken && state.form[key] === text) state.form[key] = "";
      if (state.data) { const note = $("status").textContent, bad = $("status").className === "bad"; draw(); say(note, bad); }
    });
  } }, button);
  const input = h("input", { type: "text", className: "grow", placeholder, "aria-label": label, value: state.form[key] || "",
    oninput: () => { state.form[key] = input.value; go.disabled = !input.value.trim(); },
    onkeydown: (event) => { if (event.key === "Enter" && !event.isComposing) go.click(); } });
  return h("div", { className: "row" }, input, go);
}

function briefPanel(d) {
  const b = d.brief;
  if (!b) return h("p", { className: "muted" }, "Your agent is writing the brief. Answer its questions in the chat.");
  const early = d.stage === "brief" && d.directions.length === 0;
  const open = state.form.brief === undefined ? early : state.form.brief;
  const field = (name, text, long) => text ? h("div", {}, h("p", { className: "muted small" }, name), h("p", { className: long ? "copy" : "" }, text)) : null;
  return h("details", { className: "panel", open },
    h("summary", { onclick: (event) => { state.form.brief = !event.target.closest("details").open; } }, "The brief" + (b.page ? ": " + b.page : "")),
    field("Product", b.product), field("Its copy, top to bottom", b.content, true), field("Notes", b.notes),
    lineBox("fix", "What should change in the brief", "Something off? Say what to change", "Send", (text) => ask("Change the brief: " + text)));
}

function proposeBar(d) {
  const n = state.form.count || d.directionCount;
  const pick = h("select", { "aria-label": "How many directions", onchange: () => { state.form.count = Number(pick.value); draw(); } },
    [1, 2, 3, 4, 5].map((c) => h("option", { value: String(c), selected: c === n }, count(c, "direction"))));
  const canScope = d.subject === "page" && d.scope !== "custom";
  const scope = state.form.scope || d.scope;
  const change = canScope && h("select", { "aria-label": "What may change", onchange: () => { state.form.scope = change.value; } },
    h("option", { value: "all", selected: scope === "all" }, "Change the look and layout"),
    h("option", { value: "layout", selected: scope === "layout" }, "Keep the look, change the layout"));
  return h("div", { className: "panel" }, h("h2", {}, "What do you want to see?"),
    h("div", { className: "row" }, pick, change,
      h("button", { className: "primary", onclick: () => act({ do: "propose", count: n, ...(canScope ? { scope } : {}) }, "I've read the brief. Propose " + (n === 1 ? "a direction" : n + " directions") + "." + ref()) }, "Propose " + (n === 1 ? "it" : "them"))),
    decideRow());
}

function decideRow() {
  const input = h("input", { type: "number", min: "0", max: "100000", step: "1", "aria-label": "The most it may spend, in credits", value: state.form.cap === undefined ? "300" : state.form.cap, oninput: () => { state.form.cap = input.value; } });
  return h("div", { className: "row small" }, h("span", {}, "Or let your agent decide it all, spending at most"), input, h("span", {}, "credits"),
    h("button", { onclick: () => {
      const cap = Number(input.value);
      if (input.value.trim() === "" || !Number.isInteger(cap) || cap < 0 || cap > 100000) return say("Say how many credits it may spend: a whole number, 0 for none.", true);
      act({ do: "decide", maxCredits: cap }, "You decide from here, through to the screens. " + (cap === 0 ? "Draw no paid images" : "Spend at most " + cap + " credits on images") + ", and tell me what you chose and why." + ref());
    } }, "Decide for me"));
}

/** Something asked on the canvas that this chat takes only from a press here. */
function askedPanel() {
  const { id, text } = state.asked, book = state.id, chatKey = state.chatKey;
  const go = h("button", { className: "primary", onclick: () => {
    // Named before the answer, so a redraw meanwhile can't offer it a second time.
    go.disabled = true; state.told = id;
    tell(text).then(() => {
      state.asked = null; state.note = null;
      callTool("sketchbook_view_state", { id: book, chatKey, chatReceipt: { id, delivered: true } }).catch(() => {});
      draw(); say("Passed to the chat. If it's in the message box, send it from there.");
    }, (err) => { state.note = "The chat didn't take the message: " + err.message; state.told = null; draw(); });
  } }, "Send to chat");
  return h("div", { id: "asked", className: "panel row", role: "group", "aria-label": "Asked on the canvas" },
    h("p", { className: "grow" }, h("strong", {}, "You asked on the canvas: "), text.split("\\n\\n")[0]), go);
}

function decidingPanel(d) {
  const c = d.deciding;
  return h("div", { className: "panel row" }, h("p", { className: "grow" }, h("strong", {}, "Your agent is deciding. "), c.maxCredits === 0 ? "It draws no paid images." : c.spentCredits.toLocaleString("en-US") + " of " + credits(c.maxCredits) + " used."),
    h("button", { onclick: () => act({ do: "take-over" }) }, "Take over"));
}

function card(d, dir) {
  const of = { direction: dir.id, dark: state.dark };
  const stamp = dir.drawn || [dir.light, dir.dark, dir.fonts];
  const face = dir.ready
    ? h("button", { className: "shot", "aria-label": "See " + dir.title + " larger", onclick: () => view({ of, title: dir.title, dir: dir.id, stamp }) }, picture(of, dir.title + (d.keepsLook ? ": its layout" : ": its colours and type"), stamp))
    : h("div", { className: "shot" }, h("span", { className: "blank" }, d.keepsLook ? "Your agent is sketching it" : "Your agent is choosing its colours and type"));
  const chips = state.dark ? dir.dark : dir.light;
  const waiting = d.pending.filter((p) => p.direction === dir.id);
  const tiles = [
    ...dir.screens.map((s) => tile({ screen: s.id }, s.name, dir, s.drawn)),
    ...dir.images.map((i) => tile({ path: i.path }, i.label, dir, 0)),
    ...waiting.map((p) => h("div", { className: "tile wait", role: "img", "aria-label": "Drawing " + p.count }, p.stopping ? "Stopping" : "Drawing " + p.count)),
  ];
  return h("section", { className: "card " + (dir.kept ? "kept" : "aside"), "aria-label": dir.title }, face,
    h("div", { className: "body" }, h("h3", {}, dir.title),
      chips && chips.length ? h("div", { className: "chips", "aria-hidden": "true" }, chips.map((c) => { const i = h("i"); i.style.background = c; return i; })) : null,
      dir.fonts && dir.fonts.length ? h("p", { className: "small muted" }, dir.fonts.join(" and ")) : null,
      h("p", { className: "small" }, dir.description), dir.layout ? h("p", { className: "small muted" }, dir.layout) : null,
      tiles.length ? h("div", { className: "strip" }, tiles) : null,
      d.failures.filter((f) => f.direction === dir.id).map((f) => h("div", { className: "fail small" }, h("p", {}, f.label + " wasn't drawn: " + f.message), h("div", { className: "row" },
        f.credits === undefined ? null : h("button", { onclick: () => act({ do: "retry", failure: f.id, credits: f.credits }) }, "Try again for " + credits(f.credits)),
        h("button", { onclick: () => act({ do: "dismiss", failure: f.id }) }, "Dismiss")))),
      lineBox("change:" + dir.id, "What to change in " + dir.title, "Change something", "Send", (text) => ask('Change the direction "' + dir.title + '": ' + text))),
    d.deciding ? null : h("div", { className: "actions row" },
      h("button", { "aria-pressed": String(dir.kept), onclick: () => act({ do: "keep", direction: dir.id, keep: true }) }, "Keep"),
      h("button", { "aria-pressed": String(!dir.kept), onclick: () => act({ do: "keep", direction: dir.id, keep: false }) }, "Set aside")));
}
const tile = (of, label, dir, stamp) => h("button", { className: "tile", title: label, "aria-label": "See " + label + " of " + dir.title, onclick: () => view({ of, title: dir.title + ": " + label, dir: dir.id, stamp }) }, picture(of, label, stamp));

function view(what) { state.open = what; draw(); const v = $("viewer"); if (v) v.scrollIntoView({ block: "nearest" }); }
function viewer() {
  const { of, title, stamp } = state.open;
  // As it stands now: its price can move while the picture is open.
  const image = of.path && state.data.directions.flatMap((x) => x.images).find((i) => i.path === of.path);
  const redraw = image && image.redraw !== undefined && !state.data.deciding;
  return h("section", { id: "viewer", className: "panel", "aria-label": title },
    h("div", { className: "row" }, h("h3", { className: "grow" }, title), h("button", { onclick: () => { state.open = null; draw(); } }, "Close")),
    image && image.instruction ? h("p", { className: "small muted" }, "Redrawn: " + image.instruction) : null,
    h("div", {}, picture({ ...of, large: true }, title, stamp)),
    redraw ? lineBox("redraw", "What to change in this image", "Redraw it with a change", "Redraw for " + credits(image.redraw), (instruction) => act({ do: "draw", kind: image.kind, revise: { image: image.path, instruction }, credits: image.redraw })) : null);
}

function actions(d) {
  const kept = d.directions.filter((x) => x.kept);
  if (!kept.length) return h("p", { className: "muted" }, "Keep at least one direction to go on.");
  if (kept.some((x) => !x.ready)) return null;
  const chosen = d.draws.find((x) => x.kind === state.form.kind) || d.draws[0];
  const kind = chosen && h("select", { "aria-label": "What to draw", onchange: () => { state.form.kind = kind.value; draw(); } }, d.draws.map((x) => h("option", { value: x.kind, selected: x === chosen }, x.label)));
  const drawing = d.pending.some((p) => !p.stopping);
  const n = state.form.screens || d.screenCount;
  const each = h("select", { "aria-label": "Screens from each direction", onchange: () => { state.form.screens = Number(each.value); draw(); } }, [1, 2, 3, 4].map((c) => h("option", { value: String(c), selected: c === n }, count(c, "screen") + " each")));
  const paid = h("input", { type: "checkbox", checked: Boolean(state.form.paid), onchange: () => { state.form.paid = paid.checked; } });
  const owed = d.designing;
  const titles = quoted(kept.map((x) => x.title));
  const built = kept.some((x) => x.screens.length);
  return h("div", { className: "panel" },
    owed ? h("p", {}, h("strong", {}, "Your agent is designing " + count(owed, "screen") + "."), " Each shows on its direction's card as it lands.") : null,
    h("h2", {}, built || owed ? "See more" : "See more before you choose"),
    chosen ? h("div", { className: "row" }, kind,
        h("button", { onclick: () => act({ do: "draw", kind: chosen.kind, directions: chosen.directions, credits: chosen.credits }) }, "Draw " + count(chosen.images, "image") + " for " + credits(chosen.credits)),
        drawing ? h("button", { onclick: () => act({ do: "stop" }) }, "Stop drawing") : null)
      : h("p", { className: "small muted" }, d.cannotDraw || "There's nothing to draw."),
    h("h2", {}, built || owed ? "Design them again" : "Or go on to real screens"),
    h("div", { className: "row" }, each, h("label", { className: "small" }, paid, "May draw paid photographs"),
      h("button", { className: "primary", onclick: () => act({ do: "build", count: n, generateImages: paid.checked }, "Design " + (n === 1 ? "a screen" : n + " screens, each a different take,") + " from " + titles + (paid.checked ? ". You may draw paid photographs for them." : ". Draw no paid images.") + ref()) }, "Design " + count(n * kept.length, "screen"))));
}

function draw() {
  const d = state.data;
  if (!d) return;
  // A poll that lands mid-sentence must not take the cursor away.
  const at = document.activeElement, label = at && at.getAttribute("aria-label"), caret = at && at.tagName === "INPUT" && at.type === "text" ? at.selectionStart : null;
  for (const [key, job] of wanted) if (!job.sent) wanted.delete(key);
  $("title").textContent = d.name;
  $("scheme").hidden = Boolean(d.keepsLook) || !d.directions.some((x) => x.ready);
  $("main").replaceChildren(...[
    state.asked ? askedPanel() : null,
    d.deciding ? decidingPanel(d) : null, briefPanel(d),
    d.brief && !d.deciding && d.directions.length === 0 ? (d.stage === "brief" ? proposeBar(d) : h("p", { className: "muted" }, "Your agent is proposing " + count(d.directionCount, "direction") + ".")) : null,
    d.directions.length ? h("div", { id: "cards" }, d.directions.flatMap((x) => state.open && state.open.dir === x.id ? [card(d, x), viewer()] : [card(d, x)])) : null,
    d.directions.length && !d.deciding ? actions(d) : null,
  ].filter(Boolean));
  if (label) { const back = [...document.querySelectorAll("[aria-label]")].find((e) => e.getAttribute("aria-label") === label); if (back) { back.focus({ preventScroll: true }); if (caret !== null && back.setSelectionRange) back.setSelectionRange(caret, caret); } }
  if (state.note) return say(state.note, true);
  say("Live · " + (d.cannotDraw && d.draws.length === 0 ? d.cannotDraw : "your choices save as you make them"));
}
function take(r) { if (r.unchanged) return false; state.data = r; state.version = r.version; return true; }

/** A view the canvas can reach through goes on asking while hidden: the canvas is what covers it. */
const linked = () => Boolean(state.chatKey) && !state.gone;
const resting = () => document.hidden && !linked();
function schedule(ms) { clearTimeout(state.timer); if (!resting() && state.id) state.timer = setTimeout(refresh, ms); }
async function refresh() {
  if (!state.id || state.busy) return;
  let failed = false;
  try {
    const id = state.id, chatKey = state.chatKey;
    const args = { id, ...(state.version ? { since: state.version } : {}), ...(linked() ? { chatKey } : {}) };
    const r = await callTool("sketchbook_view_state", args);
    if (id !== state.id || chatKey !== state.chatKey) return;
    // A newer view took over, or the daemon restarted: this one goes back to only watching.
    if (r.chatGone) state.gone = true;
    const asked = r.chatRequest && r.chatRequest.press && r.chatRequest.id !== state.told ? r.chatRequest : null;
    const moved = (asked && asked.id) !== (state.asked && state.asked.id);
    state.asked = asked;
    if (r.chatRequest && !r.chatRequest.press && chatKey) {
      // Polling goes on while the host holds the message, so the relay still sees this view live.
      const request = r.chatRequest.id;
      void tell(r.chatRequest.text).then(() => true, () => false).then((delivered) =>
        callTool("sketchbook_view_state", { id, chatKey, chatReceipt: { id: request, delivered } }).catch(() => {}));
    }
    const back = $("dot").className !== "dot live";
    $("dot").className = "dot live";
    if (state.busy) return;
    // After a call that failed, say Live again even when nothing else changed.
    if (take(r) || ((back || moved) && state.data)) { state.delay = BASE_MS; draw(); }
    else state.delay = state.data && state.data.pending.length ? BASE_MS : Math.min(MAX_MS, state.delay * 1.5);
  } catch (err) { $("dot").className = "dot"; say(err.message, true); state.delay = MAX_MS; failed = true; }
  schedule(linked() && !failed ? BASE_MS : state.delay);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); else if (resting()) clearTimeout(state.timer); });
$("scheme").onclick = () => { state.dark = !state.dark; $("scheme").setAttribute("aria-pressed", String(state.dark)); draw(); };
new ResizeObserver(() => notify("ui/notifications/size-changed", { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight })).observe(document.documentElement);

handlers["ui/notifications/tool-result"] = (p) => {
  if (p && p.isError) return say(errorText(p) || "The sketchbook couldn't be shown.", true);
  const { id, chatKey = null } = (p && p.structuredContent) || {};
  if (!id || (id === state.id && chatKey === state.chatKey)) return;
  Object.assign(state, { id, chatKey, gone: false, version: null, data: null, open: null, asked: null, form: {}, delay: BASE_MS });
  refresh();
};
handlers["ui/notifications/host-context-changed"] = applyContext;
handlers["ui/resource-teardown"] = () => { clearTimeout(state.timer); state.id = null; state.chatKey = null; return {}; };
connect("velloo-sketchbook-view");
</script></body></html>`;
