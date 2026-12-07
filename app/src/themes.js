// Themes: every user-facing word, a few icons, and which events play sounds.
// "default" keeps AgentWatch's normal wording. "naruto" is a fan theme: text and original
// icons only; sound files are yours to add locally (see README > Naruto mode).
// A local ~/.claude/agentwatch/themes/<id>/theme.json can override any string here.

const THEMES = {
  default: {
    id: "default",
    chip: { wait: "needs you", bad: "stuck?", run: "running", idle: "all idle", off: "daemon offline" },
    verb: { wait: "Needs you", stop: "Stopping", stopText: "at its next tool call…", error: "Error", think: "Thinking", approve: "approve " },
    tag: { waiting: "needs you", stopping: "stopping", error: "error", idle: "idle", bg: "bg" },
    health: {},
    ctx: "ctx",
    gauge: { five_hour: "5 hr", seven_day: "Week", resets: "resets" },
    stop: { confirm: "Stop?", undo: "Undo", label: "Stop" },
    finished: "✓ {n} finished subagent{s}",
    live: "live subagents",
    spend: "spend",
    spendBy: "spend by agent",
    cost: "open sessions",
    empty: "No Claude Code sessions",
    notify: { wait: "{who} needs you", bad: "{who}: {label}", dispel: "", complete: "" },
    sounds: false,
    ranks: null,
    icons: {},
    fx: null,
  },

  naruto: {
    id: "naruto",
    chip: { wait: "orders", bad: "genjutsu", run: "on duty", idle: "village at peace", off: "daemon offline" },
    verb: { wait: "Awaiting orders", stop: "Kai!", stopText: "releasing at the next jutsu…", error: "Mission failed", think: "Molding chakra", approve: "approve " },
    tag: { waiting: "orders?", stopping: "kai!", error: "failed", idle: "resting", bg: "scout" },
    // daemon health labels -> shinobi wording
    health: { "stuck?": "genjutsu?", quiet: "meditating", slow: "long mission", "looping?": "tsukuyomi?", failing: "taking damage" },
    ctx: "chakra",
    gauge: { five_hour: "Chakra", seven_day: "Reserve", resets: "restores in" },
    stop: { confirm: "Kai?", undo: "Undo", label: "Kai (release)" },
    finished: "💨 {n} clone{s} dispelled",
    live: "shadow clones out",
    spend: "ryō spent",
    spendBy: "ryō spent by clone",
    cost: "ryō spent",
    empty: "No ninja on duty. The village is at peace.",
    notify: {
      wait: "{who}: awaiting orders, Hokage!",
      bad: "{who} is caught in a genjutsu ({label})",
      dispel: "{who} dispelled: knowledge returned",
      complete: "{who}: mission complete",
    },
    sounds: true,          // events: spawn, wait, stuck, dispel, complete, stop, hello
    // Big moments (Naruto mode animations). Short phrases only.
    fx: {
      spawn: "影分身の術! Shadow Clone Jutsu!",
      wait: "We need you, Hokage!",
      bubble: "We need you, Hokage! 🙏",
      complete: "Believe it! Mission complete",
      hello: "Naruto mode, dattebayo!",
      ramen: "The village is at peace. Ramen break 🍜",
      cloneTag: "影分身",
      // Captions for character cameos (images you add to themes/naruto/images/).
      cameo: {
        hello: "Dattebayo!",
        spawn: "Kage Bunshin no Jutsu!",
        wait: "Hokage-sama, your orders?",
        stuck: "You're trapped in my genjutsu.",
        dispel: "Clone released.",
        complete: "Mission complete!",
        stop: "Kai!",
      },
    },
    // Mission rank by session cost (USD): first threshold it meets.
    ranks: [[20, "S"], [5, "A"], [2, "B"], [0.5, "C"], [0, "D"]],
    // Original line icons (16×16 viewBox, stroked).
    icons: {
      think: "M8 8.2a.9.9 0 1 1 .9.9 2 2 0 0 1-2-2A3 3 0 0 1 9.9 4a4 4 0 0 1 4 4 5 5 0 0 1-5 5 6 6 0 0 1-6-6",
      wait: "M4 2.5h8a1.5 1.5 0 0 1 0 3H4zM4 2.5a1.5 1.5 0 0 0 0 3M5.5 5.5v8h7.5M8 8.5h3M8 11h3",
      run: "M8 1.5l1.7 5.6L8 8.6 6.3 7.1zM8 8.6v3M8 11.6a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 1 0 0-3.2",
      agent: "M5 6.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM11 6.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM2 13.5a3 3 0 0 1 6 0M8 13.5a3 3 0 0 1 6 0",
    },
  },
};

const THEME_ORDER = ["default", "naruto"];

function fmt(s, vars) {
  return String(s || "").replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ""));
}

// Deep-merge plain objects (user overrides onto a built-in theme). Arrays and strings replace.
function mergeTheme(base, over) {
  if (!over || typeof over !== "object" || Array.isArray(over)) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (k === "id") continue;
    out[k] = v && typeof v === "object" && !Array.isArray(v) && typeof base[k] === "object" && !Array.isArray(base[k])
      ? mergeTheme(base[k] || {}, v)
      : v;
  }
  return out;
}

function missionRank(theme, cost) {
  if (!theme.ranks || cost == null) return null;
  for (const [min, r] of theme.ranks) if (cost >= min) return r;
  return null;
}
