// Customizable keyboard shortcut definitions, normalization, and lookup.

export const DEFAULT_HOTKEYS = {
  zenMode: "alt+z",
  toggleSide: "alt+w",
  toggleBottom: "alt+b",
  toggleDrawings: "alt+d",
  lockWorkspace: "alt+k",
  tfPrev: "[",
  tfNext: "]",
  invertScale: "alt+i",
  logScale: "alt+l",
  goToDate: "alt+g",
  replayStepBack: "shift+arrowleft",
  replayStepFwd: "shift+arrowright",
  replayToggle: "shift+space",
};

export const HOTKEY_META = [
  { id: "zenMode", label: "Zen / Focus Mode", group: "Workspace" },
  { id: "toggleSide", label: "Toggle right sidebar", group: "Workspace" },
  { id: "toggleBottom", label: "Toggle bottom panel", group: "Workspace" },
  { id: "toggleDrawings", label: "Hide / show drawings only", group: "Workspace" },
  { id: "lockWorkspace", label: "Lock / unlock workspace", group: "Workspace" },
  { id: "tfPrev", label: "Previous timeframe", group: "Chart" },
  { id: "tfNext", label: "Next timeframe", group: "Chart" },
  { id: "invertScale", label: "Invert price scale", group: "Chart" },
  { id: "logScale", label: "Toggle logarithmic scale", group: "Chart" },
  { id: "goToDate", label: "Go to date", group: "Chart" },
  { id: "replayStepBack", label: "Replay step back", group: "Replay" },
  { id: "replayStepFwd", label: "Replay step forward", group: "Replay" },
  { id: "replayToggle", label: "Replay play / pause", group: "Replay" },
];

const MOD_KEYS = new Set(["alt", "control", "shift", "meta"]);

export function normalizeCombo(str) {
  if (!str || typeof str !== "string") return "";
  const parts = str.toLowerCase().trim().split("+").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return "";
  const mods = new Set();
  let main = "";
  for (const p of parts) {
    if (p === "ctrl" || p === "control") mods.add("ctrl");
    else if (p === "alt" || p === "option") mods.add("alt");
    else if (p === "shift") mods.add("shift");
    else if (p === "meta" || p === "cmd" || p === "command") mods.add("meta");
    else main = p === " " ? "space" : p;
  }
  if (!main) return "";
  return [
    mods.has("ctrl") ? "ctrl" : "",
    mods.has("alt") ? "alt" : "",
    mods.has("shift") ? "shift" : "",
    mods.has("meta") ? "meta" : "",
    main,
  ].filter(Boolean).join("+");
}

export function eventToCombo(e) {
  if (!e || typeof e.key !== "string") return "";
  let key = e.key.toLowerCase();
  if (MOD_KEYS.has(key)) return "";
  if (key === " ") key = "space";
  const parts = [];
  if (e.ctrlKey) parts.push("ctrl");
  if (e.altKey) parts.push("alt");
  if (e.shiftKey && !["[", "]"].includes(key)) parts.push("shift");
  if (e.metaKey) parts.push("meta");
  parts.push(key);
  return parts.join("+");
}

export function resolveHotkeys(overrides = {}) {
  const out = { ...DEFAULT_HOTKEYS };
  if (overrides && typeof overrides === "object") {
    for (const key of Object.keys(DEFAULT_HOTKEYS)) {
      if (typeof overrides[key] === "string") {
        const norm = normalizeCombo(overrides[key]);
        if (norm) out[key] = norm;
      }
    }
  }
  return out;
}

export function matchHotkey(e, overrides = {}) {
  const combo = eventToCombo(e);
  if (!combo) return null;
  const map = resolveHotkeys(overrides);
  for (const [action, bound] of Object.entries(map)) {
    if (bound === combo) return action;
  }
  return null;
}

export function displayCombo(combo) {
  if (!combo) return "Unbound";
  return combo.split("+").map((p) => {
    if (p === "ctrl") return "Ctrl";
    if (p === "alt") return "Alt";
    if (p === "shift") return "Shift";
    if (p === "meta") return "Cmd";
    if (p === "space") return "Space";
    if (p === "arrowleft") return "←";
    if (p === "arrowright") return "→";
    if (p === "arrowup") return "↑";
    if (p === "arrowdown") return "↓";
    return p.length === 1 ? p.toUpperCase() : p;
  }).join("+");
}
