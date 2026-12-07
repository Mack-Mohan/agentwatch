// Arena: a click-through strip along the bottom of the screen where two fighters react
// to your agents. Fighters are your own images (themes/naruto/images/arena-left.*,
// arena-right.*); until you add them, two original ninja silhouettes stand in.
const { invoke } = window.__TAURI__.core;
const stage = document.getElementById("stage");
const fx = document.getElementById("fx");
const ring = document.getElementById("ring");

// Original stand-in fighters (generic ninjas, not any existing character).
const NINJA = (scarf, flip) => `<svg viewBox="0 0 60 90" ${flip ? 'style="transform:scaleX(-1)"' : ""}>
  <g fill="#15151c">
    <circle cx="30" cy="14" r="10"/>
    <path d="M22 26h16l6 26h-8l-2 10 6 24h-8l-5-20-5 20h-8l6-24-2-10h-8z"/>
    <path d="M38 30l14 8-2 4-14-6z"/>
    <path d="M22 30l-10 12 3 3 11-10z"/>
  </g>
  <rect x="20" y="10" width="20" height="5" rx="2" fill="#9aa6b6"/>
  <path d="M20 26h20v5H20z" fill="${scarf}"/>
  <path d="M21 27c-8 2-14 6-18 12 6-2 12-4 18-7z" fill="${scarf}"/>
</svg>`;

let state = null, prev = new Map(), primed = false;

// ── scene playlist: your fight GIFs, crossfading in rotation ──────────
const scenesEl = document.getElementById("scenes");
const imgA = scenesEl.querySelector("img.a"), imgB = scenesEl.querySelector("img.b");
let scenes = [], idleScene = null, sceneIdx = -1, front = imgA, shown = null, lastSwap = 0;
const ROTATE_MS = 16000;

async function loadScenes() {
  let list = [];
  try { list = (await invoke("arena_scenes", { theme: "naruto" })) || []; } catch {}
  if (list.length !== scenes.length) order = [];   // files added/removed: reshuffle
  scenes = list;
  try {
    const u = await invoke("load_image", { theme: "naruto", slot: "arena-idle" });
    idleScene = typeof u === "string" && u.startsWith("data:image/") ? u : null;
  } catch { idleScene = null; }
  document.body.classList.toggle("has-scenes", scenes.length > 0);
}

// Crossfade to a new image (the two <img>s swap roles). Doesn't rely on the load event,
// which never fires when an <img> gets the same src it already had.
function show(url) {
  if (!url || url === shown) return;
  const back = front === imgA ? imgB : imgA;
  shown = url;
  lastSwap = Date.now();
  back.removeAttribute("src");
  back.src = url;
  const swap = () => {
    if (shown !== url) return;                  // a newer scene was requested meanwhile
    back.classList.add("on");
    front.classList.remove("on");
    front = back;
  };
  let done = false;
  const go = () => { if (!done) { done = true; swap(); } };
  back.onload = go; back.onerror = go;
  if (back.decode) back.decode().then(go, go);
  setTimeout(go, 500);                          // never wait on events that may not come
}

// Shuffled playlist: every fight plays once per round, never the same one twice in a row.
let order = [];
function nextScene() {
  if (!scenes.length) return;
  if (!order.length) {
    order = scenes.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    if (order.length > 1 && order[0] === sceneIdx) order.push(order.shift());
  }
  sceneIdx = order.shift();
  show(scenes[sceneIdx]);
}

function driveScenes(mode) {
  if (!scenes.length) return;
  if (mode === "idle" && idleScene) { show(idleScene); return; }
  // fighting (or waiting): rotate through the fights
  if (shown === idleScene || shown === null || Date.now() - lastSwap > ROTATE_MS) nextScene();
}

async function loadFighters() {
  for (const side of ["left", "right"]) {
    const body = document.querySelector(`.fighter.${side} .body`);
    let url = null;
    try { url = await invoke("load_image", { theme: "naruto", slot: `arena-${side}` }); } catch {}
    body.replaceChildren();
    if (typeof url === "string" && url.startsWith("data:image/")) {
      const img = document.createElement("img");
      img.src = url; img.alt = "";
      body.append(img);
      body.classList.add("custom");
    } else {
      body.innerHTML = NINJA(side === "left" ? "#ff8a3d" : "#4f7dff", side === "right");
      body.classList.remove("custom");
    }
  }
}

function puff() {
  const p = document.createElement("div");
  p.className = "poof";
  const r = ring.getBoundingClientRect();
  p.style.left = `${r.left + r.width * (0.2 + Math.random() * 0.6)}px`;
  p.style.bottom = `${20 + Math.random() * 30}px`;
  p.innerHTML = '<svg viewBox="0 0 120 80"><circle cx="38" cy="46" r="20"/><circle cx="60" cy="34" r="25"/><circle cx="84" cy="46" r="20"/><circle cx="50" cy="56" r="17"/><circle cx="72" cy="57" r="17"/></svg><b>POOF!</b>';
  fx.append(p);
  setTimeout(() => p.remove(), 1400);
}

function apply(st) {
  const running = st.running || 0, waiting = st.waiting || 0, bad = st.unhealthy || 0;
  const mode = waiting ? "waiting" : running ? "fight" : "idle";
  stage.className = mode + (bad ? " genjutsu" : "");
  driveScenes(mode);
  // more agents, faster fight
  stage.style.setProperty("--speed", `${Math.max(0.8, 1.9 - 0.18 * running).toFixed(2)}s`);

  // a subagent finished -> smoke puff in the arena
  for (const s of st.sessions || []) {
    for (const a of s.agents || []) {
      const was = prev.get(a.id);
      if (primed && was && was !== "done" && a.status === "done") puff();
      prev.set(a.id, a.status);
    }
  }
  primed = true;
}

async function poll() {
  try { state = JSON.parse(await invoke("get_state")); apply(state); }
  catch { stage.className = "idle"; }
}

loadFighters();
loadScenes().then(poll);
setInterval(poll, 1000);
setInterval(() => { loadFighters(); loadScenes(); }, 60000);   // pick up new images without a restart
