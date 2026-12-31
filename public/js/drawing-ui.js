import { api, esc } from "./api.js";
import {
  TOOLS, TOOL_BY_ID, FIB_LEVELS, FIB_EXT_LEVELS, FIB_TOOL_IDS,
  FIB_COLOR_PRESETS, fibLevelColor, defaultToolColor, parseFibLevels, toolHelp,
} from "./drawing-tools.js";
import { enforceLockedRr } from "../lib/position-math.js";

const svg = (body) => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const shortcutTitle = (t) => t.shortcut ? ` (${t.shortcut})` : "";
const button = (t) => `<button type="button" data-tool="${t.id}" aria-label="${t.label}" aria-pressed="false" title="${t.label}${shortcutTitle(t)}">${svg(t.icon)}</button>`;

const CATEGORIES = [
  { id: "lines", label: "Lines & Channels", defaultTool: "trend", groups: ["Lines", "Channels", "Pitchforks"] },
  { id: "fib", label: "Fib & Gann", defaultTool: "fib", groups: ["Fibonacci", "Gann"] },
  { id: "elliott", label: "Elliott Wave", defaultTool: "elliott-impulse", groups: ["Elliott Wave"], extraClass: "elliott-picker-trigger" },
  { id: "positions", label: "Positions, Volume & Measure", defaultTool: "long", groups: ["Forecasting", "Volume", "Measurement"] },
  { id: "shapes", label: "Shapes, Arrows & Brushes", defaultTool: "rect", groups: ["Shapes", "Arrows", "Brushes"] },
  { id: "notes", label: "Text & Annotations", defaultTool: "text", groups: ["Annotations", "Content"] },
];

function categoryForTool(toolId) {
  const grp = TOOL_BY_ID[toolId]?.group;
  if (!grp) return null;
  return CATEGORIES.find((c) => c.groups.includes(grp)) || null;
}

export function buildDrawingTools(app, root) {
  const actions = [
    ["magnet", "Magnet mode (Off / Weak / Strong)", "M6 4v7a6 6 0 0 0 12 0V4M6 8h3M15 8h3"],
    ["favbar", "Floating / dockable favorites bar", "M12 3l2.6 5.3 5.9.8-4.3 4.1 1 5.8L12 16.2 6.8 19l1-5.8-4.3-4.1 5.9-.8z"],
    ["hide-drawings", "Hide drawings only (keep orders & alerts, Alt+D)", "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM4 4l16 16"],
    ["objects", "Object Tree", "M6 4h14M6 12h14M6 20h14M3 4h.01M3 12h.01M3 20h.01"],
    ["edit", "Edit selected drawing", "M5 17l11-11 3 3L8 20H5zM14 8l3 3"],
    ["alert", "Alert when price crosses the selected line", "M6 16v-5a6 6 0 1 1 12 0v5l2 2H4zM10 20h4"],
    ["delete", "Delete selected drawing (Delete)", "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"],
    ["clear", "Remove unlocked drawings on this symbol", "M5 5l14 14M19 5L5 19"],
  ];
  const catButtons = CATEGORIES.map((c) => {
    const curId = (app.settings.lastToolByCat?.[c.id] && TOOL_BY_ID[app.settings.lastToolByCat[c.id]])
      ? app.settings.lastToolByCat[c.id]
      : c.defaultTool;
    const t = TOOL_BY_ID[curId] || TOOL_BY_ID[c.defaultTool];
    return `<div class="draw-cat" data-cat-wrap="${c.id}">
      <button type="button" class="cat-main ${c.extraClass || ""}" data-cat-tool="${c.id}" aria-label="${c.label}" title="${t.label} — click for tool, › for ${c.label}">${svg(t.icon)}</button>
      <button type="button" class="cat-arrow" data-cat-open="${c.id}" aria-label="Open ${c.label} menu" aria-controls="drawing-picker" aria-expanded="false" title="${c.label} tools">›</button>
    </div>`;
  }).join("");

  root.innerHTML = `<div class="drawbar-scroll">` +
    button(TOOL_BY_ID.cursor) +
    `<button type="button" class="drawing-picker-trigger" aria-label="All drawing tools (75)" aria-controls="drawing-picker" aria-expanded="false" title="Search all 75 drawing tools">${svg('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/>')}</button>
    <hr>` +
    catButtons +
    `<hr>` +
    actions.map(([id, label, icon]) => `<button type="button" data-act="${id}" aria-label="${label}" title="${label}">${svg(`<path d="${icon}"/>`)}</button>`).join("") +
    `</div>` +
    `<div id="drawing-picker" class="drawing-picker" aria-label="Drawing tools" hidden>
      <div class="drawing-picker-head"><strong id="drawing-picker-title">Drawing tools</strong><div style="display:flex;gap:4px;align-items:center"><button type="button" class="btn small" id="drawing-show-all" hidden>All 75</button><button type="button" data-close-picker aria-label="Close drawing tools">×</button></div></div>
      <input type="search" id="drawing-search" aria-label="Find a drawing tool" placeholder="Find a tool…">
      <div id="drawing-results" class="drawing-results"></div>
      <div id="drawing-tool-help" class="drawing-tool-help" role="status"></div>
    </div>`;
  const picker = root.querySelector("#drawing-picker");
  const pickerTitle = root.querySelector("#drawing-picker-title");
  const showAllBtn = root.querySelector("#drawing-show-all");
  const trigger = root.querySelector(".drawing-picker-trigger");
  const search = root.querySelector("#drawing-search");
  const results = root.querySelector("#drawing-results");
  const help = root.querySelector("#drawing-tool-help");
  const favBar = document.querySelector("#favBar");
  const defaults = ["trend", "hline", "fib", "long", "short", "rect", "text"];
  const favorites = () => (app.settings.drawingFavorites || defaults).filter((id) => TOOL_BY_ID[id]?.group);
  let openedBy = null;
  let activeGroups = null;

  function renderFavBar() {
    if (!favBar) return;
    const cfg = app.settings.favBar || { open: false, dock: "left", collapsed: false };
    favBar.hidden = !cfg.open;
    favBar.dataset.dock = cfg.dock || "left";
    favBar.classList.toggle("collapsed", Boolean(cfg.collapsed));
    if (!cfg.open) return;
    const items = favorites().slice(0, 10);
    favBar.innerHTML = `<button type="button" class="fav-handle" data-fav-collapse title="${cfg.collapsed ? "Expand favorites bar" : "Collapse to pill"}">
        ${svg('<path d="M12 3l2.4 4.8 5.3.8-3.8 3.7.9 5.3L12 15l-4.8 2.6.9-5.3-3.8-3.7 5.3-.8z"/>')}
      </button>
      <div class="fav-tools">${items.map((id) => button(TOOL_BY_ID[id])).join("")}</div>
      <button type="button" class="fav-dock" data-fav-dock title="Switch dock: Vertical Left / Horizontal Bottom">
        ${svg(cfg.dock === "bottom" ? '<rect x="3" y="4" width="6" height="16" rx="1"/><path d="M13 6h8M13 12h8M13 18h8"/>' : '<rect x="4" y="15" width="16" height="5" rx="1"/><path d="M6 5v6M12 5v6M18 5v6"/>')}
      </button>`;
    for (const b of favBar.querySelectorAll("[data-tool]")) {
      b.classList.toggle("active", b.dataset.tool === app.tool);
      b.setAttribute("aria-pressed", String(b.dataset.tool === app.tool));
    }
  }
  if (favBar) {
    favBar.onclick = (e) => {
      const toolBtn = e.target.closest("[data-tool]");
      if (toolBtn) {
        app.setTool(app.tool === toolBtn.dataset.tool ? "cursor" : toolBtn.dataset.tool);
        return;
      }
      if (e.target.closest("[data-fav-collapse]")) {
        app.settings.favBar = { open: true, dock: "left", collapsed: false, ...(app.settings.favBar || {}) };
        app.settings.favBar.collapsed = !app.settings.favBar.collapsed;
        renderFavBar();
        app.persist();
        return;
      }
      if (e.target.closest("[data-fav-dock]")) {
        app.settings.favBar = { open: true, dock: "left", collapsed: false, ...(app.settings.favBar || {}) };
        app.settings.favBar.dock = app.settings.favBar.dock === "bottom" ? "left" : "bottom";
        app.settings.favBar.collapsed = false;
        renderFavBar();
        app.persist();
      }
    };
  }

  function sync() {
    const activeCat = categoryForTool(app.tool);
    if (activeCat && TOOL_BY_ID[app.tool]) {
      app.settings.lastToolByCat ||= {};
      app.settings.lastToolByCat[activeCat.id] = app.tool;
    }
    for (const b of root.querySelectorAll("[data-tool]")) {
      b.classList.toggle("active", b.dataset.tool === app.tool);
      b.setAttribute("aria-pressed", String(b.dataset.tool === app.tool));
    }
    for (const c of CATEGORIES) {
      const main = root.querySelector(`[data-cat-tool="${c.id}"]`);
      if (!main) continue;
      const curId = app.settings.lastToolByCat?.[c.id] || c.defaultTool;
      const t = TOOL_BY_ID[curId] || TOOL_BY_ID[c.defaultTool];
      const isActive = activeCat?.id === c.id;
      main.classList.toggle("active", isActive);
      main.setAttribute("aria-pressed", String(isActive));
      main.title = `${t.label}${shortcutTitle(t)} — ${c.label}`;
      main.innerHTML = svg(t.icon);
    }
    if (favBar) {
      for (const b of favBar.querySelectorAll("[data-tool]")) {
        b.classList.toggle("active", b.dataset.tool === app.tool);
        b.setAttribute("aria-pressed", String(b.dataset.tool === app.tool));
      }
    }
    trigger.classList.toggle("active", !!TOOL_BY_ID[app.tool]?.group && !picker.hidden && !activeGroups);
    const objects = root.querySelector('[data-act="objects"]');
    const treeIsOpen = app.objectTree?.element.hidden === false;
    objects.classList.toggle("active", treeIsOpen);
    objects.setAttribute("aria-expanded", String(treeIsOpen));
    objects.setAttribute("aria-controls", "objectTree");
    const hideBtn = root.querySelector('[data-act="hide-drawings"]');
    if (hideBtn) {
      const hidden = Boolean(app.settings.hideDrawings);
      hideBtn.classList.toggle("active", hidden);
      hideBtn.setAttribute("aria-pressed", String(hidden));
      const label = hidden ? "Drawings hidden (orders & alerts visible) — click to show (Alt+D)" : "Hide drawings only (keep orders & alerts, Alt+D)";
      hideBtn.title = label;
      hideBtn.setAttribute("aria-label", label);
    }
    const favBtn = root.querySelector('[data-act="favbar"]');
    if (favBtn) {
      const open = Boolean(app.settings.favBar?.open);
      favBtn.classList.toggle("active", open);
      favBtn.setAttribute("aria-pressed", String(open));
    }
    const magnetBtn = root.querySelector('[data-act="magnet"]');
    if (magnetBtn) {
      const mode = app.settings.magnet || "off";
      magnetBtn.classList.toggle("active", mode !== "off");
      magnetBtn.setAttribute("aria-pressed", String(mode !== "off"));
      magnetBtn.dataset.magnet = mode;
      const label = mode === "strong" ? "Magnet: Strong (always OHLC)" : mode === "weak" ? "Magnet: Weak (near OHLC)" : "Magnet: Off";
      magnetBtn.title = label;
      magnetBtn.setAttribute("aria-label", label);
    }
    help.textContent = TOOL_BY_ID[app.tool]?.group ? toolHelp(TOOL_BY_ID[app.tool]) : "Choose a tool to start drawing.";
  }

  function renderQuick() {
    renderFavBar();
  }

  function renderList() {
    const q = search.value.trim().toLowerCase();
    const selected = new Set(favorites());
    const groups = new Map();
    for (const t of TOOLS) {
      if (!t.group) continue;
      if (activeGroups && !q && !activeGroups.includes(t.group)) continue;
      if (q && ![t.label, t.group, t.shortcut].some((s) => s?.toLowerCase().includes(q))) continue;
      if (!groups.has(t.group)) groups.set(t.group, []);
      groups.get(t.group).push(t);
    }
    results.innerHTML = [...groups].map(([group, tools]) => `<section class="drawing-group" aria-label="${group}">
      <h3>${group}</h3>
      ${tools.map((t) => `<div class="drawing-row"><button type="button" data-tool="${t.id}" aria-pressed="false" title="${toolHelp(t)}">
        ${svg(t.icon)}<span>${t.label}</span>${t.shortcut ? `<kbd>${t.shortcut}</kbd>` : ""}</button>
        <button type="button" data-fav="${t.id}" aria-label="Favorite ${t.label}" aria-pressed="${selected.has(t.id)}" title="Pin to floating favorites bar">${selected.has(t.id) ? "★" : "☆"}</button></div>`).join("")}
    </section>`).join("") || '<p class="drawing-empty">No matching tools.</p>';
    sync();
  }

  function close() {
    if (picker.hidden) return false;
    picker.hidden = true;
    openedBy?.setAttribute("aria-expanded", "false");
    if (picker.contains(document.activeElement)) openedBy?.focus({ preventScroll: true });
    openedBy = null;
    activeGroups = null;
    return true;
  }

  function open(buttonEl, query = "", { title = "All drawing tools (75)", groups = null } = {}) {
    const same = openedBy === buttonEl;
    close();
    if (same) return;
    openedBy = buttonEl;
    activeGroups = groups;
    if (pickerTitle) pickerTitle.textContent = title;
    if (showAllBtn) showAllBtn.hidden = !groups;
    picker.hidden = false;
    buttonEl.setAttribute("aria-expanded", "true");
    search.value = query;
    renderList();
    results.scrollTop = 0;
    search.focus({ preventScroll: true });
  }

  trigger.onclick = () => open(trigger, "", { title: "All drawing tools (75)", groups: null });
  showAllBtn.onclick = () => {
    activeGroups = null;
    pickerTitle.textContent = "All drawing tools (75)";
    showAllBtn.hidden = true;
    renderList();
    search.focus({ preventScroll: true });
  };
  search.oninput = renderList;
  search.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      results.querySelector("[data-tool]")?.click();
    }
  };
  document.addEventListener("pointerdown", (e) => { if (!root.contains(e.target)) close(); });
  root.oncontextmenu = (e) => {
    const catBtn = e.target.closest("[data-cat-tool]");
    if (!catBtn) return;
    e.preventDefault();
    const cat = CATEGORIES.find((c) => c.id === catBtn.dataset.catTool);
    if (cat) open(catBtn, "", { title: cat.label, groups: cat.groups });
  };
  root.onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.hasAttribute("data-close-picker")) close();
    if (b.dataset.catOpen) {
      const cat = CATEGORIES.find((c) => c.id === b.dataset.catOpen);
      if (cat) open(b, "", { title: cat.label, groups: cat.groups });
      return;
    }
    if (b.dataset.catTool) {
      const cat = CATEGORIES.find((c) => c.id === b.dataset.catTool);
      if (!cat) return;
      const toolId = app.settings.lastToolByCat?.[cat.id] || cat.defaultTool;
      app.setTool(app.tool === toolId ? "cursor" : toolId);
      close();
      return;
    }
    if (b.dataset.tool) {
      app.setTool(app.tool === b.dataset.tool ? "cursor" : b.dataset.tool);
      close();
    }
    if (b.dataset.fav) {
      const id = b.dataset.fav, ids = favorites();
      app.settings.drawingFavorites = ids.includes(id) ? ids.filter((v) => v !== id) : [id, ...ids];
      renderQuick();
      b.setAttribute("aria-pressed", String(!ids.includes(id)));
      b.textContent = ids.includes(id) ? "☆" : "★";
      sync();
      app.persist();
    }
    if (b.dataset.act === "magnet") {
      const order = ["off", "weak", "strong"];
      const cur = app.settings.magnet || "off";
      const next = order[(order.indexOf(cur) + 1) % order.length];
      app.settings.magnet = next;
      sync();
      app.persist();
      app.toast(`Magnet: ${next === "strong" ? "Strong (OHLC)" : next === "weak" ? "Weak (18px)" : "Off"}`);
    }
    if (b.dataset.act === "favbar") {
      app.settings.favBar = { open: false, dock: "left", collapsed: false, ...(app.settings.favBar || {}) };
      app.settings.favBar.open = !app.settings.favBar.open;
      renderFavBar();
      sync();
      app.persist();
    }
    if (b.dataset.act === "hide-drawings") app.toggleHideDrawings();
    if (b.dataset.act === "alert") app.alertOnSelectedDrawing();
    if (b.dataset.act === "objects") app.objectTree.toggle();
    if (b.dataset.act === "edit") app.active?.editSelectedDrawing();
    if (b.dataset.act === "delete" && !app.active?.deleteSelectedDrawing()) app.toast("Click a drawing first to select it.");
    if (b.dataset.act === "clear" && app.active && confirm("Remove all unlocked drawings for this symbol?")) app.active.clearDrawings();
  };
  renderQuick();
  renderList();
  return { close, sync };
}

export const TRADER_SWATCHES = [
  "#2962ff", "#38bdf8", "#06b6d4", "#089981",
  "#22c55e", "#f5b301", "#f97316", "#f23645",
  "#ec4899", "#8b5cf6", "#6366f1", "#f8fafc",
  "#94a3b8", "#64748b", "#334155", "#0f172a",
];

const validHex = (c) => /^#[a-f0-9]{6}$/i.test(String(c || "").trim());
const safeHex = (c, fb = "#2962ff") => validHex(c) ? String(c).toLowerCase() : fb;

function renderColorControl({ name, label, value, fallback = "#2962ff", allowNone = false, isNone = false }) {
  const hex = safeHex(value, fallback);
  return `<div class="color-ctrl" data-color-ctrl="${esc(name)}">
    <div class="color-ctrl-head">
      <span>${esc(label)}</span>
      <div class="color-ctrl-inputs">
        ${allowNone ? `<label class="color-none-lbl"><input type="checkbox" name="${esc(name)}None" ${isNone ? "checked" : ""}> Auto</label>` : ""}
        <input type="color" name="${esc(name)}" value="${hex}" aria-label="${esc(label)} picker">
        <input type="text" class="hex-in" data-hex-for="${esc(name)}" value="${hex}" maxlength="7" spellcheck="false" aria-label="${esc(label)} hex">
      </div>
    </div>
    <div class="swatch-grid">
      ${TRADER_SWATCHES.map((sw) => `<button type="button" class="swatch-btn ${sw.toLowerCase() === hex && !isNone ? "active" : ""}" data-swatch-for="${esc(name)}" data-swatch-val="${sw}" style="background:${sw}" title="${sw}" aria-label="Color ${sw}"></button>`).join("")}
    </div>
  </div>`;
}

function wireColorControls(container, onAnyChange) {
  container.querySelectorAll("[data-color-ctrl]").forEach((box) => {
    const name = box.dataset.colorCtrl;
    const picker = box.querySelector(`input[type="color"][name="${name}"]`);
    const hexIn = box.querySelector(`[data-hex-for="${name}"]`);
    const noneBox = box.querySelector(`input[name="${name}None"]`);
    const swatches = [...box.querySelectorAll(`[data-swatch-for="${name}"]`)];
    const syncActive = (hex, off = false) => {
      swatches.forEach((b) => b.classList.toggle("active", !off && b.dataset.swatchVal.toLowerCase() === hex.toLowerCase()));
    };
    picker?.addEventListener("input", () => {
      if (noneBox) noneBox.checked = false;
      if (hexIn) hexIn.value = picker.value;
      syncActive(picker.value, false);
      onAnyChange?.();
    });
    hexIn?.addEventListener("input", () => {
      const v = hexIn.value.trim();
      const norm = v.startsWith("#") ? v : `#${v}`;
      if (validHex(norm)) {
        if (noneBox) noneBox.checked = false;
        if (picker) picker.value = norm.toLowerCase();
        syncActive(norm, false);
        onAnyChange?.();
      }
    });
    noneBox?.addEventListener("change", () => {
      syncActive(picker?.value || "", noneBox.checked);
      onAnyChange?.();
    });
    box.addEventListener("click", (e) => {
      const sw = e.target.closest("[data-swatch-val]");
      if (!sw) return;
      const val = sw.dataset.swatchVal;
      if (noneBox) noneBox.checked = false;
      if (picker) picker.value = val;
      if (hexIn) hexIn.value = val;
      syncActive(val, false);
      onAnyChange?.();
    });
  });
}

export function mountDrawingToolbar(paneEl, pane) {
  const bar = document.createElement("div");
  bar.className = "draw-float-bar";
  bar.hidden = true;
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Selected drawing quick styles");
  paneEl.appendChild(bar);

  const stop = (e) => e.stopPropagation();
  bar.addEventListener("pointerdown", stop);
  bar.addEventListener("mousedown", stop);

  let openMenu = null; // "stroke" | "fill" | null
  let current = null;

  const persistSelected = () => {
    pane.drawings.update();
    pane.app.saveDrawings(pane.drawingSymbol || pane.cfg.symbol, pane.drawings.items);
  };

  function closePopovers() {
    if (!openMenu) return;
    openMenu = null;
    render();
  }

  function render() {
    const d = current;
    if (!d || d.hidden || pane.app.settings?.hideDrawings) {
      bar.hidden = true;
      openMenu = null;
      return;
    }
    bar.hidden = false;
    const def = TOOL_BY_ID[d.type];
    const isMultiTool = FIB_TOOL_IDS.has(d.type) || d.type === "gann-fan";
    const isMultiActive = isMultiTool && d.fibColorMode !== "single";
    const strokeHex = safeHex(d.color, defaultToolColor(d.type));
    const strokePct = Math.round((Number.isFinite(Number(d.opacity)) ? Number(d.opacity) : 1) * 100);
    const fillHex = safeHex(d.fillColor || strokeHex, strokeHex);
    const fillPct = Number.isFinite(Number(d.fillOpacity)) ? Math.round(Number(d.fillOpacity) * 100) : null;
    const width = Number(d.width) || 1.5;
    const ls = d.lineStyle || "solid";
    const locked = Boolean(d.locked);

    bar.innerHTML = `
      <span class="df-title" title="${esc(def?.label || d.type)}">${esc(def?.label || d.type)}</span>
      <div class="df-sep"></div>
      ${isMultiTool ? `<button type="button" class="df-btn ${isMultiActive ? "active" : ""}" data-df="toggle-fib-mode" title="Toggle multi-color Fib levels vs single color">
        <span class="df-dot ${isMultiActive ? "df-rainbow" : ""}" ${isMultiActive ? "" : `style="background:${strokeHex}"`}></span>
        <span>${isMultiActive ? "Multi" : "Single"}</span>
      </button>` : ""}
      <div class="df-pop-wrap">
        <button type="button" class="df-btn ${openMenu === "stroke" ? "active" : ""}" data-df="toggle-stroke" title="Stroke color &amp; opacity">
          <span class="df-dot" style="background:${strokeHex};opacity:${strokePct / 100}"></span>
          <span>Stroke</span>
        </button>
        ${openMenu === "stroke" ? `<div class="draw-swatch-pop">
          ${renderColorControl({ name: "qStroke", label: "Stroke color", value: strokeHex, fallback: strokeHex })}
          <label class="range-row"><span>Opacity</span><input type="range" min="10" max="100" step="5" value="${strokePct}" data-df-stroke-op><b>${strokePct}%</b></label>
        </div>` : ""}
      </div>
      <div class="df-pop-wrap">
        <button type="button" class="df-btn ${openMenu === "fill" ? "active" : ""}" data-df="toggle-fill" title="Fill color &amp; opacity">
          <span class="df-dot ${fillPct === 0 ? "none" : ""}" style="background:${fillPct === 0 ? "transparent" : fillHex};opacity:${fillPct == null ? 0.35 : Math.max(0.2, fillPct / 100)}"></span>
          <span>Fill</span>
        </button>
        ${openMenu === "fill" ? `<div class="draw-swatch-pop">
          ${renderColorControl({ name: "qFill", label: "Fill color", value: fillHex, fallback: strokeHex, allowNone: true, isNone: !d.fillColor })}
          <label class="range-row"><span>Fill opacity</span><input type="range" min="0" max="85" step="5" value="${fillPct ?? 20}" data-df-fill-op><b>${fillPct == null ? "Auto" : `${fillPct}%`}</b></label>
          <div class="df-pop-actions">
            <button type="button" class="btn small" data-df="no-fill">No Fill</button>
            <button type="button" class="btn small" data-df="auto-fill">Auto Fill</button>
          </div>
        </div>` : ""}
      </div>
      <div class="df-seg" aria-label="Stroke width">
        ${[1, 2, 3, 4].map((w) => `<button type="button" class="${Math.round(width) === w ? "active" : ""}" data-df-width="${w}" title="${w}px stroke">${w}</button>`).join("")}
      </div>
      <div class="df-seg" aria-label="Line style">
        ${[["solid", "—"], ["dashed", "--"], ["dotted", "··"]].map(([v, txt]) => `<button type="button" class="${ls === v ? "active" : ""}" data-df-style="${v}" title="${v}">${txt}</button>`).join("")}
      </div>
      <div class="df-sep"></div>
      <button type="button" class="df-btn" data-df="clone" title="Duplicate drawing">Copy</button>
      <button type="button" class="df-btn ${locked ? "active" : ""}" data-df="lock" title="${locked ? "Unlock drawing" : "Lock drawing"}">${locked ? "Locked" : "Lock"}</button>
      <button type="button" class="df-btn" data-df="edit" title="All drawing settings, label &amp; presets">⚙</button>
      <button type="button" class="df-btn df-del" data-df="delete" title="Delete drawing">✕</button>
    `;

    wireColorControls(bar, () => {
      if (!current || current.locked) return;
      if (openMenu === "stroke") {
        const hex = bar.querySelector('input[name="qStroke"]')?.value;
        if (validHex(hex)) {
          current.color = hex;
          if (FIB_TOOL_IDS.has(current.type) || current.type === "gann-fan") {
            current.fibColorMode = "single";
            const modeBtn = bar.querySelector('[data-df="toggle-fib-mode"]');
            if (modeBtn) {
              modeBtn.classList.remove("active");
              const dot = modeBtn.querySelector(".df-dot");
              if (dot) { dot.classList.remove("df-rainbow"); dot.setAttribute("style", `background:${hex}`); }
              const lbl = modeBtn.querySelector("span:last-child");
              if (lbl) lbl.textContent = "Single";
            }
          }
        }
      } else if (openMenu === "fill") {
        const isAuto = bar.querySelector('input[name="qFillNone"]')?.checked;
        const hex = bar.querySelector('input[name="qFill"]')?.value;
        if (isAuto) delete current.fillColor;
        else if (validHex(hex)) current.fillColor = hex;
      }
      persistSelected();
      bar.querySelector('[data-df="toggle-stroke"] .df-dot')?.setAttribute("style", `background:${safeHex(current.color, strokeHex)};opacity:${Number(current.opacity ?? 1)}`);
      bar.querySelector('[data-df="toggle-fill"] .df-dot')?.setAttribute("style", `background:${safeHex(current.fillColor || current.color, fillHex)};opacity:${Number.isFinite(Number(current.fillOpacity)) ? Math.max(0.2, Number(current.fillOpacity)) : 0.35}`);
    });

    const strokeOp = bar.querySelector("[data-df-stroke-op]");
    if (strokeOp) {
      strokeOp.oninput = () => {
        if (!current || current.locked) return;
        const pct = Math.max(10, Math.min(100, Number(strokeOp.value) || 100));
        current.opacity = pct / 100;
        strokeOp.nextElementSibling.textContent = `${pct}%`;
        persistSelected();
      };
    }
    const fillOp = bar.querySelector("[data-df-fill-op]");
    if (fillOp) {
      fillOp.oninput = () => {
        if (!current || current.locked) return;
        const pct = Math.max(0, Math.min(85, Number(fillOp.value) || 0));
        current.fillOpacity = pct / 100;
        fillOp.nextElementSibling.textContent = `${pct}%`;
        persistSelected();
      };
    }
  }

  bar.onclick = (e) => {
    e.stopPropagation();
    const d = current;
    if (!d) return;
    const act = e.target.closest("[data-df]")?.dataset.df;
    const widthBtn = e.target.closest("[data-df-width]");
    const styleBtn = e.target.closest("[data-df-style]");

    if (act === "toggle-stroke") { openMenu = openMenu === "stroke" ? null : "stroke"; render(); return; }
    if (act === "toggle-fill") { openMenu = openMenu === "fill" ? null : "fill"; render(); return; }
    if (act === "lock") {
      d.locked = !d.locked;
      pane.drawings.update();
      pane.app.objectTree?.render();
      pane.app.saveDrawings(pane.drawingSymbol || pane.cfg.symbol, pane.drawings.items);
      render();
      return;
    }
    if (act === "clone") { pane.duplicateSelectedDrawing?.(d); return; }
    if (act === "edit") { openMenu = null; pane.editSelectedDrawing(d); return; }
    if (act === "delete") { openMenu = null; pane.deleteSelectedDrawing(); return; }

    if (d.locked) {
      pane.app.toast("Unlock this drawing before changing its style.");
      return;
    }
    if (act === "toggle-fib-mode") {
      if (d.locked) { pane.app.toast("Unlock this drawing before changing its style."); return; }
      d.fibColorMode = d.fibColorMode === "single" ? "multi" : "single";
      persistSelected();
      render();
      return;
    }
    if (act === "no-fill") {
      d.fillOpacity = 0;
      if (FIB_TOOL_IDS.has(d.type) || d.type === "gann-fan") d.fibBackground = false;
      persistSelected();
      render();
      return;
    }
    if (act === "auto-fill") {
      delete d.fillColor;
      delete d.fillOpacity;
      if (FIB_TOOL_IDS.has(d.type) || d.type === "gann-fan") delete d.fibBackground;
      persistSelected();
      render();
      return;
    }
    if (widthBtn) { d.width = Number(widthBtn.dataset.dfWidth); persistSelected(); render(); return; }
    if (styleBtn) { d.lineStyle = styleBtn.dataset.dfStyle; persistSelected(); render(); return; }
  };

  const onDocDown = (e) => {
    if (openMenu && !bar.contains(e.target)) closePopovers();
  };
  document.addEventListener("pointerdown", onDocDown);

  return {
    sync(selected) {
      current = selected || null;
      if (!current) openMenu = null;
      render();
    },
    closePopovers,
    destroy() {
      document.removeEventListener("pointerdown", onDocDown);
      bar.remove();
    },
  };
}

function linkUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch { return null; }
}

const STYLE_SNAPSHOT_KEYS = [
  "color", "opacity", "fillColor", "fillOpacity", "textColor",
  "fontSize", "bold", "label", "width", "lineStyle",
  "extendLeft", "extendRight", "levels", "reverse",
  "fibColorMode", "fibBackground", "levelColors",
];

export function editDrawing(app, drawing, { creating = false, save, cancel = () => {} }) {
  const def = TOOL_BY_ID[drawing.type];
  if (!def) return;
  const input = def.input;
  const hasText = ["text", "optional", "table", "link"].includes(input);
  const fields = hasText ? `<label class="field">${input === "table" ? "Rows (separate cells with commas)" : input === "link" ? "Title" : "Text"}
    <textarea name="drawingText" rows="${input === "table" ? 5 : 3}" maxlength="2000">${esc(drawing.text || "")}</textarea></label>` : "";
  const url = input === "link" ? `<label class="field">Link<input name="drawingUrl" type="url" required maxlength="2048" placeholder="https://" value="${esc(drawing.url || "")}"></label>` : "";
  const image = input === "image" ? '<label class="field">Image (PNG, JPEG or WebP, up to 5 MB)<input name="drawingImage" type="file" accept="image/png,image/jpeg,image/webp"></label>' : "";
  const fallbackStroke = defaultToolColor(drawing.type);
  const color = safeHex(drawing.color, fallbackStroke);
  const strokeOpacityPct = Math.round((Number.isFinite(Number(drawing.opacity)) ? Number(drawing.opacity) : 1) * 100);
  const fillHex = safeHex(drawing.fillColor || color, color);
  const fillOpacityPct = Number.isFinite(Number(drawing.fillOpacity)) ? Math.round(Number(drawing.fillOpacity) * 100) : "";
  const textColorHex = safeHex(drawing.textColor || (["text", "note", "callout", "price-label", "table", "link", "anchored-text"].includes(drawing.type) ? color : "#f8fafc"), "#f8fafc");
  const fontSize = Number(drawing.fontSize) || 12;
  const checked = drawing.reverse ? "checked" : "";
  const isFib = drawing.type === "fib" || drawing.type === "fib-extension";
  const isMultiColorTool = FIB_TOOL_IDS.has(drawing.type) || drawing.type === "gann-fan";
  const fibMode = drawing.fibColorMode === "single" ? "single" : "multi";
  const fibBgChecked = drawing.fibBackground !== false ? "checked" : "";
  const canExtend = drawing.type === "trend" || isFib;
  const defaultLevels = drawing.type === "fib" ? FIB_LEVELS : FIB_EXT_LEVELS;
  const activeLevels = Array.isArray(drawing.levels) && drawing.levels.length ? drawing.levels : defaultLevels;
  const fibLevelsStr = activeLevels.join(", ");
  const renderFibLevelColors = (levelsList, colorMap) => levelsList.map((ratio, idx) => {
    const lvHex = fibLevelColor(ratio, colorMap, idx);
    return `<label class="fib-lv-chip" title="Color for level ${esc(ratio)}">
      <input type="color" data-fib-lv="${esc(ratio)}" value="${lvHex}" aria-label="Level ${esc(ratio)} color">
      <span>${esc(ratio)}</span>
    </label>`;
  }).join("");
  const refTf = drawing.visibility?.tf || app.active?.cfg?.tf || "1D";
  const visMode = drawing.visibility?.mode || "all";
  const visOptions = [
    ["all", "All timeframes"],
    ["same", `Only on ${refTf}`],
    ["lte", `${refTf} and lower`],
    ["gte", `${refTf} and higher`],
  ];
  const isPos = input === "position";
  const posDef = app.settings.positionDefaults || {};
  const posRr = Number(drawing.rr) || Number(posDef.rr) || 2;
  const posBal = drawing.accountBalance ?? posDef.accountBalance ?? 10000;
  const posRisk = drawing.riskPct ?? posDef.riskPct ?? 1;
  const posSpread = drawing.spreadPips ?? posDef.spreadPips ?? 0;
  const posLock = Boolean(drawing.lockRr ?? posDef.lockRr);
  const posShowR = Boolean(drawing.showRMultiples ?? posDef.showRMultiples);
  const posFields = isPos ? `<div class="pos-settings-block">
      <div class="drawing-style-fields">
        <label class="field">Target R/R<input type="number" name="drawingReward" min="0.1" max="100" step="0.1" value="${posRr}"></label>
        <label class="field">Account ($)<input type="number" name="drawingBalance" min="0" step="100" value="${posBal}"></label>
        <label class="field">Risk (%)<input type="number" name="drawingRiskPct" min="0" max="100" step="0.1" value="${posRisk}"></label>
      </div>
      <div class="drawing-style-fields">
        <label class="field">Spread (pips)<input type="number" name="drawingSpread" min="0" max="500" step="0.1" value="${posSpread}"></label>
        <label class="field">Lock R/R ratio <input type="checkbox" name="drawingLockRr" ${posLock ? "checked" : ""}></label>
        <label class="field">Show R-multiples <input type="checkbox" name="drawingShowR" ${posShowR ? "checked" : ""}></label>
      </div>
      <div class="row-flex" style="margin-top:6px">
        <button type="button" class="btn small" data-snap-live>Snap Entry to Live Price</button>
        <button type="button" class="btn small" data-save-pos-default>Save as Default</button>
      </div>
    </div>` : "";

  const snapshot = {};
  if (!creating) {
    for (const k of STYLE_SNAPSHOT_KEYS) {
      if (k in drawing) {
        const v = drawing[k];
        snapshot[k] = Array.isArray(v) ? [...v] : (v && typeof v === "object" ? { ...v } : v);
      }
    }
  }

  const controls = creating ? "" : `<div data-drawing-presets style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:8px"></div>
    <div class="style-section">
      ${renderColorControl({ name: "drawingColor", label: "Stroke Color", value: color, fallback: fallbackStroke })}
      <div class="drawing-style-fields wide-3" style="margin-top:6px">
        <label class="field">Stroke Opacity (%)<input type="range" name="drawingOpacity" min="10" max="100" step="5" value="${strokeOpacityPct}"></label>
        <label class="field">Width<input type="number" name="drawingWidth" min="1" max="12" step="0.5" value="${drawing.width || 1.5}"></label>
        <label class="field">Line<select name="drawingStyle">${["solid", "dashed", "dotted"].map((v) => `<option value="${v}" ${drawing.lineStyle === v ? "selected" : ""}>${v}</option>`).join("")}</select></label>
      </div>
    </div>
    <div class="style-section">
      ${renderColorControl({ name: "drawingFillColor", label: "Fill / Badge Color", value: fillHex, fallback: color, allowNone: true, isNone: !drawing.fillColor })}
      <div class="drawing-style-fields wide-2" style="margin-top:6px">
        <label class="field">Fill Opacity (%)<input type="number" name="drawingFillOpacity" min="0" max="85" step="5" placeholder="Auto" value="${fillOpacityPct}"></label>
        <label class="field">Visibility<select name="drawingVisibility">${visOptions.map(([v, label]) => `<option value="${v}" ${visMode === v ? "selected" : ""}>${esc(label)}</option>`).join("")}</select></label>
      </div>
    </div>
    <div class="style-section">
      ${renderColorControl({ name: "drawingTextColor", label: "Text Color", value: textColorHex, fallback: "#f8fafc", allowNone: true, isNone: !drawing.textColor })}
      <div class="drawing-style-fields wide-3" style="margin-top:6px">
        ${!hasText ? `<label class="field">Label<input type="text" name="drawingLabel" maxlength="120" placeholder="Optional note" value="${esc(drawing.label || "")}"></label>` : "<span></span>"}
        <label class="field">Font px<input type="number" name="drawingFontSize" min="9" max="28" step="1" value="${fontSize}"></label>
        <label class="field">Bold <input type="checkbox" name="drawingBold" ${drawing.bold ? "checked" : ""}></label>
      </div>
    </div>
    ${canExtend ? `<div class="drawing-style-fields">
      <label class="field">Extend left <input type="checkbox" name="drawingExtendLeft" ${drawing.extendLeft ? "checked" : ""}></label>
      <label class="field">Extend right <input type="checkbox" name="drawingExtendRight" ${drawing.extendRight ? "checked" : ""}></label>
    </div>` : ""}
    ${isMultiColorTool ? `<div class="style-section fib-color-section">
      <div class="color-ctrl-head" style="margin-bottom:6px">
        <span>${isFib ? "Fibonacci Colors &amp; Levels" : "Multi-Color Levels"}</span>
        <div class="fib-mode-opts">
          <label class="color-none-lbl"><input type="checkbox" name="drawingFibMulti" ${fibMode === "multi" ? "checked" : ""}> Multi-color</label>
          <label class="color-none-lbl"><input type="checkbox" name="drawingFibBg" ${fibBgChecked}> Shaded bands</label>
        </div>
      </div>
      ${isFib ? `<div class="fib-preset-row">
        ${Object.entries(FIB_COLOR_PRESETS).map(([k, p]) => `<button type="button" class="btn small" data-fib-preset="${esc(k)}">${esc(p.label)}</button>`).join("")}
      </div>
      <label class="field" style="margin-top:6px">Fibonacci levels (comma-separated)<input type="text" name="drawingFibLevels" value="${esc(fibLevelsStr)}" placeholder="0, 0.236, 0.382, 0.5, 0.618, 0.705, 0.786, 1, 1.618"></label>
      <div class="fib-lv-grid" data-fib-lv-grid>${renderFibLevelColors(activeLevels, drawing.levelColors)}</div>` : ""}
    </div>` : ""}
    ${drawing.type === "fib-spiral" ? `<label class="field">Reverse direction <input type="checkbox" name="drawingReverse" ${checked}></label>` : ""}
    ${posFields}`;

  const originalUrl = linkUrl(drawing.url);
  const cancelAndRestore = () => {
    if (!creating) {
      for (const k of STYLE_SNAPSHOT_KEYS) {
        if (k in snapshot) drawing[k] = snapshot[k];
        else delete drawing[k];
      }
      app.active?.drawings?.update();
    }
    cancel();
  };

  const card = app.modal(creating ? def.label : `${def.label} settings`, `<form id="drawing-edit-form">${fields}${url}${image}${controls}<p id="drawing-edit-error" class="drawing-edit-error" role="alert"></p></form>`, {
    foot: `${originalUrl ? `<a class="drawing-open-link" target="_blank" rel="noopener noreferrer" href="${esc(originalUrl)}">Open link</a>` : ""}${!creating ? `<button type="button" class="btn small" data-save-tool-default style="margin-right:auto">Set as Default for ${esc(def.label)}</button><button type="button" class="btn small" data-reset-style>Reset</button>` : ""}<button type="submit" form="drawing-edit-form" class="primary">Save</button>`,
  });
  app.onModalClose = cancelAndRestore;
  const form = card.querySelector("form");
  const submit = card.querySelector('button[type="submit"]');

  const readStyleValues = () => {
    const fd = new FormData(form);
    const out = {
      color: fd.get("drawingColor"),
      width: Number(fd.get("drawingWidth")) || 1.5,
      lineStyle: fd.get("drawingStyle") || "solid",
      opacity: Math.max(0.1, Math.min(1, (Number(fd.get("drawingOpacity")) || 100) / 100)),
      fillColor: fd.has("drawingFillColorNone") ? undefined : fd.get("drawingFillColor"),
      fillOpacity: String(fd.get("drawingFillOpacity") ?? "").trim() === ""
        ? undefined
        : Math.max(0, Math.min(0.85, (Number(fd.get("drawingFillOpacity")) || 0) / 100)),
      textColor: fd.has("drawingTextColorNone") ? undefined : fd.get("drawingTextColor"),
      fontSize: Math.max(9, Math.min(28, Number(fd.get("drawingFontSize")) || 12)),
      bold: fd.has("drawingBold"),
    };
    if (!hasText) out.label = String(fd.get("drawingLabel") || "").trim().slice(0, 120) || undefined;
    if (canExtend) {
      out.extendLeft = fd.has("drawingExtendLeft");
      out.extendRight = fd.has("drawingExtendRight");
    }
    if (isMultiColorTool) {
      out.fibColorMode = fd.has("drawingFibMulti") ? "multi" : "single";
      out.fibBackground = fd.has("drawingFibBg");
    }
    if (isFib && fd.has("drawingFibLevels")) {
      const parsed = parseFibLevels(fd.get("drawingFibLevels"));
      if (parsed) out.levels = parsed;
      const customMap = {};
      form.querySelectorAll("[data-fib-lv]").forEach((inp, idx) => {
        const key = inp.dataset.fibLv;
        const val = String(inp.value || "").trim().toLowerCase();
        if (validHex(val) && val !== fibLevelColor(Number(key), null, idx)) customMap[key] = val;
      });
      out.levelColors = Object.keys(customMap).length ? customMap : undefined;
    }
    return out;
  };

  const applyLivePreview = () => {
    if (creating) return;
    const st = readStyleValues();
    Object.assign(drawing, {
      color: st.color,
      width: st.width,
      lineStyle: st.lineStyle,
      opacity: st.opacity,
      bold: st.bold,
      fontSize: st.fontSize,
    });
    if (st.fillColor) drawing.fillColor = st.fillColor; else delete drawing.fillColor;
    if (st.fillOpacity !== undefined) drawing.fillOpacity = st.fillOpacity; else delete drawing.fillOpacity;
    if (st.textColor) drawing.textColor = st.textColor; else delete drawing.textColor;
    if (!hasText) { if (st.label) drawing.label = st.label; else delete drawing.label; }
    if (canExtend) { drawing.extendLeft = st.extendLeft; drawing.extendRight = st.extendRight; }
    if (isMultiColorTool) {
      drawing.fibColorMode = st.fibColorMode;
      drawing.fibBackground = st.fibBackground;
    }
    if (st.levels) drawing.levels = st.levels;
    if (isFib) {
      if (st.levelColors) drawing.levelColors = { ...st.levelColors };
      else delete drawing.levelColors;
    }
    if (drawing.type === "fib-spiral") drawing.reverse = form.elements.drawingReverse?.checked;
    app.active?.drawings?.update();
  };

  if (!creating) {
    wireColorControls(form, applyLivePreview);
    const fibGrid = form.querySelector("[data-fib-lv-grid]");
    const syncFibGridFromInput = (overrideColors = null) => {
      if (!fibGrid || !form.elements.drawingFibLevels) return;
      const parsed = parseFibLevels(form.elements.drawingFibLevels.value);
      if (!parsed) return;
      const currentMap = overrideColors || {};
      if (!overrideColors) {
        fibGrid.querySelectorAll("[data-fib-lv]").forEach((inp) => { currentMap[inp.dataset.fibLv] = inp.value; });
      }
      fibGrid.innerHTML = renderFibLevelColors(parsed, currentMap);
    };
    form.elements.drawingFibLevels?.addEventListener("change", () => syncFibGridFromInput());
    form.addEventListener("click", (ev) => {
      const presetBtn = ev.target.closest("[data-fib-preset]");
      if (!presetBtn) return;
      const preset = FIB_COLOR_PRESETS[presetBtn.dataset.fibPreset];
      if (!preset) return;
      if (form.elements.drawingFibMulti) form.elements.drawingFibMulti.checked = preset.fibColorMode !== "single";
      if (form.elements.drawingFibBg) form.elements.drawingFibBg.checked = preset.fibBackground !== false;
      if (preset.levels && form.elements.drawingFibLevels) {
        const list = drawing.type === "fib-extension" && presetBtn.dataset.fibPreset === "classic" ? FIB_EXT_LEVELS : preset.levels;
        form.elements.drawingFibLevels.value = list.join(", ");
        syncFibGridFromInput(preset.levelColors || {});
      }
      applyLivePreview();
    });
    form.addEventListener("input", applyLivePreview);
    form.addEventListener("change", applyLivePreview);

    const saveToolBtn = card.querySelector("[data-save-tool-default]");
    if (saveToolBtn) {
      saveToolBtn.onclick = () => {
        const st = readStyleValues();
        app.settings.drawingDefaults ||= {};
        app.settings.drawingDefaults[drawing.type] = Object.fromEntries(
          Object.entries(st).filter(([, v]) => v !== undefined),
        );
        app.persist();
        app.toast(`Saved default style for ${def.label}.`);
      };
    }

    const resetStyleBtn = card.querySelector("[data-reset-style]");
    if (resetStyleBtn) {
      resetStyleBtn.onclick = () => {
        if (form.elements.drawingColor) form.elements.drawingColor.value = fallbackStroke;
        const strokeHexIn = form.querySelector('[data-hex-for="drawingColor"]');
        if (strokeHexIn) strokeHexIn.value = fallbackStroke;
        if (form.elements.drawingOpacity) form.elements.drawingOpacity.value = "100";
        if (form.elements.drawingWidth) form.elements.drawingWidth.value = "1.5";
        if (form.elements.drawingStyle) form.elements.drawingStyle.value = "solid";
        if (form.elements.drawingFillColorNone) form.elements.drawingFillColorNone.checked = true;
        if (form.elements.drawingFillOpacity) form.elements.drawingFillOpacity.value = "";
        if (form.elements.drawingTextColorNone) form.elements.drawingTextColorNone.checked = true;
        if (form.elements.drawingFontSize) form.elements.drawingFontSize.value = "12";
        if (form.elements.drawingBold) form.elements.drawingBold.checked = false;
        if (form.elements.drawingLabel) form.elements.drawingLabel.value = "";
        if (form.elements.drawingFibMulti) form.elements.drawingFibMulti.checked = true;
        if (form.elements.drawingFibBg) form.elements.drawingFibBg.checked = true;
        if (isFib && form.elements.drawingFibLevels) {
          form.elements.drawingFibLevels.value = defaultLevels.join(", ");
          syncFibGridFromInput({});
        }
        applyLivePreview();
      };
    }
  }

  let snapEntryLive = false;
  const snapLiveBtn = form.querySelector("[data-snap-live]");
  if (snapLiveBtn) {
    snapLiveBtn.onclick = () => {
      const liveBar = app.active?.shown?.at(-1);
      if (!liveBar) return app.toast("No live bar available to snap to.", "err");
      snapEntryLive = true;
      snapLiveBtn.classList.add("primary");
      snapLiveBtn.textContent = `Snapped to ${app.active.formatPrice(liveBar.close)}`;
    };
  }
  const saveDefBtn = form.querySelector("[data-save-pos-default]");
  if (saveDefBtn) {
    saveDefBtn.onclick = () => {
      const fd = new FormData(form);
      app.settings.positionDefaults = {
        rr: Number(fd.get("drawingReward")) || 2,
        accountBalance: Number(fd.get("drawingBalance")) || 10000,
        riskPct: Number(fd.get("drawingRiskPct")) || 1,
        spreadPips: Number(fd.get("drawingSpread")) || 0,
        lockRr: fd.has("drawingLockRr"),
        showRMultiples: fd.has("drawingShowR"),
      };
      app.persist();
      app.toast("Saved default Long/Short sizing & R:R settings.");
    };
  }
  const presetBox = form.querySelector("[data-drawing-presets]");
  if (presetBox) {
    const loadPresets = async () => {
      try {
        const list = await api.drawingPresets();
        if (!presetBox.isConnected) return;
        presetBox.innerHTML = `<button type="button" class="btn small" data-save-preset>Save style preset</button>` +
          list.map((p) => `<span style="display:inline-flex;gap:2px"><button type="button" class="btn small" data-apply-preset="${esc(p.id)}">${esc(p.name)}</button><button type="button" class="btn small" data-del-preset="${esc(p.id)}" aria-label="Delete ${esc(p.name)}">×</button></span>`).join("");
        presetBox.onclick = async (ev) => {
          const saveBtn = ev.target.closest("[data-save-preset]");
          if (saveBtn) {
            const name = prompt("Style preset name:", "My style");
            if (!name?.trim()) return;
            const st = readStyleValues();
            const style = Object.fromEntries(Object.entries(st).filter(([k, v]) => k !== "label" && v !== undefined));
            await api.saveDrawingPreset(name.trim(), style);
            loadPresets();
            return;
          }
          const applyBtn = ev.target.closest("[data-apply-preset]");
          if (applyBtn) {
            const p = list.find((x) => x.id === applyBtn.dataset.applyPreset);
            if (!p?.style) return;
            const s = p.style;
            if (s.color && form.elements.drawingColor) {
              form.elements.drawingColor.value = s.color;
              const h = form.querySelector('[data-hex-for="drawingColor"]');
              if (h) h.value = s.color;
            }
            if (Number.isFinite(Number(s.opacity)) && form.elements.drawingOpacity) form.elements.drawingOpacity.value = String(Math.round(Number(s.opacity) * 100));
            if (form.elements.drawingFillColor && s.fillColor) {
              form.elements.drawingFillColor.value = s.fillColor;
              const h = form.querySelector('[data-hex-for="drawingFillColor"]');
              if (h) h.value = s.fillColor;
              if (form.elements.drawingFillColorNone) form.elements.drawingFillColorNone.checked = false;
            } else if (form.elements.drawingFillColorNone) form.elements.drawingFillColorNone.checked = true;
            if (form.elements.drawingFillOpacity) form.elements.drawingFillOpacity.value = Number.isFinite(Number(s.fillOpacity)) ? String(Math.round(Number(s.fillOpacity) * 100)) : "";
            if (form.elements.drawingTextColor && s.textColor) {
              form.elements.drawingTextColor.value = s.textColor;
              const h = form.querySelector('[data-hex-for="drawingTextColor"]');
              if (h) h.value = s.textColor;
              if (form.elements.drawingTextColorNone) form.elements.drawingTextColorNone.checked = false;
            } else if (form.elements.drawingTextColorNone) form.elements.drawingTextColorNone.checked = true;
            if (s.fontSize && form.elements.drawingFontSize) form.elements.drawingFontSize.value = String(s.fontSize);
            if (form.elements.drawingBold) form.elements.drawingBold.checked = Boolean(s.bold);
            if (s.width && form.elements.drawingWidth) form.elements.drawingWidth.value = String(s.width);
            if (s.lineStyle && form.elements.drawingStyle) form.elements.drawingStyle.value = s.lineStyle;
            if (form.elements.drawingExtendLeft && typeof s.extendLeft === "boolean") form.elements.drawingExtendLeft.checked = s.extendLeft;
            if (form.elements.drawingExtendRight && typeof s.extendRight === "boolean") form.elements.drawingExtendRight.checked = s.extendRight;
            if (form.elements.drawingFibLevels && Array.isArray(s.levels)) form.elements.drawingFibLevels.value = s.levels.join(", ");
            if (form.elements.drawingFibMulti && s.fibColorMode) form.elements.drawingFibMulti.checked = s.fibColorMode !== "single";
            if (form.elements.drawingFibBg && typeof s.fibBackground === "boolean") form.elements.drawingFibBg.checked = s.fibBackground;
            const grid = form.querySelector("[data-fib-lv-grid]");
            const levels = grid && (s.levels || s.levelColors) && parseFibLevels(form.elements.drawingFibLevels?.value);
            if (levels) grid.innerHTML = renderFibLevelColors(levels, s.levelColors || {});
            applyLivePreview();
            return;
          }
          const delBtn = ev.target.closest("[data-del-preset]");
          if (delBtn) {
            await api.deleteDrawingPreset(delBtn.dataset.delPreset);
            loadPresets();
          }
        };
      } catch { /* ignore in offline/demo */ }
    };
    loadPresets();
  }
  form.querySelector("textarea,input,select")?.focus();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const values = new FormData(form);
    const text = String(values.get("drawingText") || "").trim();
    const next = { ...drawing };
    const error = form.querySelector("#drawing-edit-error");
    error.textContent = "";
    try {
      if (hasText) next.text = text;
      if (input === "link") {
        next.url = linkUrl(String(values.get("drawingUrl")));
        if (!next.url) throw new Error("Enter a valid http or https link.");
        next.text ||= new URL(next.url).hostname;
      }
      if (input === "image") {
        const file = values.get("drawingImage");
        if (file?.size) {
          if (file.size > 5 * 1024 * 1024) throw new Error("Choose an image smaller than 5 MB.");
          submit.disabled = true;
          const result = await fetch("/api/drawing-image", { method: "POST", headers: { "x-qt": "1" }, body: file });
          const info = await result.json();
          if (!result.ok) throw new Error(info.error || "Could not save the image.");
          next.image = info.id;
        }
        if (!next.image) throw new Error("Choose an image first.");
      }
      if (!creating) {
        const st = readStyleValues();
        if (st.color !== color || drawing.color) next.color = st.color;
        next.width = st.width;
        next.lineStyle = st.lineStyle;
        if (st.opacity < 1 || drawing.opacity != null) next.opacity = st.opacity; else delete next.opacity;
        if (st.fillColor) next.fillColor = st.fillColor; else delete next.fillColor;
        if (st.fillOpacity !== undefined) next.fillOpacity = st.fillOpacity; else delete next.fillOpacity;
        if (st.textColor) next.textColor = st.textColor; else delete next.textColor;
        if (st.fontSize !== 12 || drawing.fontSize != null) next.fontSize = st.fontSize; else delete next.fontSize;
        if (st.bold) next.bold = true; else delete next.bold;
        if (!hasText) { if (st.label) next.label = st.label; else delete next.label; }
        next.reverse = values.has("drawingReverse");
        if (values.has("drawingReward")) next.rr = Math.max(0.1, Number(values.get("drawingReward")) || 2);
        if (isPos) {
          next.accountBalance = Math.max(0, Number(values.get("drawingBalance")) || 0);
          next.riskPct = Math.max(0, Number(values.get("drawingRiskPct")) || 0);
          next.spreadPips = Math.max(0, Number(values.get("drawingSpread")) || 0);
          next.lockRr = values.has("drawingLockRr");
          next.showRMultiples = values.has("drawingShowR");
          if (snapEntryLive && next.points?.length >= 2) {
            const liveBar = app.active?.shown?.at(-1);
            if (liveBar) {
              const delta = liveBar.close - next.points[0].price;
              next.points = next.points.map((pt, idx) => idx === 0
                ? { ...pt, time: liveBar.time, price: liveBar.close }
                : { ...pt, price: pt.price + delta });
            }
          }
          if (next.lockRr && next.points?.length >= 2) {
            const targetPrice = enforceLockedRr({
              side: next.type,
              entry: next.points[0].price,
              stop: next.points[1].price,
              rr: next.rr || 2,
            });
            if (next.points[2]) next.points[2] = { ...next.points[2], price: targetPrice };
            else next.points.push({ time: next.points[1].time, price: targetPrice });
          }
        }
        if (canExtend) {
          next.extendLeft = values.has("drawingExtendLeft");
          next.extendRight = values.has("drawingExtendRight");
        }
        const nextVis = String(values.get("drawingVisibility") || "all");
        if (nextVis === "all") delete next.visibility;
        else next.visibility = { mode: nextVis, tf: refTf };
        if (isMultiColorTool) {
          if (st.fibColorMode === "single") next.fibColorMode = "single"; else delete next.fibColorMode;
          if (st.fibBackground === false) next.fibBackground = false; else delete next.fibBackground;
        }
        if (isFib && values.has("drawingFibLevels")) {
          const parsed = parseFibLevels(values.get("drawingFibLevels"));
          if (!parsed) throw new Error("Enter comma-separated numbers for Fibonacci levels (e.g. 0, 0.382, 0.5, 0.618, 0.705, 0.786, 1, 1.618).");
          next.levels = parsed;
          if (st.levelColors) next.levelColors = st.levelColors; else delete next.levelColors;
        }
      }
      if (!form.isConnected || app.onModalClose !== cancelAndRestore) return;
      app.onModalClose = null;
      app.closeModal();
      save(next);
    } catch (e) {
      error.textContent = e.message;
    } finally { submit.disabled = false; }
  };
}
