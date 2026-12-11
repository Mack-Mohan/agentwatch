const { invoke } = window.__TAURI__.core;
const { getCurrentWindow } = window.__TAURI__.window;
const { LogicalSize } = window.__TAURI__.dpi;
const win = getCurrentWindow();

const $ = (id) => document.getElementById(id);
const panel = $("panel"), list = $("list"), summary = $("summary"), usage = $("usage");
const open = new Set();            // expanded card ids
const confirmUntil = new Map();    // stop-button key -> expiry (two-step confirm)
const STRIP_SECS = 120;
let lastHeight = 0, lastSummary = "";

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
let compact = store.get("compact", false);
let glass = store.get("glass", false);
let currentView = store.get("providerView", "claude");

/* ── tiny DOM helpers ─────────────────────────────────────────── */
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;   // textContent only: prompts/paths are untrusted
  return n;
}
const NS = "http://www.w3.org/2000/svg";
function svg(d, vb = "0 0 16 16", cls) {
  const s = document.createElementNS(NS, "svg");
  s.setAttribute("viewBox", vb);
  s.setAttribute("aria-hidden", "true");
  if (cls) s.setAttribute("class", cls);
  const p = document.createElementNS(NS, "path");
  p.setAttribute("d", d);
  s.append(p);
  return s;
}

const ICON = {
  read: "M2 3.5h4a2 2 0 0 1 2 2V13a1.5 1.5 0 0 0-1.5-1.5H2zM14 3.5h-4a2 2 0 0 0-2 2V13a1.5 1.5 0 0 1 1.5-1.5H14z",
  edit: "M10.8 2.7l2.5 2.5L6 12.5 3 13.2l.7-3z",
  run: "M2.5 4l4 4-4 4M8.5 12.5h5",
  search: "M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.3 10.3 14 14",
  web: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM2 8h12M8 2c2.2 2.2 2.2 9.8 0 12M8 2c-2.2 2.2-2.2 9.8 0 12",
  agent: "M5 7a2.2 2.2 0 1 0 0-4.4A2.2 2.2 0 0 0 5 7zM11 13.4A2.2 2.2 0 1 0 11 9a2.2 2.2 0 0 0 0 4.4zM6.3 6.6l3.4 3",
  mcp: "M6 2v3M10 2v3M4 5h8v2.5a4 4 0 0 1-8 0zM8 11.5V14",
  plan: "M6 4h7.5M6 8h7.5M6 12h7.5M2.6 4h.1M2.6 8h.1M2.6 12h.1",
  ask: "M6 6a2 2 0 1 1 2.8 1.8c-.5.3-.8.7-.8 1.2v.5M8 12h.01",
  other: "M8 8h.01M4 8h.01M12 8h.01",
  think: "M8 2v2.5M8 11.5V14M2 8h2.5M11.5 8H14M3.8 3.8l1.8 1.8M10.4 10.4l1.8 1.8M3.8 12.2l1.8-1.8M10.4 5.6l1.8-1.8",
  wait: "M8 5v3.5M8 11h.01M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12z",
  stop: "M4.5 4.5h7v7h-7z",
  idle: "M5 8h6",
  error: "M8 5v3.5M8 11h.01M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12z",
};

/* ── formatting ───────────────────────────────────────────────── */
function dur(s) {
  s = Math.max(0, Math.floor(s));
  if (s < 3600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`;
}
function ago(s) {
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
}
function tok(n) {
  if (n == null) return "–";
  if (n >= 1e9) return (n / 1e9).toFixed(1) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M";
  if (n >= 1e3) return Math.round(n / 1e3) + "k";
  return String(n);
}
function until(ts) {
  const s = Math.max(0, ts - Date.now() / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  return h ? `${h}h ${m}m` : `${m}m`;
}
function clock(ts) {
  const d = new Date(ts * 1000);
  const sameDay = d.toDateString() === new Date().toDateString();
  const t = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return sameDay ? t : `${d.toLocaleDateString([], { weekday: "short" })} ${t}`;
}
// Session title: your rename, else the provider's title, else the folder.
const sessionName = (x) => x.alias || x.name || x.project;
// Older AgentWatch state may have a Codex transcript under a Claude ID.
const sessionProvider = (x) => x.provider === "codex" || (x.transcript || "").includes("/.codex/sessions/") ? "codex" : "claude";
const level = (pct) => (pct >= 90 ? "bad" : pct >= 70 ? "warn" : "ok");

/* ── state shaping ────────────────────────────────────────────── */
// What one card shows as its headline: kind (colour/icon), verb, text, age.
function doing(x) {
  if (x.status === "waiting") return { kind: "wait", verb: "Needs you", text: x.waiting.replace(/^permission: /, "approve "), cls: "waiting" };
  if (x.status === "stopping") return { kind: "stop", verb: "Stopping", text: "at its next tool call…" };
  if (x.status === "error") return { kind: "error", verb: "Error", text: x.target };
  if (x.status === "running") {
    if (x.tool_age == null) return { kind: "think", verb: "Thinking", text: x.tool ? `after ${x.tool} ${x.target}` : "", age: x.quiet };
    return { kind: x.kind || "other", verb: x.verb || "Using", text: `${x.target || x.tool}`, age: x.tool_age, title: `${x.tool} ${x.target}` };
  }
  return null;
}

/* ── components ───────────────────────────────────────────────── */
function kicon(kind) {
  const k = el("span", `kicon k-${kind}`);
  k.append(svg(ICON[kind] || ICON.other));
  return k;
}

function stripEl(beats) {
  const s = el("div", "strip");
  s.setAttribute("aria-hidden", "true");
  const marks = el("div", "marks");
  for (let i = 0; i < 5; i++) marks.append(el("span"));
  s.append(marks);
  for (const [age, kind] of beats) {
    const t = el("span", `tick k-${kind}${kind === "error" ? " error" : ""}`);
    t.style.left = `${Math.max(0, 100 - (age / STRIP_SECS) * 100)}%`;
    s.append(t);
  }
  return s;
}

function stopButton(sid, aid, status) {
  const key = `${aid || sid}:stop`;
  const b = el("button", "stop");
  b.dataset.key = key;
  if (status === "stopping") {
    b.classList.add("cancel");
    b.textContent = "Undo";
    b.setAttribute("aria-label", "Cancel stop request");
    b.onclick = (e) => { e.stopPropagation(); invoke("stop_agent", { sessionId: sid, agentId: aid, cancel: true }).finally(poll); };
    return b;
  }
  const armed = (confirmUntil.get(key) || 0) > Date.now();
  if (armed) {
    b.classList.add("confirm");
    b.append(svg(ICON.stop), "Stop?");
    b.setAttribute("aria-label", "Confirm stop");
  } else {
    b.append(svg(ICON.stop));
    b.setAttribute("aria-label", aid ? "Stop this subagent" : "Stop this session’s turn");
    b.title = aid ? "Stop subagent (at its next tool call)" : "Stop session turn (at its next tool call)";
  }
  b.onclick = (e) => {
    e.stopPropagation();
    if ((confirmUntil.get(key) || 0) > Date.now()) {
      confirmUntil.delete(key);
      invoke("stop_agent", { sessionId: sid, agentId: aid, cancel: false }).finally(poll);
    } else {
      confirmUntil.set(key, Date.now() + 3000);
      render();
      setTimeout(render, 3100);
    }
  };
  return b;
}

function healthTag(x) {
  if (x.status === "waiting") return el("span", "tag waiting", "needs you");
  if (x.status === "stopping") return el("span", "tag stopping", "stopping");
  if (x.status === "error") return el("span", "tag error", "error");
  if (x.status === "idle") return el("span", "tag idle", "idle");
  if (x.health && x.health.level !== "ok") {
    const t = el("span", `tag ${x.health.level}`, x.health.label);
    t.title = x.health.why || "";
    return t;
  }
  return null;
}

function meters(x, extra) {
  const m = el("div", "meters");
  const ctx = x.ctx;
  if (ctx && ctx.size) {
    const pct = Math.min(100, ctx.pct ?? Math.round((100 * ctx.used) / ctx.size));
    const c = el("span", "m");
    const bar = el("span", "ctx");
    const fill = el("i", `lvl-${level(pct)}`);
    fill.style.width = `${pct}%`;
    bar.append(fill);
    c.append("ctx", bar, el("b", null, `${pct}%`));
    c.title = `Context ${tok(ctx.used)} / ${tok(ctx.size)}${ctx.estimated ? " (estimated)" : ""}`;
    m.append(c);
  } else if (x.tokens && x.tokens.ctx) {
    const c = el("span", "m");
    c.append("ctx", el("b", null, tok(x.tokens.ctx)));
    c.title = "Current context size";
    m.append(c);
  }
  if (x.tokens) {
    const t = el("span", "m");
    t.append(el("b", null, tok(x.tokens.total)), "tok");
    t.title = `in ${tok(x.tokens.in)} · cache write ${tok(x.tokens.cache_write)} · cache read ${tok(x.tokens.cache_read)} · out ${tok(x.tokens.out)} · ${x.tokens.calls} requests`;
    m.append(t);
  }
  if (extra) for (const e of extra) if (e) m.append(e);
  if (["running", "stopping"].includes(x.status)) {
    const lvl = x.health?.level || "ok";
    const q = el("span", `m quiet ${lvl}`);
    q.append(x.tool_age != null ? "tool " : "quiet ", el("b", null, ago(x.tool_age ?? x.quiet)));
    if (x.health?.why) q.title = x.health.why;
    m.append(q);
  }
  return m;
}

/* ── spend visuals ────────────────────────────────────────────── */
const money = (v) => (v == null ? null : v >= 100 ? `$${v.toFixed(0)}` : v >= 1 ? `$${v.toFixed(2)}` : `${Math.round(v * 100)}¢`);
const pct = (f) => (f >= 0.995 ? "100%" : f < 0.01 && f > 0 ? "<1%" : `${Math.round(f * 100)}%`);

function sparkline(series, cls = "spark") {
  const W = 72, H = 16;
  const s = document.createElementNS(NS, "svg");
  s.setAttribute("viewBox", `0 0 ${W} ${H}`);
  s.setAttribute("class", cls);
  s.setAttribute("aria-hidden", "true");
  const pts = series.slice(-60);
  if (pts.length < 2) return s;
  const max = Math.max(...pts, 1);
  const xy = pts.map((v, i) => [(i / (pts.length - 1)) * W, H - 1 - (v / max) * (H - 2)]);
  const line = xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = document.createElementNS(NS, "polygon");
  area.setAttribute("class", "area");
  area.setAttribute("points", `0,${H} ${line} ${W},${H}`);
  const pl = document.createElementNS(NS, "polyline");
  pl.setAttribute("points", line);
  const dotEl = document.createElementNS(NS, "circle");
  const [lx, ly] = xy[xy.length - 1];
  dotEl.setAttribute("cx", lx); dotEl.setAttribute("cy", ly); dotEl.setAttribute("r", "1.8");
  s.append(area, pl, dotEl);
  return s;
}

function rateText(sp) {
  if (sp.usd_rate != null && sp.usd_rate > 0) return `${money(sp.usd_rate)}/min`;
  if (sp.rate > 0) return `${tok(sp.rate)}/min`;
  return "idle";
}

function spendBlock(s) {
  const sp = s.spend;
  if (!sp) return null;
  const segs = sp.segments.filter((x) => x.weighted > 0);
  const box = el("div", "spend");

  const hdr = el("div", "hdr");
  hdr.append(s.provider === "codex" ? (segs.length > 1 ? "tokens by agent" : "tokens") : (segs.length > 1 ? "spend by agent" : "spend"));
  const r = el("span", "rate");
  r.append(sparkline(sp.burn), el("b", null, rateText(sp)));
  r.title = `${s.provider === "codex" ? "Token use" : "Spend rate"} over the last 30 min (sampled every 30 s)`;
  hdr.append(r);
  box.append(hdr);
  if (segs.length < 2) return box;

  const bar = el("div", "sbar");
  bar.setAttribute("role", "img");
  bar.setAttribute("aria-label", "Spend share: " + segs.map((x) => `${x.label} ${pct(x.share)}`).join(", "));
  for (const x of segs) {
    const seg = el("span", `seg c-${x.slot}${["running", "waiting", "stopping"].includes(x.status) ? " live" : ""}`);
    seg.style.flexGrow = String(Math.max(x.share, 0.004));
    seg.style.flexBasis = "0";
    const name = x.id === "other" ? `other (${x.n} agents)` : `${x.label}${x.desc ? " — " + x.desc : ""}`;
    seg.title = `${name}\n${money(x.cost) ?? ""} ${pct(x.share)} of session · ${tok(x.total)} tokens`;
    bar.append(seg);
  }
  box.append(bar);

  const legend = el("div", "legend");
  const ranked = [...segs].sort((a, b) => b.weighted - a.weighted);
  const shown = ranked.slice(0, 4);
  for (const x of shown) {
    const nm = el("span", "nm");
    if (x.id === "other") nm.append(`other `, el("small", null, `${x.n} agents`));
    else nm.append(x.label, x.desc ? el("small", null, ` ${x.desc}`) : "");
    legend.append(el("span", `sw c-${x.slot}`), nm, el("span", "v", money(x.cost) ?? tok(x.total)), el("span", "p", pct(x.share)));
  }
  if (ranked.length > shown.length) {
    legend.append(el("span"), el("span", "more", `+${ranked.length - shown.length} more · hover the bar`));
  }
  box.append(legend);
  return box;
}

function detail(x, links) {
  const box = el("div", "recent");
  if (x.health?.why) box.append(el("div", null, `⚑ ${x.health.why}`));
  if (!x.recent.length) box.append(el("div", null, "no tool calls yet"));
  for (const [a, text] of [...x.recent].reverse()) {
    const d = el("div");
    d.append(el("span", "ago", `${a}s`), text);
    box.append(d);
  }
  if (x.tokens) {
    box.append(el("div", "breakdown",
      `in ${tok(x.tokens.in)} · c.write ${tok(x.tokens.cache_write)} · c.read ${tok(x.tokens.cache_read)} · out ${tok(x.tokens.out)}`));
  }
  if (links) box.append(links);
  return box;
}

/* ── rename ───────────────────────────────────────────────────── */
let editing = null;   // { key, sid, aid } while a name field is open (pauses list redraw)

function startEdit(sid, aid) {
  editing = { key: aid || sid, sid, aid };
  render(true);
  const inp = document.querySelector("input.rename");
  if (inp) { inp.focus(); inp.select(); }
}

function finishEdit(save, value) {
  if (!editing) return;
  const { sid, aid, key } = editing;
  editing = null;
  const done = () => { poll().then(() => document.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus()); };
  if (save) invoke("rename", { sessionId: sid, agentId: aid || null, name: value }).catch(() => {}).finally(done);
  else done();
}

function renameInput(x, isSub) {
  const inp = el("input", "rename");
  inp.type = "text";
  inp.maxLength = 60;
  inp.value = isSub ? (x.alias || x.type) : sessionName(x);
  inp.placeholder = isSub ? x.type : (x.name || x.project);
  inp.setAttribute("aria-label", `Rename ${isSub ? "subagent" : "session"} (empty restores the default)`);
  // Leaving the default untouched must not freeze it as a custom name.
  const commit = () => finishEdit(true, !x.alias && inp.value.trim() === inp.placeholder ? "" : inp.value);
  inp.onkeydown = (e) => {
    if (e.key === "Enter") { e.preventDefault(); commit(); }
    else if (e.key === "Escape") { e.preventDefault(); finishEdit(false); }
  };
  inp.onblur = commit;
  return inp;
}

function card(x, { sid, aid, isSub }) {
  const h = x.health?.level || "ok";
  const c = el("article", `card st-${x.status}${x.status === "running" && h !== "ok" ? ` h-${h}` : ""}${isSub ? " sub" : ""}`);
  const id = aid || sid;

  // head: [chev title subtitle] [tag elapsed stop]
  const head = el("div", "head");
  const tg = el("button", "toggle");
  tg.dataset.key = id;
  tg.setAttribute("aria-expanded", String(open.has(id)));
  tg.onclick = () => { open.has(id) ? open.delete(id) : open.add(id); render(); };
  tg.ondblclick = (e) => { e.preventDefault(); startEdit(sid, aid || null); };
  tg.onkeydown = (e) => { if (e.key === "F2") { e.preventDefault(); startEdit(sid, aid || null); } };
  tg.title = "Click to expand · double-click or F2 to rename";
  tg.append(svg("M2.5 1 5.5 4 2.5 7", "0 0 8 8", "chev"));
  const isEditing = editing && editing.key === id;
  if (isSub) {
    const sw = el("span", `title-sw c-${x.slot ?? 0}`);
    sw.setAttribute("aria-hidden", "true");
    const label = x.alias || x.type;
    const subt = x.alias ? `${x.type} · ${x.description || ""}` : x.description || "";
    tg.append(sw);
    if (!isEditing) tg.append(el("span", "title", label), el("span", "subtitle", subt));
    tg.setAttribute("aria-label", `${label} subagent ${subt}, ${x.status}`);
  } else {
    const label = sessionName(x);
    if (!isEditing) tg.append(el("span", "title", label));
    const provider = sessionProvider(x);
    tg.append(el("span", `provider-badge provider-${provider}`, provider === "codex" ? "CODEX" : "CLAUDE"));
    const sub = [label !== x.project ? x.project : "", x.alias && x.name !== x.alias ? x.name : "", x.model].filter(Boolean).join(" · ");
    if (sub && !isEditing) tg.append(el("span", "subtitle", sub));
    tg.setAttribute("aria-label", `${label}, ${x.status}`);
  }
  const right = el("span", "right");
  if (isSub && x.background) right.append(el("span", "tag bg", "bg"));
  const tag = healthTag(x);
  if (tag) right.append(tag);
  right.append(el("span", "elapsed", x.status === "done" ? `✓ ${dur(x.elapsed)}` : dur(x.elapsed)));
  if (["running", "waiting", "stopping"].includes(x.status)) right.append(stopButton(sid, aid || null, x.status));
  if (isEditing) {
    // keep the chevron/swatch, replace the label with an input
    const wrap = el("div", "toggle editing");
    wrap.append(...tg.childNodes, renameInput(x, isSub));
    head.append(wrap, right);
  } else {
    head.append(tg, right);
  }
  c.append(head);

  // headline
  const d = doing(x);
  if (d) {
    const row = el("div", `doing k-${d.kind}${d.cls ? " " + d.cls : ""}`);
    const text = el("span", "text");
    text.append(el("span", "verb", d.verb), d.text || "");
    if (d.title) text.title = d.title;
    row.append(kicon(d.kind), text);
    c.append(row);
  } else if (!isSub && x.prompt) {
    c.append(el("div", "prompt", `“${x.prompt}”`));
  }
  if (d && !isSub && x.prompt) c.append(el("div", "prompt", `“${x.prompt}”`));

  if (["running", "waiting", "stopping"].includes(x.status)) c.append(stripEl(x.beats));

  const costEl = !isSub && x.cost != null ? (() => { const s = el("span", "m"); s.append(el("b", null, `$${x.cost.toFixed(2)}`)); s.title = "Session cost so far"; return s; })() : null;
  c.append(meters(x, [costEl]));

  if (open.has(id)) {
    const links = el("div", "links");
    const rn = el("button", null, "Rename");
    rn.dataset.key = `${id}:rename`;
    rn.onclick = () => startEdit(sid, aid || null);
    links.append(rn);
    if (!isSub) {
      const t = el("button", null, "Open in Terminal");
      t.dataset.key = `${sid}:term`;
      t.onclick = () => invoke("reveal", { kind: "terminal", path: x.cwd }).catch(() => {});
      links.append(t);
      if (x.transcript) {
        const tr = el("button", null, "Transcript");
        tr.dataset.key = `${sid}:tr`;
        tr.onclick = () => invoke("reveal", { kind: "transcript", path: x.transcript }).catch(() => {});
        links.append(tr);
      }
    }
    c.append(detail(x, links));
  }
  return c;
}

function sessionCard(s) {
  const c = card(s, { sid: s.id });
  const live = s.agents.filter((a) => a.status !== "done");
  const done = s.agents.filter((a) => a.status === "done");
  // order live agents as a tree (parent before child)
  const byParent = new Map();
  for (const a of live) { const p = live.some((b) => b.id === a.parent) ? a.parent : null; (byParent.get(p) || byParent.set(p, []).get(p)).push(a); }
  const walk = (p, depth) => (byParent.get(p) || []).flatMap((a) => [[a, depth], ...walk(a.id, depth + 1)]);
  for (const [a, depth] of walk(null, 0)) {
    const sc = card(a, { sid: s.id, aid: a.id, isSub: true });
    if (depth) sc.style.marginLeft = `${depth * 12}px`;
    c.append(sc);
  }
  const spend = spendBlock(s);
  if (spend) c.append(spend);
  if (done.length) {
    const key = `${s.id}:done`;
    const f = el("div", "finished");
    const b = el("button");
    b.dataset.key = key;
    b.setAttribute("aria-expanded", String(open.has(key)));
    const total = done.reduce((n, a) => n + (a.tokens?.total || 0), 0);
    b.append(svg("M2.5 1 5.5 4 2.5 7", "0 0 8 8", "chev"), `✓ ${done.length} finished subagent${done.length > 1 ? "s" : ""}`, total ? ` · ${tok(total)} tok` : "");
    b.onclick = () => { open.has(key) ? open.delete(key) : open.add(key); render(); };
    f.append(b);
    if (open.has(key)) {
      for (const a of [...done].reverse()) {
        const r = el("div", "donerow");
        const sw = el("span", `title-sw c-${a.slot ?? 0}`);
        sw.style.alignSelf = "center";
        r.append(sw, el("span", null, a.alias || a.type), el("span", "d", a.description || ""), el("span", "num", tok(a.tokens?.total)), el("span", "num", dur(a.elapsed)));
        f.append(r);
      }
    }
    c.append(f);
  }
  return c;
}

function gauges(st) {
  const frag = [];
  const L = st.limits || {};
  for (const g of Object.values(L)) {
    const row = el("div", "gauge");
    const label = g.label || "Usage";
    const bar = el("div", "bar");
    const fill = el("div", `fill lvl-${level(g.pct)}`);
    fill.style.width = `${Math.min(100, g.pct)}%`;
    const f = g.forecast;
    if (f && f.at_reset > g.pct) {          // faint segment: where this pace lands by the reset
      const proj = el("div", `proj lvl-${level(f.at_reset)}`);
      proj.style.width = `${Math.min(100, f.at_reset)}%`;
      bar.append(proj);
    }
    bar.append(fill);
    const pace = f ? `${f.basis === "recent" ? "last hour's" : "this window's average"} pace (${f.rate_h < 1 ? f.rate_h.toFixed(1) : Math.round(f.rate_h)}%/h)` : "";
    const outText = f?.hits ? (g.pct >= 100 ? "limit reached" : `out ~${clock(f.eta)}`) : "";
    bar.setAttribute("role", "meter");
    bar.setAttribute("aria-valuemin", "0"); bar.setAttribute("aria-valuemax", "100"); bar.setAttribute("aria-valuenow", String(g.pct));
    bar.setAttribute("aria-label", `${label} usage ${g.pct} percent, resets ${clock(g.resets_at)}` +
      (f ? (f.hits ? `, at this pace ${outText.replace("~", "around ")}` : `, about ${f.at_reset} percent by reset at this pace`) : ""));
    const val = el("span", "val");
    if (f?.hits) val.append(el("b", null, `${g.pct}%`), " · ", el("span", "out", outText));
    else val.append(el("b", null, `${g.pct}%`), ` · resets ${until(g.resets_at)}`);
    val.title = `Resets ${clock(g.resets_at)}` +
      (f ? (f.hits ? ` · at the ${pace} you hit 100% ~${clock(f.eta)}, ${ago(Math.max(0, Math.round(g.resets_at - f.eta)))} before the reset` : ` · at the ${pace}: ~${f.at_reset}% by reset`) : "") +
      (g.age > 600 ? ` · data from ${ago(g.age)} ago` : "");
    row.append(el("span", "lbl", label), bar, val);
    frag.push(row);
  }
  const tot = el("div", "totals");
  const a = el("span"), b = el("span");
  if (currentView === "codex") a.append("Codex tokens ", el("b", null, tok(st.tokens)));
  else {
    a.append("Claude spend ", el("b", null, `$${(st.cost || 0).toFixed(2)}`));
    b.append(el("b", null, tok(st.tokens)), " tokens");
  }
  const live = st.sessions.reduce((n, s) => n + s.agents.filter((x) => x.status !== "done").length, 0);
  const c = el("span"); c.append(el("b", null, String(live)), " live subagents");
  const d = el("span");
  d.style.marginLeft = "auto";
  d.style.display = "inline-flex"; d.style.alignItems = "center"; d.style.gap = "5px";
  const tokenRate = st.sessions.reduce((n, s) => n + (s.spend?.rate || 0), 0);
  const rate = currentView === "codex" ? (tokenRate > 0 ? `${tok(tokenRate)}/min` : "idle") : (st.usd_rate > 0 ? `${money(st.usd_rate)}/min` : "–");
  d.append(sparkline(st.burn || []), el("b", null, rate));
  d.title = currentView === "codex" ? "Codex token rate across sessions, last 30 min" : "Claude spend rate across sessions, last 30 min";
  tot.append(a, b, c, d);
  frag.push(tot);
  return frag;
}

/* ── render loop ──────────────────────────────────────────────── */
let state = null, offline = false;

function scopedState() {
  if (!state) return null;
  const sessions = currentView === "all" ? state.sessions : state.sessions.filter((s) => sessionProvider(s) === currentView);
  const targets = sessions.flatMap((s) => [s, ...s.agents]);
  const live = targets.filter((x) => ["running", "stopping"].includes(x.status));
  const limits = Object.fromEntries(Object.entries(state.limits || {}).filter(([key]) =>
    currentView === "all" || (currentView === "codex" ? key.startsWith("codex") : !key.startsWith("codex"))));
  if (currentView === "all") return { ...state, sessions, limits };
  const sum = (fn) => sessions.reduce((n, s) => n + (fn(s) || 0), 0);
  const burnLength = Math.max(0, ...sessions.map((s) => s.spend?.burn?.length || 0));
  const burn = Array.from({ length: burnLength }, (_, i) => sessions.reduce((n, s) => n + (s.spend?.burn?.[i] || 0), 0));
  return {
    ...state,
    sessions,
    limits,
    waiting: targets.filter((x) => x.status === "waiting").length,
    running: live.length,
    unhealthy: live.filter((x) => x.health?.level !== "ok").length,
    cost: currentView === "claude" ? sum((s) => s.cost) : 0,
    tokens: sessions.reduce((n, s) => n + (s.tokens?.total || 0) + s.agents.reduce((m, a) => m + (a.tokens?.total || 0), 0), 0),
    burn,
    usd_rate: currentView === "claude" ? sum((s) => s.spend?.usd_rate) : 0,
  };
}

function renderViews() {
  const counts = { claude: 0, codex: 0 };
  for (const s of state?.sessions || []) counts[sessionProvider(s)]++;
  for (const button of document.querySelectorAll("#views [data-view]")) {
    const view = button.dataset.view;
    const label = view === "all" ? "All" : view === "claude" ? "Claude" : "Codex";
    button.textContent = view === "all" ? `${label} · ${counts.claude + counts.codex}` : `${label} · ${counts[view]}`;
    button.setAttribute("aria-selected", String(view === currentView));
    button.tabIndex = view === currentView ? 0 : -1;
  }
}

function renderSummary() {
  const chips = [];
  const scoped = scopedState();
  if (offline) chips.push(["off", "daemon offline"]);
  else if (scoped) {
    if (scoped.waiting) chips.push(["wait", `${scoped.waiting} needs you`]);
    if (scoped.unhealthy) chips.push(["bad", `${scoped.unhealthy} stuck?`]);
    if (scoped.running) chips.push(["run", `${scoped.running} running`]);
    else if (!scoped.waiting && !scoped.unhealthy) chips.push(["idle", "all idle"]);
  }
  const text = chips.map((c) => c[1]).join(", ");
  if (text === lastSummary) return;
  lastSummary = text;
  summary.replaceChildren(...chips.map(([cls, t]) => {
    const c = el("span", `chip ${cls}`);
    const [n, ...rest] = t.split(" ");
    if (/^\d+$/.test(n)) c.append(el("span", "big", n), rest.join(" ")); else c.textContent = t;
    return c;
  }));
}

function render(force = false) {
  if (editing && !force) {          // don't wipe the name field mid-typing
    renderSummary();
    if (state && !offline) usage.replaceChildren(...gauges(scopedState()));
    return;
  }
  const focusKey = document.activeElement?.dataset?.key;
  document.body.classList.toggle("compact", compact);
  $("compact").setAttribute("aria-pressed", String(compact));
  renderViews();
  renderSummary();

  if (offline) {
    panel.classList.remove("alert");
    usage.replaceChildren();
    list.replaceChildren(el("div", "empty off", "agentwatchd isn’t reachable on 127.0.0.1:7777"));
  } else if (state) {
    const scoped = scopedState();
    panel.classList.toggle("alert", scoped.waiting > 0);
    usage.replaceChildren(...gauges(scoped));
    const label = currentView === "all" ? "agent" : currentView === "codex" ? "Codex" : "Claude";
    list.setAttribute("aria-label", `${label} sessions`);
    list.replaceChildren(...(scoped.sessions.length ? scoped.sessions.map(sessionCard) : [el("div", "empty", `No ${label} sessions`)]));
  }
  if (focusKey) document.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus();
  fit();
}

// Match the window to the panel. Compare with the real window height (not a cached
// value) so a resize that didn't take effect is retried instead of leaving a gap.
function fit() {
  const h = Math.min(Math.ceil(panel.getBoundingClientRect().height), 720);
  const mismatch = Math.abs(h - window.innerHeight) > 1;
  const newTarget = h !== lastHeight;
  if (mismatch && (newTarget || Date.now() - lastFit > 1500)) {
    lastHeight = h;
    lastFit = Date.now();
    win.setSize(new LogicalSize(window.innerWidth, h)).catch(() => {});
  }
}
let lastFit = 0;
new ResizeObserver(() => fit()).observe(panel);

// Remember where the window was dragged to.
(async () => {
  const pos = store.get("pos", null);
  const { PhysicalPosition } = window.__TAURI__.dpi;
  if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
    await win.setPosition(new PhysicalPosition(pos.x, pos.y)).catch(() => {});
  }
  let t = 0;
  await win.onMoved(({ payload }) => {
    clearTimeout(t);
    t = setTimeout(() => store.set("pos", { x: payload.x, y: payload.y }), 300);
  }).catch(() => {});
})();

// Banner once when something newly needs you or turns unhealthy (not on first load).
const alerted = new Map();   // id -> alert kind already sent
let primed = false;
function checkAlerts(st) {
  const seen = new Set();
  for (const s of st.sessions) {
    for (const x of [s, ...s.agents]) {
      const id = x.id;
      seen.add(id);
      let kind = null, title = "", body = "";
      const who = x === s ? sessionName(s) : `${sessionName(s)} › ${x.alias || x.type}`;
      if (x.status === "waiting") { kind = "wait"; title = `${who} needs you`; body = x.waiting || "Waiting for input"; }
      else if (x.status === "running" && x.health?.level === "bad") { kind = `bad:${x.health.label}`; title = `${who}: ${x.health.label}`; body = x.health.why || ""; }
      if (!kind) { alerted.delete(id); continue; }
      if (alerted.get(id) === kind) continue;
      alerted.set(id, kind);
      if (primed) invoke("notify", { title, body }).catch(() => {});
    }
  }
  for (const id of alerted.keys()) if (!seen.has(id)) alerted.delete(id);
  primed = true;
}

async function poll() {
  try { state = JSON.parse(await invoke("get_state")); offline = false; checkAlerts(state); }
  catch { offline = true; }
  render();
}

$("close").onclick = () => win.hide(); // reopen from the menu-bar icon or the Dock; quit with ⌘Q
for (const button of document.querySelectorAll("#views [data-view]")) {
  button.onclick = () => { currentView = button.dataset.view; store.set("providerView", currentView); render(true); };
}
function applyGlass() {
  document.body.classList.toggle("glass", glass);
  $("glass").setAttribute("aria-pressed", String(glass));
}
$("glass").onclick = () => { glass = !glass; store.set("glass", glass); applyGlass(); };
applyGlass();
$("compact").onclick = () => { compact = !compact; store.set("compact", compact); render(); };
poll();
setInterval(poll, 1000);
