// Naruto mode effects: an always-on ambient layer (drifting leaves, chakra) and one-shot
// moments (shadow clone puffs, scroll banners, Kai! flash, mission-complete stamp).
// All artwork here is original SVG, inspired by the show; no assets from it.
// Everything is skipped when the viewer prefers reduced motion.

const NarutoFX = (() => {
  const SVGNS = "http://www.w3.org/2000/svg";
  const reduce = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let layer = null, ambient = null, on = false;
  // Character images you add locally (themes/naruto/images/<slot>.*), as data: URLs.
  const SLOTS = ["hello", "spawn", "wait", "stuck", "dispel", "complete", "stop", "mascot", "idle"];
  let images = {};
  let cameoUntil = 0;

  // ── original artwork ───────────────────────────────────────────
  const ART = {
    shuriken: `<svg viewBox="0 0 32 32"><path fill-rule="evenodd" d="M16 1.5l3.4 11.1L30.5 16l-11.1 3.4L16 30.5l-3.4-11.1L1.5 16l11.1-3.4zM16 13.6a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8z"/></svg>`,
    leaf: `<svg viewBox="0 0 24 24"><path d="M3 21C3 10 10 3 21 3c0 11-7 18-18 18z"/><path d="M3 21L14 10" fill="none" stroke="rgba(0,0,0,.35)" stroke-width="1.2"/></svg>`,
    swirl: `<svg viewBox="0 0 64 64"><path d="M32 33a2 2 0 1 1 2 2 5 5 0 0 1-5-5 8 8 0 0 1 8-8 11 11 0 0 1 11 11 14 14 0 0 1-14 14 17 17 0 0 1-17-17 20 20 0 0 1 20-20 23 23 0 0 1 23 23" fill="none" stroke-width="4.5" stroke-linecap="round"/></svg>`,
    smoke: `<svg viewBox="0 0 120 80"><g><circle cx="38" cy="46" r="20"/><circle cx="60" cy="34" r="25"/><circle cx="84" cy="46" r="20"/><circle cx="50" cy="56" r="17"/><circle cx="72" cy="57" r="17"/><circle cx="22" cy="54" r="11"/><circle cx="99" cy="55" r="11"/></g></svg>`,
    plate: `<svg viewBox="0 0 64 30"><defs><linearGradient id="nfx-metal" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e9eef5"/><stop offset=".5" stop-color="#aeb8c6"/><stop offset="1" stop-color="#7d8898"/></linearGradient></defs><rect x="1" y="1" width="62" height="28" rx="5" fill="url(#nfx-metal)" stroke="#5b6574" stroke-width="1.2"/><circle cx="6" cy="6" r="1.6" fill="#5b6574"/><circle cx="58" cy="6" r="1.6" fill="#5b6574"/><circle cx="6" cy="24" r="1.6" fill="#5b6574"/><circle cx="58" cy="24" r="1.6" fill="#5b6574"/><path d="M32 15.6a1 1 0 1 1 1 1 2.6 2.6 0 0 1-2.6-2.6 4.2 4.2 0 0 1 4.2-4.2 5.8 5.8 0 0 1 5.8 5.8 7.4 7.4 0 0 1-7.4 7.4 9 9 0 0 1-9-9" fill="none" stroke="#3f4855" stroke-width="2" stroke-linecap="round"/></svg>`,
    ramen: `<svg viewBox="0 0 120 90"><g class="steam" fill="none" stroke="rgba(255,255,255,.55)" stroke-width="3" stroke-linecap="round"><path d="M42 30c-6-7 6-11 0-19"/><path d="M60 28c-6-7 6-11 0-19"/><path d="M78 30c-6-7 6-11 0-19"/></g><path d="M14 44h92a46 34 0 0 1-92 0z" fill="#d8402f"/><path d="M14 44h92a46 34 0 0 1-92 0z" fill="none" stroke="#8f2219" stroke-width="2"/><path d="M26 58h68" stroke="#f4d03f" stroke-width="3" stroke-dasharray="7 5"/><ellipse cx="60" cy="44" rx="46" ry="7" fill="#f3c66a"/><path d="M24 44c6-4 10 4 16 0s10 4 16 0 10 4 16 0 10 4 16 0 8 3 12 0" fill="none" stroke="#fff1c1" stroke-width="2.4"/><circle cx="80" cy="42" r="8" fill="#fff"/><path d="M80 42a1 1 0 1 1 1 1 2.4 2.4 0 0 1-2.4-2.4 3.8 3.8 0 0 1 3.8-3.8 5.2 5.2 0 0 1 5.2 5.2" fill="none" stroke="#ff6fa3" stroke-width="1.8" stroke-linecap="round" transform="translate(-2,-1) scale(.98)"/><path d="M38 40l-6-30M44 40l-2-30" stroke="#b07a3c" stroke-width="2.6" stroke-linecap="round"/></svg>`,
  };

  function node(html, cls) {
    const d = document.createElement("div");
    d.className = cls;
    d.innerHTML = html;          // static, trusted artwork only (never user/agent text)
    return d;
  }
  function text(tag, cls, t) { const n = document.createElement(tag); n.className = cls; n.textContent = t; return n; }

  // ── ambient layer (persistent, never re-rendered) ──────────────
  function mount(panel) {
    if (on) return;
    on = true;
    ambient = document.createElement("div");
    ambient.className = "nfx-ambient";
    ambient.setAttribute("aria-hidden", "true");
    ambient.append(node(ART.swirl, "nfx-watermark"));
    if (!reduce()) {
      for (let i = 0; i < 9; i++) {
        const l = node(ART.leaf, "nfx-leaf");
        l.style.left = `${(i * 37 + 7) % 100}%`;
        l.style.animationDuration = `${11 + (i * 7) % 9}s, ${3 + (i % 3)}s`;
        l.style.animationDelay = `${-(i * 2.3)}s, ${-(i * 0.7)}s`;
        l.style.setProperty("--s", String(0.55 + ((i * 13) % 7) / 14));
        l.style.setProperty("--hue", String([0, 18, -12, 30, 8][i % 5]));
        ambient.append(l);
      }
    }
    layer = document.createElement("div");
    layer.className = "nfx-layer";
    layer.setAttribute("aria-hidden", "true");
    panel.prepend(ambient);
    panel.append(layer);
  }
  async function loadImages(load) {
    const found = {};
    await Promise.all(SLOTS.map(async (slot) => {
      try { const url = await load(slot); if (typeof url === "string" && url.startsWith("data:image/")) found[slot] = url; } catch {}
    }));
    images = found;
    mascot();
  }

  // A character that hangs out in the corner while Naruto mode is on.
  function mascot() {
    ambient?.querySelector(".nfx-mascot")?.remove();
    if (!ambient || !images.mascot) return;
    const m = document.createElement("div");
    m.className = "nfx-mascot";
    const img = document.createElement("img");
    img.src = images.mascot;
    img.alt = "";
    m.append(img);
    ambient.append(m);
  }

  // A character slides in from the side with a caption, then leaves.
  // One at a time; skipped when there's no image for the slot.
  function cameo(slot, caption) {
    if (!on || !layer || reduce() || !images[slot] || Date.now() < cameoUntil) return false;
    cameoUntil = Date.now() + 3200;
    const c = document.createElement("div");
    c.className = `nfx-cameo slot-${slot}`;
    const img = document.createElement("img");
    img.src = images[slot];
    img.alt = "";
    c.append(img);
    if (caption) c.append(text("div", "nfx-cameo-cap", caption));
    layer.append(c);
    setTimeout(() => c.remove(), 3100);
    return true;
  }

  function unmount() {
    on = false;
    images = {};
    ambient?.remove(); layer?.remove();
    ambient = layer = null;
  }

  // ── one-shot moments ───────────────────────────────────────────
  function anchor(key) {
    const panel = document.getElementById("panel");
    const t = key && document.querySelector(`[data-key="${CSS.escape(key)}"]`);
    const card = t?.closest(".card");
    const p = panel.getBoundingClientRect();
    if (!card) return { x: p.width / 2, y: Math.min(p.height / 2, 160), w: p.width - 24, h: 60 };
    const r = card.getBoundingClientRect();
    return { x: r.left - p.left + r.width / 2, y: r.top - p.top + r.height / 2, w: r.width, h: r.height };
  }
  function place(el, a, ms) {
    if (!on || !layer || reduce()) return;
    el.style.left = `${a.x}px`;
    el.style.top = `${a.y}px`;
    layer.append(el);
    setTimeout(() => el.remove(), ms);
  }

  // Clone appears: smoke puff + "Shadow Clone Jutsu!"
  function spawn(key, label) {
    const a = anchor(key);
    const fx = document.createElement("div");
    fx.className = "nfx-spawn";
    fx.append(node(ART.smoke, "nfx-smoke"), text("div", "nfx-callout", label));
    place(fx, a, 1600);
  }

  // Clone finished: big puff, "POOF!", leaves scatter
  function dispel(key, label) {
    const a = anchor(key);
    const fx = document.createElement("div");
    fx.className = "nfx-dispel";
    fx.append(node(ART.smoke, "nfx-smoke"), node(ART.smoke, "nfx-smoke two"), text("div", "nfx-pop", "POOF!"));
    if (label) fx.append(text("div", "nfx-sub", label));
    for (let i = 0; i < 6; i++) {
      const l = node(ART.leaf, "nfx-burst-leaf");
      l.style.setProperty("--a", `${i * 60 + 15}deg`);
      fx.append(l);
    }
    place(fx, a, 1900);
  }

  // Needs you: a scroll unrolls across the top with the message
  function orders(line) {
    const fx = document.createElement("div");
    fx.className = "nfx-scroll";
    fx.append(text("span", "kanji", "火影様!"), text("span", "msg", line));
    if (!on || !layer || reduce()) return;
    layer.append(fx);
    setTimeout(() => fx.remove(), 3600);
  }

  // Stop: white flash + 解 stamp
  function kai(key) {
    const a = anchor(key);
    const fx = document.createElement("div");
    fx.className = "nfx-kai";
    fx.append(text("div", "seal", "解"), text("div", "nfx-sub", "KAI!"));
    place(fx, a, 1300);
    const flash = document.createElement("div");
    flash.className = "nfx-flash";
    place(flash, { x: 0, y: 0 }, 500);
  }

  // Genjutsu: red ripple rings over the card
  function genjutsu(key) {
    const a = anchor(key);
    const fx = document.createElement("div");
    fx.className = "nfx-genjutsu";
    for (let i = 0; i < 3; i++) fx.append(text("i", "", ""));
    place(fx, a, 2200);
  }

  // Mission complete: stamp slams onto the card, leaves burst
  function complete(key, label) {
    const a = anchor(key);
    const fx = document.createElement("div");
    fx.className = "nfx-stamp";
    fx.append(text("div", "big", "任務完了"), text("div", "small", label || "MISSION COMPLETE"));
    place(fx, a, 2600);
  }

  // Theme switched on: big swirl spin + banner
  function hello(line) {
    const p = document.getElementById("panel").getBoundingClientRect();
    const fx = document.createElement("div");
    fx.className = "nfx-hello";
    fx.append(node(ART.swirl, "nfx-hello-swirl"), text("div", "nfx-callout", line));
    place(fx, { x: p.width / 2, y: Math.min(110, p.height / 2) }, 2000);
  }

  // Idle: the village is at peace (ramen, steam)
  function ramen(line) {
    const box = document.createElement("div");
    box.className = "nfx-ramen";
    if (images.idle) {
      const img = document.createElement("img");
      img.src = images.idle; img.alt = ""; img.className = "bowl photo";
      box.append(img);
    } else {
      box.append(node(ART.ramen, "bowl"));
    }
    box.append(text("div", "line", line));
    return box;
  }

  function plate() { return node(ART.plate, "nfx-plate"); }
  function shuriken(cls = "nfx-shuriken") { return node(ART.shuriken, cls); }

  return { mount, unmount, loadImages, cameo, spawn, dispel, orders, kai, genjutsu, complete, hello, ramen, plate, shuriken, get on() { return on; } };
})();
