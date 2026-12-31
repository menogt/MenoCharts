import { api, download, esc, ticker, exchange } from "./api.js";
import { ChartPane, CHART_TYPES, newUid } from "./chart.js";
import { TOOLS } from "./drawings.js";
import { buildDrawingTools } from "./drawing-ui.js";
import { TOOL_BY_ID, toolHelp } from "./drawing-tools.js";
import {
  INDICATORS,
  BY_ID,
  registerIndicator,
  compute,
} from "../lib/indicators.js";
import { parseTf, toCsv, MAX_BARS } from "../lib/series.js";
import { LOOK_DEFAULTS } from "../lib/look.js";
import { initPanels } from "./panels.js";
import { openDataSources } from "./data-sources.js";
import { ObjectTree, openWorkspaces } from "./workspace-ui.js";
import { DrawingHistory, Workspaces, workspaceSnapshot, paneShortcut } from "../lib/workspaces.js";
import {
  applyOps, defaultOps, diffState, incomingOps, outsideWorkspace, plain, saveOps, sharedOnly, takeoverOps, touchesShared, workspaceOf,
} from "../lib/state-sync.js";
import { canChooseSpotMetalFeed } from "../lib/feed-identity.js";
import { matchHotkey, resolveHotkeys, HOTKEY_META, displayCombo, eventToCombo, DEFAULT_HOTKEYS } from "../lib/hotkeys.js";
import { createReplaySession, evaluateReplayBar } from "../lib/replay-journal.js";
import { DEMO_LOCKED, DEMO_LIMITS, MAX_INDICATORS_FULL, DEFAULT_FEED_MODE, EDITION_LABEL } from "./edition.js";
import { openAboutModal } from "./brand-ui.js";
import { openMt5BridgeModal, refreshMt5BadgeStatus, syncMt5TopbarBadge } from "./mt5-ui.js";

const $ = (s, el = document) => el.querySelector(s);
const TF_QUICK = ["1m", "5m", "15m", "1h", "4h", "1D", "1W"];
const DEMO_STATE = "meno-demo-state";
const UNSAVED = "meno-unsaved:";
const KEEPALIVE_MAX = 48 * 1024; // browsers refuse to finish requests over 64 KB once a page has closed
const LAYOUTS = { 1: 1, "2v": 2, "2h": 2, 3: 3, 4: 4, 6: 6, 8: 8, 16: 16 };
const DEFAULT_WATCHLISTS = {
  Main: [
    "BINANCE:BTCUSDT",
    "BINANCE:ETHUSDT",
    "BINANCE:SOLUSDT",
    "US:AAPL",
    "US:NVDA",
    "US:SPY",
    "US:QQQ",
    "FX:EURUSD",
  ],
};

export class App {
  constructor() {
    this.panes = [];
    this.active = null;
    this.tool = "cursor";
    this.prices = {};
    this.priceListeners = new Set();
    this.saveTimer = null;
    this.drawingHistory = new DrawingHistory();
    this.saveQueue = Promise.resolve();
    this.synced = {}; // the state as this window last saved or read it
    this.defaults = []; // defaults the server doesn't have yet
    this.windowId = newUid();
  }

  async init() {
    let state = {};
    this.demoMode = DEMO_LOCKED;
    this.limitedTest = DEMO_LOCKED;
    this.limits = DEMO_LOCKED ? { ...DEMO_LIMITS } : null;
    this.defaultFeedMode = DEFAULT_FEED_MODE || "api";
    this.editionLabel = EDITION_LABEL || "Standard Edition";
    try {
      const h = await api.get("/api/v1/health");
      this.demoMode = Boolean(h?.demoMode);
      this.limitedTest = DEMO_LOCKED || Boolean(h?.limitedTest);
      this.limits = this.limitedTest ? { ...DEMO_LIMITS, ...(h?.limits || {}) } : null;
      if (h?.defaultFeedMode) this.defaultFeedMode = h.defaultFeedMode;
      if (h?.editionLabel) this.editionLabel = h.editionLabel;
    } catch { /* ignore */ }
    try {
      await this.sendUnsaved().catch(() => { /* no storage */ });
      state = await this.readState();
    } catch {
      /* first run */
    }
    this.state = {
      layout: "1",
      panes: [
        {
          symbol: this.defaultFeedMode === "mt5" ? "MT5:XAUUSD" : "BINANCE:BTCUSDT",
          tf: "1D",
          type: "candles",
          indicators: [
            { uid: newUid(), id: "ema", params: { length: 21 } },
            { uid: newUid(), id: "rsi", params: {} },
          ],
        },
      ],
      watchlists: DEFAULT_WATCHLISTS,
      activeWatchlist: "Main",
      drawings: {},
      settings: {},
      paper: null,
      strategies: {},
      symbolScales: {},
      replaySessions: [],
      activeReplaySessionId: null,
      ...state,
    };
    this.settings = {
      theme: "dark",
      volume: true,
      bars: 3000,
      utc: false,
      stayInDrawMode: false,
      syncCrosshair: false,
      syncInterval: false,
      magnet: "off",
      sessionBreaks: "off",
      extendedHours: false,
      showBidAsk: false,
      hideDrawings: false,
      workspaceLocked: false,
      sideCollapsed: false,
      zenMode: false,
      hotkeys: {},
      favBar: { open: false, dock: "left", collapsed: false },
      positionDefaults: { rr: 2, accountBalance: 10000, riskPct: 1, spreadPips: 0, lockRr: false, showRMultiples: true },
      ...this.state.settings,
    };
    this.state.settings = this.settings;
    this.sanitizeState();
    this.workspaces = new Workspaces(this.state, () => this.captureWorkspace(), (snapshot) => this.restoreWorkspace(snapshot));
    this.synced = plain(this.state);
    this.defaults = defaultOps(state, this.synced);
    this.objectTree = new ObjectTree(this, $("#objectTree"));
    document.documentElement.dataset.theme = this.settings.theme;
    this.applyWorkspaceChrome();
    if (!this.demoMode && !this.limitedTest) await this.loadCustomIndicators();
    this.buildToolbar();
    this.buildDrawbar();
    this.setLayout(this.state.layout, false);
    this.panels = initPanels(this);
    this.bindKeys();
    if (!this.demoMode && !this.limitedTest) this.listenAlerts();
    this.checkHealth();
    setInterval(() => this.checkHealth(), 60000);
    if (typeof window !== "undefined") {
      const flushOnLeave = () => this.saveOnLeave();
      window.addEventListener("pagehide", flushOnLeave);
      window.addEventListener("beforeunload", flushOnLeave);
      window.__menoFlushState = () => this.persist(true);
      // Pick up what other windows saved: at once within this browser, and otherwise (the desktop app
      // next to a browser tab, for example) when you come back to this window.
      window.addEventListener("focus", () => this.refreshState());
      document.addEventListener("visibilitychange", () => { if (!document.hidden) this.refreshState(); });
      if (typeof BroadcastChannel !== "undefined") {
        this.stateChannel = new BroadcastChannel("meno-state");
        this.stateChannel.onmessage = () => this.refreshState();
      }
    }
  }

  sanitizeState() {
    const maxInd = this.limitedTest
      ? (this.limits?.maxIndicators || DEMO_LIMITS.maxIndicators)
      : MAX_INDICATORS_FULL;
    const maxPanes = this.limitedTest ? (this.limits?.maxPanes || DEMO_LIMITS.maxPanes) : 16;
    const maxBars = this.limitedTest ? (this.limits?.maxBars || DEMO_LIMITS.maxBars) : MAX_BARS;
    if (Array.isArray(this.state.panes)) {
      if (this.limitedTest && this.state.panes.length > maxPanes) {
        this.state.panes = this.state.panes.slice(0, maxPanes);
      }
      for (const paneCfg of this.state.panes) {
        if (Array.isArray(paneCfg?.indicators) && paneCfg.indicators.length > maxInd) {
          paneCfg.indicators = paneCfg.indicators.slice(0, maxInd);
        }
      }
    }
    if (this.limitedTest && (LAYOUTS[this.state.layout] || 1) > maxPanes) {
      this.state.layout = "2v";
    }
    if (this.settings.bars > maxBars) {
      this.settings.bars = maxBars;
    }
  }

  // ---------- persistence ----------
  persist(immediate = false) {
    this.state.panes = this.panes.map((p) => p.cfg);
    this.state.active = this.panes.indexOf(this.active);
    clearTimeout(this.saveTimer);
    if (immediate) return this.flushState();
    this.saveTimer = setTimeout(() => this.flushState(), 400);
  }

  flushState() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.workspaces?.checkpoint();
    this.saveQueue = this.saveQueue.then(() => this.saveChanges())
      .catch((e) => this.toast(`Couldn't save: ${e.message}`, "err"));
    return this.saveQueue;
  }

  async readState() {
    if (!this.demoMode) return api.get("/api/v1/state");
    return JSON.parse(localStorage.getItem(DEMO_STATE) || "{}") || {};
  }

  async writeOps(ops, workspace) {
    if (!this.demoMode) return api.patch("/api/v1/state", { ops, workspace });
    const stored = await this.readState();
    if (workspaceOf(stored) !== workspace) throw Object.assign(new Error("Another window opened a different workspace."), { status: 409, data: { workspace: workspaceOf(stored) } });
    try { localStorage.setItem(DEMO_STATE, JSON.stringify(applyOps(stored, ops))); } catch { /* quota */ }
  }

  // Send only what this window changed, so windows that are open side by side don't undo each other.
  async saveChanges() {
    const next = plain(this.state);
    let ops = [...this.defaults, ...saveOps(this.synced, next)];
    if (!ops.length) return;
    let workspace = workspaceOf(this.synced);
    for (let tries = 0; ; tries++) {
      try {
        await this.writeOps(ops, workspace);
        break;
      } catch (e) {
        if (e.status !== 409 || tries >= 3) throw e;
        // Another window has a different workspace open. This one was used last, so show this one's.
        workspace = e.data?.workspace ?? null;
        ops = [...this.defaults, ...takeoverOps(this.synced, next, workspace)];
      }
    }
    this.synced = next;
    this.defaults = [];
    this.leaving = null;
    try { localStorage.removeItem(UNSAVED + this.windowId); } catch { /* no storage */ }
    if (touchesShared(ops)) this.stateChannel?.postMessage("saved");
  }

  // The page is closing: nothing asynchronous will finish except a small keepalive request. Anything
  // larger waits in this browser and is saved the next time the app opens (sendUnsaved).
  saveOnLeave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.state.panes = this.panes.map((p) => p.cfg);
    this.state.active = this.panes.indexOf(this.active);
    this.workspaces?.checkpoint();
    const next = plain(this.state);
    const changes = saveOps(this.synced, next);
    if (!changes.length) return;
    const workspace = workspaceOf(this.synced), ops = [...this.defaults, ...changes];
    if (this.demoMode) {
      this.writeOps(ops, workspace).catch(() => {});
      return;
    }
    const body = JSON.stringify({ ops, workspace });
    if (body === this.leaving) return; // beforeunload and pagehide both land here
    this.leaving = body;
    const keep = () => { try { localStorage.setItem(UNSAVED + this.windowId, body); } catch { /* quota */ } };
    if (new Blob([body]).size > KEEPALIVE_MAX) return keep();
    fetch("/api/v1/state", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "x-qt": "1" },
      body,
      keepalive: true,
    }).catch(keep);
  }

  async sendUnsaved() {
    if (this.demoMode || typeof localStorage === "undefined") return;
    for (const key of Object.keys(localStorage).filter((k) => k.startsWith(UNSAVED))) {
      try {
        const { ops, workspace } = JSON.parse(localStorage.getItem(key));
        try {
          await this.writeOps(ops, workspace);
        } catch (e) {
          if (e.status !== 409) throw e;
          await this.writeOps(outsideWorkspace(ops, workspace), e.data?.workspace ?? null);
        }
        localStorage.removeItem(key);
      } catch (e) {
        if (e instanceof SyntaxError || e.status === 400) localStorage.removeItem(key); // it would fail every time
      }
    }
  }

  // Take over what other windows saved. Unsaved changes in this window win.
  refreshState() {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.saveQueue = this.saveQueue.then(() => this.mergeRemote()).catch(() => { /* offline: the next focus tries again */ });
    }, 100);
  }

  async mergeRemote() {
    // Never swap a drawing out from under the pointer or an open dialog.
    const editing = () => this.panes.some((p) => p.isActivelyDrawing?.()) || !$("#modal").classList.contains("hidden");
    const remote = editing() ? null : await this.readState();
    if (!remote || editing()) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = setTimeout(() => this.refreshState(), 1000);
      return;
    }
    const local = plain(this.state);
    if (workspaceOf(local) !== workspaceOf(this.synced)) return; // about to save a workspace switch
    const theirs = incomingOps(this.synced, remote);
    if (!theirs.length) return;
    const mine = sharedOnly(diffState(this.synced, local));
    applyOps(this.state, [...theirs, ...mine]);
    applyOps(this.synced, theirs);
    const drawn = theirs.filter((op) => op.path[0] === "drawings");
    const symbols = new Set(drawn.some((op) => op.path.length < 2)
      ? [...this.drawingHistory.bySymbol.keys(), ...this.panes.map((p) => p.drawingSymbol || p.cfg.symbol)]
      : drawn.map((op) => op.path[1]));
    for (const symbol of symbols) this.drawingHistory.forget(symbol);
    for (const p of this.panes) {
      const symbol = p.drawingSymbol || p.cfg.symbol;
      if (symbols.has(symbol)) p.drawings.setItems(this.getDrawings(symbol));
    }
    if (symbols.size) this.objectTree?.render();
    this.panels?.onStateSync?.(new Set(theirs.map((op) => op.path[0])));
  }

  captureWorkspace() {
    return workspaceSnapshot(this.state, this.panes.map((p) => p.cfg), Math.max(0, this.panes.indexOf(this.active)));
  }

  finishDrawingEdits() {
    for (const pane of this.panes) pane.finishDrawingDrag?.();
  }

  restoreWorkspace(snapshot) {
    this.setTool("cursor");
    for (const pane of this.panes) pane.destroy();
    this.panes = [];
    this.active = null;
    this.drawingHistory = new DrawingHistory();
    Object.assign(this.state, snapshot);
    this.settings = this.state.settings;
    document.documentElement.dataset.theme = this.settings.theme;
    this.setLayout(snapshot.layout, false);
    this.objectTree.render();
  }
  getDrawings(symbol) {
    return structuredClone(this.state.drawings[symbol] || []);
  }
  saveDrawings(symbol, items, record = true) {
    if (!symbol) return;
    if (record) this.drawingHistory.record(symbol, this.state.drawings[symbol] || [], items);
    this.state.drawings[symbol] = structuredClone(items);
    for (const p of this.panes)
      if ((p.drawingSymbol || p.cfg.symbol) === symbol && p.drawings.items !== items)
        p.drawings.setItems(this.getDrawings(symbol));
    this.objectTree?.render();
    this.persist(true);
  }

  undoDrawings(direction) {
    const pane = this.active;
    if (!pane || pane.loadingSymbol) return false;
    this.finishDrawingEdits();
    const symbol = pane.cfg.symbol;
    const items = this.drawingHistory.step(symbol, direction);
    if (!items) return false;
    this.saveDrawings(symbol, items, false);
    return true;
  }

  // ---------- custom indicators ----------
  async loadCustomIndicators() {
    try {
      const list = await api.get("/api/custom");
      for (const c of list) await this.importCustom(c.file, c.mtime);
    } catch {
      /* none */
    }
  }
  async importCustom(file, v = Date.now()) {
    try {
      const mod = await import(`/custom/${encodeURIComponent(file)}?v=${v}`);
      return registerIndicator({
        ...mod.default,
        id: `custom:${file.replace(/\.js$/, "")}`,
      });
    } catch (e) {
      this.toast(
        `Custom indicator ${file} failed to load: ${e.message}`,
        "err",
      );
      return null;
    }
  }

  // ---------- layout ----------
  setLayout(layout, save = true) {
    let count = LAYOUTS[layout] || 1;
    if (this.limitedTest && count > (this.limits?.maxPanes || DEMO_LIMITS.maxPanes)) {
      this.toast(`Demo Edition supports up to ${this.limits?.maxPanes || DEMO_LIMITS.maxPanes} charts. Full Desktop supports 16.`);
      layout = "2v";
      count = 2;
    }
    this.state.layout = String(layout);
    const grid = $("#grid");
    grid.dataset.count = count;
    const cols = {
      1: "1fr",
      2: layout === "2h" ? "1fr" : "1fr 1fr",
      3: "2fr 1fr",
      4: "1fr 1fr",
      6: "1fr 1fr 1fr",
      8: "1fr 1fr 1fr 1fr",
      16: "repeat(4, 1fr)",
    }[count];
    const rows = {
      1: "1fr",
      2: layout === "2h" ? "1fr 1fr" : "1fr",
      3: "1fr 1fr",
      4: "1fr 1fr",
      6: "1fr 1fr",
      8: "1fr 1fr",
      16: "repeat(4, 1fr)",
    }[count];
    grid.style.gridTemplateColumns = cols;
    grid.style.gridTemplateRows = rows;
    const cfgs = this.panes.length
      ? this.panes.map((p) => p.cfg)
      : this.state.panes;
    while (this.panes.length > count) this.panes.pop().destroy();
    const tfs = ["1D", "4h", "1h", "15m", "1W", "5m", "30m", "2h"];
    for (let i = 0; i < count; i++) {
      if (this.panes[i]) continue;
      const el = document.createElement("div");
      el.className = "pane";
      grid.appendChild(el);
      const base = cfgs[i] || {
        ...structuredClone(cfgs[0] || {}),
        tf: this.settings.syncInterval && this.active ? this.active.cfg.tf : tfs[i % tfs.length],
        indicators: [],
        view: undefined,
      };
      const pane = new ChartPane(this, el, base);
      const tab = document.createElement("span");
      tab.className = "pane-target";
      tab.textContent = `Chart ${i + 1}`;
      el.prepend(tab);
      this.panes.push(pane);
      pane.setInteractive(this.tool === "cursor");
      pane.load();
    }
    [...grid.children].forEach((el) => {
      if (!this.panes.some((p) => p.el === el)) el.remove();
    });
    if (count === 3) this.panes[0].el.style.gridRow = "span 2";
    else if (this.panes[0]) this.panes[0].el.style.gridRow = "";
    this.setActive(
      this.panes[Math.min(this.state.active ?? 0, count - 1)] || this.panes[0], false,
    );
    $("#layoutSel").value = this.state.layout;
    if (save) this.persist();
  }

  setActive(pane, save = true) {
    if (!pane || this.active === pane) return;
    this.active?.cancelDrawing();
    this.active?.el.classList.remove("active");
    this.active = pane;
    pane.el.classList.add("active");
    this.syncToolbar();
    this.objectTree?.render();
    this.panels?.onActiveChange?.();
    if (save) this.persist();
  }

  onPaneLoaded(pane) {
    if (pane === this.active) {
      this.syncToolbar();
      this.objectTree?.render();
      this.panels?.onActiveChange?.();
    }
  }

  // ---------- toolbar ----------
  buildToolbar() {
    const badge = $("#previewBadge");
    if (badge) {
      badge.hidden = !this.limitedTest;
      badge.onclick = () => this.openPreviewLimitsModal();
    }
    const tfBox = $("#tfButtons");
    tfBox.innerHTML = TF_QUICK.map(
      (t) => `<button data-tf="${t}">${t}</button>`,
    ).join("");
    tfBox.onclick = (e) => {
      const tf = e.target.dataset.tf;
      if (tf) this.setTf(tf);
    };
    $("#tfCustom").onkeydown = (e) => {
      if (e.key !== "Enter") return;
      const v = e.target.value
        .trim()
        .replace(/^(\d+)d$/i, "$1D")
        .replace(/^(\d+)w$/i, "$1W");
      try {
        parseTf(v);
        this.setTf(v);
        e.target.value = "";
        e.target.blur();
      } catch (err) {
        this.toast(err.message, "err");
      }
    };
    $("#chartType").innerHTML = CHART_TYPES.map(
      ([v, l]) => `<option value="${v}">${l}</option>`,
    ).join("");
    $("#chartType").onchange = (e) => {
      this.active.cfg.type = e.target.value;
      this.active.render(true);
      this.persist();
    };
    $("#symbolBtn").onclick = () => this.openSymbolSearch();
    $("#indicatorsBtn").onclick = () => this.openIndicatorPicker();
    $("#compareBtn").onclick = () =>
      this.openSymbolSearch(
        "",
        (sym) => {
          this.active.cfg.compare.push(sym);
          this.persist();
          this.active.load({ keepView: true });
        },
        "Compare with…",
      );
    $("#layoutSel").onchange = (e) => {
      this.setLayout(e.target.value);
      closePopovers();
    };
    $("#layoutChips")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-layout]");
      if (!btn) return;
      this.setLayout(btn.dataset.layout);
      closePopovers();
    });
    $("#syncSymbol").checked = !!this.settings.syncSymbol;
    $("#syncSymbol").onchange = (e) => {
      this.settings.syncSymbol = e.target.checked;
      this.persist();
    };
    $("#syncInterval").onchange = (e) => {
      this.settings.syncInterval = e.target.checked;
      this.persist();
    };
    if ($("#syncCrosshairTop")) {
      $("#syncCrosshairTop").checked = !!this.settings.syncCrosshair;
      $("#syncCrosshairTop").onchange = (e) => {
        this.settings.syncCrosshair = e.target.checked;
        this.persist();
      };
    }
    const closePopovers = () => {
      for (const [btnSel, popSel] of [["#layoutMenuBtn", "#layoutPopover"], ["#moreMenuBtn", "#morePopover"]]) {
        const pop = $(popSel), btn = $(btnSel);
        if (pop) pop.hidden = true;
        if (btn) btn.setAttribute("aria-expanded", "false");
      }
    };
    this.closeTopPopovers = closePopovers;
    const togglePopover = (btnSel, popSel) => {
      const pop = $(popSel), btn = $(btnSel);
      if (!pop || !btn) return;
      const opening = pop.hidden;
      closePopovers();
      if (opening) {
        pop.hidden = false;
        btn.setAttribute("aria-expanded", "true");
      }
    };
    $("#layoutMenuBtn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      togglePopover("#layoutMenuBtn", "#layoutPopover");
    });
    $("#moreMenuBtn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      togglePopover("#moreMenuBtn", "#morePopover");
    });
    document.addEventListener("pointerdown", (e) => {
      if (!e.target.closest(".tb-dropdown")) closePopovers();
    });
    $("#gotoTopBtn")?.addEventListener("click", () => {
      closePopovers();
      this.openGoToDate();
    });
    $("#hotkeysTopBtn")?.addEventListener("click", () => {
      closePopovers();
      this.openHotkeys();
    });
    $("#workspacesBtn").onclick = () => openWorkspaces(this);
    $("#mt5Btn")?.addEventListener("click", () => openMt5BridgeModal(this));
    $("#brandAboutBtn")?.addEventListener("click", () => openAboutModal(this));
    $("#aboutBtn")?.addEventListener("click", () => {
      closePopovers();
      openAboutModal(this);
    });
    syncMt5TopbarBadge(this);
    refreshMt5BadgeStatus(this);
    $("#replayBtn").onclick = () => {
      if (this.active.replay) return this.active.stopReplay();
      this.setTool("replay-pick");
      this.toast("Click the bar you want replay to start from.");
    };
    $("#alertBtn").onclick = () => this.panels.openAlertDialog();
    $("#logBtn").onclick = () => {
      const modes = ["normal", "log", "percent", "indexed"];
      const cur = this.active.cfg.scaleMode || (this.active.cfg.log ? "log" : "normal");
      const next = modes[(modes.indexOf(cur) + 1) % modes.length];
      this.active.cfg.scaleMode = next;
      this.active.cfg.log = next === "log";
      this.saveSymbolScale(this.active);
      this.active.render(false);
      this.syncToolbar();
      this.persist();
      const labels = { normal: "Normal scale", log: "Logarithmic scale", percent: "Percentage scale (%)", indexed: "Indexed to 100 scale" };
      this.toast(labels[next]);
    };
    $("#lockWsBtn").onclick = () => this.toggleWorkspaceLock();
    $("#zenBtn").onclick = () => this.toggleZenMode();
    $("#zenExitBtn").onclick = () => this.toggleZenMode(false);
    $("#sideToggleBtn").onclick = () => this.toggleSide();
    $("#snapBtn").onclick = () => {
      closePopovers();
      this.active
        .screenshot()
        .toBlob((b) =>
          download(
            `${ticker(this.active.cfg.symbol)}-${this.active.cfg.tf}.png`,
            b,
          ),
        );
    };
    $("#csvBtn").onclick = () => {
      closePopovers();
      this.exportCsv();
    };
    $("#themeBtn").onclick = () => {
      this.settings.theme = this.settings.theme === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = this.settings.theme;
      this.panes.forEach((p) => p.applyTheme());
      this.panels.onTheme?.();
      this.persist();
    };
    $("#settingsBtn").onclick = () => this.openSettings();
  }

  syncToolbar() {
    const p = this.active;
    if (!p) return;
    $("#syncSymbol").checked = !!this.settings.syncSymbol;
    $("#syncInterval").checked = !!this.settings.syncInterval;
    if ($("#syncCrosshairTop")) $("#syncCrosshairTop").checked = !!this.settings.syncCrosshair;
    const layoutSel = $("#layoutSel");
    if (layoutSel) layoutSel.value = this.state.layout;
    const lbl = $("#layoutMenuLabel");
    if (lbl) {
      const names = { 1: "1 chart", "2v": "2 side", "2h": "2 stack", 3: "3 charts", 4: "4 charts", 6: "6 charts", 8: "8 charts", 16: "16 charts" };
      lbl.textContent = names[this.state.layout] || `${this.panes.length} charts`;
    }
    document.querySelectorAll("#layoutChips [data-layout]").forEach((b) =>
      b.classList.toggle("active", b.dataset.layout === this.state.layout),
    );
    const workspace = this.workspaces?.current?.name;
    $("#workspacesBtn").textContent = workspace || "Workspaces";
    $("#workspacesBtn").title = workspace ? `Workspace: ${workspace}` : "Save or reopen chart workspaces";
    $("#symbolLabel").textContent = ticker(p.cfg.symbol);
    $("#symbolBtn").title =
      `${p.cfg.symbol} — change symbol (or just start typing)`;
    document
      .querySelectorAll("#tfButtons button")
      .forEach((b) => b.classList.toggle("active", b.dataset.tf === p.cfg.tf));
    $("#tfCustom").placeholder = TF_QUICK.includes(p.cfg.tf) ? "7m" : p.cfg.tf;
    $("#tfCustom").classList.toggle("on", !TF_QUICK.includes(p.cfg.tf));
    $("#chartType").value = p.cfg.type;
    const sm = p.cfg.scaleMode || (p.cfg.log ? "log" : "normal");
    const logBtn = $("#logBtn");
    logBtn.classList.toggle("on", sm !== "normal");
    logBtn.textContent = { normal: "Log", log: "Log", percent: "%", indexed: "100" }[sm] || "Log";
    logBtn.title = "Price scale mode: Normal → Log → % → Indexed 100 (Alt+L for Log)";
    $("#replayBtn").classList.toggle("on", !!p.replay);
    this.applyWorkspaceChrome();
  }

  applyWorkspaceChrome() {
    const locked = Boolean(this.settings.workspaceLocked);
    const zen = Boolean(this.settings.zenMode);
    const sideHidden = Boolean(this.settings.sideCollapsed);
    document.body.classList.toggle("workspace-locked", locked);
    document.body.classList.toggle("zen-mode", zen);
    document.body.classList.toggle("side-collapsed", sideHidden);
    const lockBtn = $("#lockWsBtn");
    if (lockBtn) {
      lockBtn.classList.toggle("on", locked);
      lockBtn.setAttribute("aria-pressed", String(locked));
    }
    const zenBtn = $("#zenBtn");
    if (zenBtn) {
      zenBtn.classList.toggle("on", zen);
      zenBtn.setAttribute("aria-pressed", String(zen));
    }
    const exitBtn = $("#zenExitBtn");
    if (exitBtn) exitBtn.hidden = !zen;
    const sideBtn = $("#sideToggleBtn");
    if (sideBtn) {
      sideBtn.classList.toggle("on", !sideHidden);
      sideBtn.setAttribute("aria-pressed", String(!sideHidden));
    }
  }

  toggleWorkspaceLock(force) {
    this.settings.workspaceLocked = typeof force === "boolean" ? force : !this.settings.workspaceLocked;
    this.applyWorkspaceChrome();
    this.panes.forEach((p) => p.drawings?.update());
    this.persist();
    this.toast(this.settings.workspaceLocked ? "Workspace locked (Alt+K)" : "Workspace unlocked (Alt+K)");
  }

  toggleZenMode(force) {
    this.settings.zenMode = typeof force === "boolean" ? force : !this.settings.zenMode;
    this.applyWorkspaceChrome();
    this.persist();
  }

  toggleSide(force) {
    this.settings.sideCollapsed = typeof force === "boolean" ? force : !this.settings.sideCollapsed;
    this.applyWorkspaceChrome();
    this.persist();
  }

  toggleBottom() {
    const bottomEl = $("#bottom");
    if (!bottomEl) return;
    bottomEl.classList.toggle("collapsed");
    if (!bottomEl.classList.contains("collapsed")) this.panels?.onActiveChange?.();
  }

  toggleHideDrawings(force) {
    this.settings.hideDrawings = typeof force === "boolean" ? force : !this.settings.hideDrawings;
    this.drawbar?.sync();
    this.panes.forEach((p) => p.drawings?.update());
    this.persist();
    this.toast(this.settings.hideDrawings ? "Drawings hidden (orders & alerts kept visible)" : "Drawings visible");
  }

  saveSymbolScale(pane) {
    if (!pane?.cfg?.symbol) return;
    this.state.symbolScales ||= {};
    this.state.symbolScales[pane.cfg.symbol] = {
      scaleMode: pane.cfg.scaleMode || (pane.cfg.log ? "log" : "normal"),
      invertScale: Boolean(pane.cfg.invertScale),
    };
  }

  stepTf(delta) {
    const cur = this.active?.cfg?.tf || "1D";
    const idx = TF_QUICK.indexOf(cur);
    const nextIdx = idx < 0
      ? (delta > 0 ? TF_QUICK.length - 1 : 0)
      : Math.max(0, Math.min(TF_QUICK.length - 1, idx + delta));
    if (TF_QUICK[nextIdx] !== cur) this.setTf(TF_QUICK[nextIdx]);
  }

  setTf(tf) {
    for (const pane of this.settings.syncInterval ? this.panes : [this.active]) {
      if (pane.cfg.tf === tf) continue;
      // Preserve active Replay timestamp OR inspected historical date across timeframe switches!
      const replayTime = pane.replay && pane.bars[pane.replay.index]
        ? pane.bars[pane.replay.index].time + parseTf(pane.cfg.tf).seconds
        : null;
      const anchorTime = !replayTime ? pane.currentAnchorTime?.() : null;
      delete pane.cfg.view;
      pane.cfg.tf = tf;
      pane.load({ anchorTime, resumeReplayAt: replayTime });
    }
    this.syncToolbar();
    this.persist();
  }

  setSymbol(sym, pane = this.active) {
    const targets = this.settings.syncSymbol ? this.panes : [pane];
    for (const p of targets) {
      delete p.cfg.proxyFor;
      delete p.cfg.view;
      if (!canChooseSpotMetalFeed(sym)) delete p.cfg.feedProvider;
      p.cfg.symbol = sym;
      p.cfg.compare = p.cfg.compare.filter((s) => s !== sym);
      const savedScale = this.state.symbolScales?.[sym];
      if (savedScale) {
        p.cfg.scaleMode = savedScale.scaleMode || "normal";
        p.cfg.log = p.cfg.scaleMode === "log";
        p.cfg.invertScale = Boolean(savedScale.invertScale);
      }
      p.load();
    }
    this.syncToolbar();
    this.persist();
  }

  openProxy(symbol, origin) {
    const count = this.panes.length;
    const next = Object.keys(LAYOUTS).sort((a, b) => LAYOUTS[a] - LAYOUTS[b])
      .find((layout) => LAYOUTS[layout] > count);
    if (!next) return this.toast("Free a chart pane before opening a proxy.");
    this.setLayout(next, false);
    const pane = this.panes[count];
    pane.cfg.symbol = symbol;
    delete pane.cfg.feedProvider;
    pane.cfg.tf = origin.cfg.tf;
    pane.cfg.proxyFor = origin.cfg.symbol;
    this.setActive(pane);
    pane.load();
    this.persist();
  }

  buildDrawbar() {
    this.drawbar = buildDrawingTools(this, $("#drawbar"));
    this.setTool("cursor");
  }

  setTool(tool) {
    const changed = this.tool !== tool;
    this.tool = tool;
    this.drawbar?.sync();
    for (const p of this.panes) {
      if (changed) p.cancelDrawing();
      p.setInteractive(tool === "cursor");
    }
    document.body.style.cursor = tool === "cursor" ? "" : "crosshair";
    if (changed && TOOL_BY_ID[tool]?.group) this.toast(toolHelp(TOOL_BY_ID[tool]));
  }

  // ---------- modals ----------
  modal(title, bodyHtml, { foot = "", wide = false } = {}) {
    this.onModalClose?.();
    this.onModalClose = null;
    const card = $("#modalCard");
    card.style.width = wide ? "min(780px, 96vw)" : "";
    card.innerHTML = `<div class="modal-head"><span>${esc(title)}</span><button data-close title="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div><div class="modal-body">${bodyHtml}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ""}`;
    $("#modal").classList.remove("hidden");
    card.querySelector("[data-close]").onclick = () => this.closeModal();
    $("#modal").onmousedown = (e) => {
      if (e.target.id === "modal") this.closeModal();
    };
    return card;
  }
  closeModal() {
    const onClose = this.onModalClose;
    this.onModalClose = null;
    $("#modal").classList.add("hidden");
    $("#modalCard").innerHTML = "";
    onClose?.();
  }

  openSymbolSearch(initial = "", onPick = null, title = "Symbol search") {
    const card = this.modal(
      title,
      `<input class="search-in" id="symQ" placeholder="BTC, AAPL, EURUSD, ^FTSE, VOD.L…" autocomplete="off" value="${esc(initial)}"><div class="list" id="symList"></div><div class="hint-text" style="margin-top:8px">Crypto: Binance (falls back to Coinbase and Kraken). US stocks and ETFs: Nasdaq. Forex: Kraken. Global indices, futures and non-US stocks use Yahoo symbols (YAHOO:^FTSE, YAHOO:GC=F) when Yahoo is reachable.</div>`,
    );
    const q = card.querySelector("#symQ"),
      list = card.querySelector("#symList");
    let sel = 0,
      results = [],
      timer;
    const pick = (sym) => {
      this.closeModal();
      if (onPick) onPick(sym);
      else this.setSymbol(sym);
    };
    const draw = () => {
      list.innerHTML =
        results
          .map(
            (r, i) =>
              `<div class="item ${i === sel ? "sel" : ""}" data-i="${i}"><span><b>${esc(ticker(r.symbol))}</b> <span class="muted">${esc(r.name || "")}</span></span><span class="meta">${esc(r.type || "")} · ${esc(r.exchange || "")}</span></div>`,
          )
          .join("") ||
        (q.value.trim()
          ? `<div class="item" data-raw="1"><span>Open <b>${esc(q.value.trim().toUpperCase())}</b></span><span class="meta">press Enter</span></div>`
          : "");
    };
    const run = async () => {
      const v = q.value.trim();
      if (!v) {
        results = [];
        draw();
        return;
      }
      try {
        results = await api.search(v);
      } catch {
        results = [];
      }
      if (q.value.trim() === v) {
        sel = 0;
        draw();
      }
    };
    q.oninput = () => {
      clearTimeout(timer);
      timer = setTimeout(run, 180);
    };
    q.onkeydown = (e) => {
      if (e.key === "ArrowDown") {
        sel = Math.min(sel + 1, results.length - 1);
        draw();
        e.preventDefault();
      }
      if (e.key === "ArrowUp") {
        sel = Math.max(sel - 1, 0);
        draw();
        e.preventDefault();
      }
      if (e.key === "Enter") pick(results[sel]?.symbol || q.value.trim());
    };
    list.onclick = (e) => {
      const it = e.target.closest(".item");
      if (!it) return;
      pick(
        it.dataset.raw ? q.value.trim() : results[Number(it.dataset.i)].symbol,
      );
    };
    q.focus();
    q.setSelectionRange(q.value.length, q.value.length);
    if (initial) run();
  }

  openIndicatorPicker() {
    const maxInd = this.limitedTest ? (this.limits?.maxIndicators || DEMO_LIMITS.maxIndicators) : MAX_INDICATORS_FULL;
    const card = this.modal(
      "Indicators",
      `<div class="ind-templates" data-templates style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:8px"></div>
      <input class="search-in" id="indQ" placeholder="Search ${INDICATORS.length} indicators…" autocomplete="off"><div class="list" id="indList"></div>`,
      {
        foot: `<span class="hint-text" style="margin-right:auto">Up to ${maxInd} indicators per chart. Save indicator stacks as reusable templates.</span><button class="btn" data-save-tpl>Save as template</button><button class="btn" data-new>New custom indicator</button>`,
      },
    );
    const tplBox = card.querySelector("[data-templates]");
    const loadTemplates = async () => {
      try {
        const list = await api.templates();
        if (!tplBox.isConnected) return;
        if (!list.length) {
          tplBox.innerHTML = '<span class="hint-text">No saved templates yet.</span>';
          return;
        }
        tplBox.innerHTML = `<span class="hint-text">Templates:</span>` + list.map((t) =>
          `<span style="display:inline-flex;align-items:center;gap:2px"><button type="button" class="btn small" data-apply-tpl="${esc(t.id)}" title="Apply ${esc(t.name)} (${t.indicators.length})">${esc(t.name)} (${t.indicators.length})</button><button type="button" class="btn small" data-del-tpl="${esc(t.id)}" title="Delete template" aria-label="Delete ${esc(t.name)}">×</button></span>`,
        ).join("");
        tplBox.onclick = async (e) => {
          const apply = e.target.closest("[data-apply-tpl]");
          if (apply) {
            const found = list.find((t) => t.id === apply.dataset.applyTpl);
            if (found && this.active) {
              const count = this.active.applyIndicatorTemplate(found.indicators);
              this.toast(`Applied template "${found.name}" (${count} indicators)`);
              this.closeModal();
            }
            return;
          }
          const del = e.target.closest("[data-del-tpl]");
          if (del) {
            await api.deleteTemplate(del.dataset.delTpl);
            loadTemplates();
          }
        };
      } catch { /* non-fatal */ }
    };
    loadTemplates();
    card.querySelector("[data-save-tpl]").onclick = async () => {
      const inds = this.active?.cfg?.indicators || [];
      if (!inds.length) return this.toast("Add at least one indicator to the chart first.", "err");
      const name = prompt("Template name:", `${ticker(this.active.cfg.symbol)} setup`);
      if (!name?.trim()) return;
      try {
        await api.saveTemplate(name.trim(), inds);
        this.toast(`Saved template "${name.trim()}"`);
        loadTemplates();
      } catch (e) {
        this.toast(e.message, "err");
      }
    };
    const q = card.querySelector("#indQ"),
      list = card.querySelector("#indList");
    const draw = () => {
      const term = q.value.trim().toLowerCase();
      const groups = {};
      for (const d of INDICATORS) {
        if (
          term &&
          !`${d.name} ${d.id} ${d.group}`.toLowerCase().includes(term)
        )
          continue;
        (groups[d.group || "Other"] ||= []).push(d);
      }
      list.innerHTML = Object.entries(groups)
        .sort(([g1], [g2]) => (g2 === "Quant (bonus)") - (g1 === "Quant (bonus)"))
        .map(
          ([g, ds]) =>
            `<div class="group ${g === "Quant (bonus)" ? "gold-text" : ""}">${esc(g)}</div>${ds.map((d) => `<div class="item" data-id="${esc(d.id)}"><span>${esc(d.name)}</span><span class="meta">${d.overlay ? "on price" : "own pane"}</span></div>`).join("")}`,
        )
        .join("");
    };
    q.oninput = draw;
    list.onclick = (e) => {
      const it = e.target.closest("[data-id]");
      if (!it) return;
      const uid = this.active.addIndicator(it.dataset.id);
      if (!uid) return;
      const anchor = (BY_ID[it.dataset.id].inputs || []).find((i) => i.type === "time");
      if (anchor) {
        this.closeModal();
        this.pickAnchor(this.active, uid, anchor.key);
      } else this.toast(`Added ${BY_ID[it.dataset.id].name}`);
    };
    card.querySelector("[data-new]").onclick = () => {
      if (this.limitedTest) return this.toast("Custom script indicators are included in the Full Desktop version.");
      this.closeModal();
      this.panels.showBottom("editor");
    };
    draw();
    q.focus();
  }

  /** Wait for a click on the chart and anchor indicator `uid` there (Anchored VWAP). Escape keeps the current anchor. */
  pickAnchor(pane, uid, key) {
    this.pendingAnchor = { pane, uid, key };
    this.setTool("anchor-pick");
    this.toast("Click the bar to anchor it to.");
  }

  openIndicatorSettings(pane, ind) {
    const def = BY_ID[ind.id];
    const fields = (def.inputs || [])
      .map((i) => {
        const v = ind.params?.[i.key] ?? i.default;
        if (i.type === "source") {
          // Indicators on indicators: any output of another indicator on this chart can be the source.
          const others = pane.cfg.indicators
            .filter((x) => x.uid !== ind.uid && !String(x.params?.source || "").includes(ind.uid) && BY_ID[x.id]?.outputs.length)
            .flatMap((x) => BY_ID[x.id].outputs.map((o) => [`ind:${x.uid}:${o.key}`, `${(/\(([^)]+)\)$/.exec(BY_ID[x.id].name)?.[1].split(" / ")[0] || BY_ID[x.id].name)} ${pane.indicatorParamsLabel(x)}: ${o.label}`]));
          const price = ["close", "open", "high", "low", "hl2", "hlc3", "ohlc4", "hlcc4"].map((s) => `<option ${s === v ? "selected" : ""}>${s}</option>`).join("");
          const inds = others.map(([val, label]) => `<option value="${esc(val)}" ${val === v ? "selected" : ""}>${esc(label)}</option>`).join("");
          return `<label class="field">${esc(i.label)}<select data-k="${i.key}"><optgroup label="Price">${price}</optgroup>${inds ? `<optgroup label="Another indicator">${inds}</optgroup>` : ""}</select></label>`;
        }
        if (i.type === "select")
          return `<label class="field">${esc(i.label)}<select data-k="${i.key}">${i.options.map((s) => `<option ${s === v ? "selected" : ""}>${s}</option>`).join("")}</select></label>`;
        if (i.type === "time") {
          const local = v ? new Date((v - new Date(v * 1000).getTimezoneOffset() * 60) * 1000).toISOString().slice(0, 16) : "";
          return `<label class="field">${esc(i.label)}<input data-k="${i.key}" data-type="time" type="datetime-local" value="${local}"><button class="btn small" type="button" data-pick="${i.key}">Pick on chart</button></label>`;
        }
        return `<label class="field">${esc(i.label)}<input data-k="${i.key}" data-type="${i.type}" type="number" step="${i.type === "int" ? 1 : "any"}" ${i.min != null ? `min="${i.min}"` : ""} ${i.max != null ? `max="${i.max}"` : ""} value="${v}"></label>`;
      })
      .join("");
    const colors = def.outputs
      .map(
        (o) =>
          `<label class="field">${esc(o.label)}<input data-c="${o.key}" type="color" value="${(ind.colors?.[o.key] || o.color).slice(0, 7)}"></label>`,
      )
      .join("");
    const timeframe = def.chartTimeframeOnly ? "" : `<label class="field">Timeframe<select data-tf>${["", "5m", "15m", "1h", "4h", "1D", "1W", "1M"].map((t) => `<option value="${t}" ${(ind.tf || "") === t ? "selected" : ""}>${t || `Same as chart (${pane.cfg.tf})`}</option>`).join("")}</select></label>`;
    const scalePick = def.overlay ? `<label class="field">Price scale<select data-scale><option value="right" ${(ind.scale || "right") === "right" ? "selected" : ""}>Right (shared)</option><option value="left" ${ind.scale === "left" ? "selected" : ""}>Left (independent)</option></select></label>` : "";
    const hint = def.chartTimeframeOnly
      ? "Uses closed candles on the chart timeframe. Impulses take priority over corrections. Within each type, the newest completion wins when counts overlap."
      : "A higher timeframe shows its value once each of its bars has closed, so history never peeks ahead.";
    const card = this.modal(
      def.name,
      `<div class="form-grid">${fields || '<span class="hint-text">No inputs.</span>'}${timeframe}${scalePick}</div><p class="hint-text">${hint}</p>${colors ? `<h4>Colours</h4><div class="form-grid">${colors}</div>` : ""}`,
      {
        foot: '<button class="btn" data-reset>Defaults</button><button class="btn primary" data-ok>Apply</button>',
      },
    );
    card.querySelector("[data-ok]").onclick = () => {
      if ([...card.querySelectorAll("input[type=number]")].some((el) => !el.reportValidity())) return;
      ind.params = {};
      card.querySelectorAll("[data-k]").forEach((el) => {
        ind.params[el.dataset.k] =
          el.dataset.type === "time"
            ? el.value
              ? Math.floor(new Date(el.value).getTime() / 1000)
              : 0
            : el.dataset.type
              ? Number(el.value)
              : el.value;
      });
      ind.colors = {};
      card.querySelectorAll("[data-c]").forEach((el) => {
        ind.colors[el.dataset.c] = el.value;
      });
      ind.tf = card.querySelector("[data-tf]")?.value || undefined;
      const sc = card.querySelector("[data-scale]")?.value;
      if (sc === "left") ind.scale = "left";
      else delete ind.scale;
      this.closeModal();
      pane.render(false);
      this.persist();
    };
    card.querySelectorAll("[data-pick]").forEach((b) => {
      b.onclick = () => {
        this.closeModal();
        this.pickAnchor(pane, ind.uid, b.dataset.pick);
      };
    });
    card.querySelector("[data-reset]").onclick = () => {
      ind.params = {};
      ind.colors = {};
      this.closeModal();
      pane.render(false);
      this.persist();
    };
  }

  openSettings() {
    const s = this.settings;
    const look = { ...LOOK_DEFAULTS, ...s.look };
    const card = this.modal(
      "Settings",
      `<div class="form-grid">
      <label class="field">Bars to load per chart<input id="sBars" type="number" min="200" max="${MAX_BARS}" step="100" value="${s.bars}"></label>
      <label class="field">Time axis<select id="sUtc"><option value="0" ${!s.utc && !s.timeZone ? "selected" : ""}>My local time</option><option value="1" ${s.utc ? "selected" : ""}>UTC</option><option value="Asia/Colombo" ${s.timeZone === "Asia/Colombo" ? "selected" : ""}>Asia/Colombo</option></select></label>
      <label class="field">Volume on the price chart<select id="sVol"><option value="1" ${s.volume ? "selected" : ""}>Show</option><option value="0" ${!s.volume ? "selected" : ""}>Hide</option></select></label>
      <label class="field">After placing a drawing<select id="sStay"><option value="0" ${!s.stayInDrawMode ? "selected" : ""}>Back to cursor</option><option value="1" ${s.stayInDrawMode ? "selected" : ""}>Keep the tool</option></select></label>
      <label class="field">Crosshair across charts<select id="sSync"><option value="0" ${!s.syncCrosshair ? "selected" : ""}>Independent</option><option value="1" ${s.syncCrosshair ? "selected" : ""}>Synced</option></select></label>
      <label class="field">Session breaks<select id="sBreaks"><option value="off" ${(s.sessionBreaks || "off") === "off" ? "selected" : ""}>Off</option><option value="daily" ${s.sessionBreaks === "daily" ? "selected" : ""}>Daily open</option><option value="sessions" ${s.sessionBreaks === "sessions" ? "selected" : ""}>FX / Gold sessions (Asia · London · NY)</option></select></label>
      <label class="field">US stock extended hours<select id="sEth"><option value="0" ${!s.extendedHours ? "selected" : ""}>Regular hours only</option><option value="1" ${s.extendedHours ? "selected" : ""}>Include pre/post-market</option></select></label>
      <label class="field">Live Bid / Ask lines<select id="sBidAsk"><option value="0" ${!s.showBidAsk ? "selected" : ""}>Hide</option><option value="1" ${s.showBidAsk ? "selected" : ""}>Show when streamed</option></select></label>
    </div><h4>Chart look</h4><div class="form-grid">
      <label class="field">Up candles<input id="lUp" type="color" value="${look.up || "#089981"}"></label>
      <label class="field">Down candles<input id="lDown" type="color" value="${look.down || "#f23645"}"></label>
      <label class="field">Background<select id="lBgOn"><option value="0" ${!look.bg ? "selected" : ""}>Follow the theme</option><option value="1" ${look.bg ? "selected" : ""}>My colour</option></select></label>
      <label class="field">Background colour<input id="lBg" type="color" value="${look.bg || "#131722"}"></label>
      <label class="field">Grid lines<select id="lGrid">${[["both", "Both"], ["vert", "Vertical only"], ["horz", "Horizontal only"], ["none", "None"]].map(([v, t]) => `<option value="${v}" ${look.grid === v ? "selected" : ""}>${t}</option>`).join("")}</select></label>
      <label class="field">Candle borders<select id="lBorders"><option value="0" ${!look.borders ? "selected" : ""}>Hide</option><option value="1" ${look.borders ? "selected" : ""}>Show</option></select></label>
      <label class="field">Wicks<select id="lWicks"><option value="1" ${look.wicks ? "selected" : ""}>Show</option><option value="0" ${!look.wicks ? "selected" : ""}>Hide</option></select></label>
      <label class="field">Last price line<select id="lLine"><option value="1" ${look.priceLine ? "selected" : ""}>Show</option><option value="0" ${!look.priceLine ? "selected" : ""}>Hide</option></select></label>
    </div><p class="hint-text">Everything you save lives in the <code>data</code> folder next to the app, on your machine.</p>`,
      { foot: '<button class="btn" data-sources>Data Sources</button><button class="btn" data-hotkeys>Hotkeys</button><button class="btn" data-goto>Go to Date</button><button class="btn" data-invert>Invert Scale</button><button class="btn" data-reset>Default look</button><button class="btn primary" data-ok>Save</button>' },
    );
    card.querySelector("[data-sources]").onclick = () => openDataSources(this);
    card.querySelector("[data-hotkeys]").onclick = () => this.openHotkeys();
    card.querySelector("[data-goto]").onclick = () => this.openGoToDate();
    card.querySelector("[data-invert]").onclick = () => {
      this.closeModal();
      const inv = this.active?.toggleInvertScale();
      this.saveSymbolScale(this.active);
      this.persist();
      this.toast(inv ? "Inverted price scale (Alt+I)" : "Normal price scale (Alt+I)");
    };
    card.querySelector("[data-reset]").onclick = () => {
      delete s.look;
      this.closeModal();
      this.persist();
      this.panes.forEach((p) => { p.applyTheme(); p.load({ keepView: true }); });
    };
    card.querySelector("[data-ok]").onclick = () => {
      const lookChanged = (v, def) => (v.toLowerCase() === def ? "" : v);
      s.look = {
        up: lookChanged($("#lUp").value, "#089981"),
        down: lookChanged($("#lDown").value, "#f23645"),
        bg: $("#lBgOn").value === "1" ? $("#lBg").value : "",
        grid: $("#lGrid").value,
        borders: $("#lBorders").value === "1",
        wicks: $("#lWicks").value === "1",
        priceLine: $("#lLine").value === "1",
      };
      Object.assign(s, {
        bars: Math.max(200, Math.min(MAX_BARS, Number($("#sBars").value) || 3000)),
        utc: $("#sUtc").value === "1",
        timeZone: $("#sUtc").value === "Asia/Colombo" ? "Asia/Colombo" : "",
        volume: $("#sVol").value === "1",
        stayInDrawMode: $("#sStay").value === "1",
        syncCrosshair: $("#sSync").value === "1",
        sessionBreaks: $("#sBreaks").value,
        extendedHours: $("#sEth").value === "1",
        showBidAsk: $("#sBidAsk").value === "1",
      });
      this.closeModal();
      this.persist();
      this.panes.forEach((p) => { p.applyTheme(); p.load({ keepView: true }); });
    };
  }

  openHotkeys() {
    const draft = resolveHotkeys(this.settings.hotkeys);
    let capturing = null;
    const renderBody = () => {
      const groups = ["Workspace", "Chart", "Replay"];
      return `<p class="hint-text" style="margin-top:0">Click any shortcut button, then press your preferred key combination. Press Escape to cancel capture.</p>` +
        groups.map((g) => `<h4>${g}</h4><div class="hotkey-list">${HOTKEY_META.filter((m) => m.group === g).map((m) =>
          `<div class="hotkey-row"><span>${esc(m.label)}</span><button type="button" class="btn small hotkey-btn" data-hk="${m.id}">${esc(displayCombo(draft[m.id]))}</button></div>`
        ).join("")}</div>`).join("");
    };
    const card = this.modal("Keyboard Shortcuts", `<div id="hkRoot">${renderBody()}</div>`, {
      foot: '<button type="button" class="btn" data-hk-reset>Reset Defaults</button><button type="button" class="btn primary" data-hk-save>Save</button>',
    });
    const root = card.querySelector("#hkRoot");
    const onCaptureKey = (e) => {
      if (!capturing) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        capturing = null;
        root.innerHTML = renderBody();
        return;
      }
      const combo = eventToCombo(e);
      if (!combo) return;
      draft[capturing] = combo;
      capturing = null;
      root.innerHTML = renderBody();
    };
    window.addEventListener("keydown", onCaptureKey, true);
    this.onModalClose = () => window.removeEventListener("keydown", onCaptureKey, true);
    root.onclick = (e) => {
      const btn = e.target.closest("[data-hk]");
      if (!btn) return;
      capturing = btn.dataset.hk;
      root.querySelectorAll("[data-hk]").forEach((b) => b.classList.remove("primary"));
      btn.classList.add("primary");
      btn.textContent = "Press keys…";
    };
    card.querySelector("[data-hk-reset]").onclick = () => {
      Object.assign(draft, DEFAULT_HOTKEYS);
      capturing = null;
      root.innerHTML = renderBody();
    };
    card.querySelector("[data-hk-save]").onclick = () => {
      this.settings.hotkeys = { ...draft };
      this.closeModal();
      this.persist();
      this.toast("Keyboard shortcuts updated.");
    };
  }

  openGoToDate() {
    if (!this.active?.shown?.length) return this.toast("Load a chart before jumping to a date.", "err");
    const last = this.active.shown.at(-1).time;
    const localIso = new Date((last - new Date(last * 1000).getTimezoneOffset() * 60) * 1000).toISOString().slice(0, 16);
    const card = this.modal(
      "Go to Date",
      `<form id="goto-date-form"><label class="field">Date &amp; time<input name="target" type="datetime-local" required value="${localIso}"></label>
      <p class="hint-text">Jumps to the nearest loaded bar on the active chart (shortcut: Alt+G).</p></form>`,
      { foot: '<button type="submit" form="goto-date-form" class="btn primary">Jump</button>' },
    );
    const form = card.querySelector("form");
    form.elements.target.focus();
    form.onsubmit = (e) => {
      e.preventDefault();
      const sec = Math.floor(new Date(form.elements.target.value).getTime() / 1000);
      if (!Number.isFinite(sec)) return;
      this.closeModal();
      this.active.goToDate(sec);
    };
  }

  syncCrosshair(src, p) {
    const utc = src.timeOfLogical(p.logical);
    for (const pane of this.panes) {
      if (pane === src || !pane.shown.length) continue;
      const l = pane.logicalOf(utc);
      const i = Math.max(0, Math.min(pane.shown.length - 1, Math.round(l)));
      const b = pane.shown[i];
      if (b) pane.chart.setCrosshairPosition(b.close, pane.times[i], pane.main);
    }
  }

  openPreviewLimitsModal() {
    const l = this.limits || DEMO_LIMITS;
    this.modal(
      "Meno Charts · Demo Edition",
      `<p style="margin-top:0">You are using the Demo Edition of <b>Meno Charts</b>. Upgrade to the Full Desktop installer for unlimited history, 16-pane layouts, and full strategy/backtest tools.</p>
      <div class="card" style="margin:8px 0">
        <div><b>Chart panes:</b> Up to ${l.maxPanes} panes (Full Desktop: <b>16 panes</b>)</div>
        <div><b>Indicators per chart:</b> Up to ${l.maxIndicators} (Full Desktop: <b>${MAX_INDICATORS_FULL} per chart</b>)</div>
        <div><b>History depth:</b> Up to ${l.maxBars} bars (Full Desktop: <b>50,000+ SQLite</b>)</div>
        <div><b>Strategy Backtester, Screener, Custom Scripts &amp; CSV Export:</b> Disabled in Demo (Included in Full Desktop)</div>
        <div><b>Included in Demo:</b> Live feeds, XAU/USD multi-source + Pro Position sizing, All 75 Drawing tools, Magnet, CVD, DOM, Bar Replay</div>
        ${l.expiresAt ? `<div style="margin-top:6px;color:var(--gold)"><b>Demo expires:</b> ${esc(l.expiresAt)}</div>` : ""}
      </div>`,
      { foot: '<button type="button" class="btn primary" data-close-preview>Got it</button>' },
    ).querySelector("[data-close-preview]")?.addEventListener("click", () => this.closeModal());
  }

  exportCsv() {
    if (this.limitedTest && this.limits?.allowCsvExport === false) {
      return this.toast("CSV export is included in the Full Desktop version.");
    }
    const p = this.active;
    const extra = {};
    for (const ind of p.cfg.indicators) {
      const def = BY_ID[ind.id];
      const res = p.indResults[ind.uid] || {};
      for (const o of def?.outputs || [])
        if (Array.isArray(res[o.key])) extra[`${ind.id}_${o.key}`] = res[o.key];
    }
    const f = {
      time: "unix+iso",
      pattern: "YYYY-MM-DD HH:mm:ss",
      utc: true,
      delimiter: ",",
      decimals: null,
      decimalComma: false,
      header: true,
      off: [],
      ...this.settings.csv,
    };
    const cols = ["open", "high", "low", "close", "volume", ...Object.keys(extra)];
    const opt = (v, label, cur) =>
      `<option value="${esc(v)}" ${String(cur) === v ? "selected" : ""}>${esc(label)}</option>`;
    const card = this.modal(
      "Export chart data (CSV)",
      `<div class="form-grid">
      <label class="field">Time<select id="cTime">${opt("unix+iso", "Unix seconds and ISO", f.time)}${opt("unix", "Unix seconds", f.time)}${opt("unixms", "Unix milliseconds", f.time)}${opt("iso", "ISO (2026-11-24T14:30:00Z)", f.time)}${opt("custom", "My own pattern", f.time)}</select></label>
      <label class="field">Pattern<input id="cPat" value="${esc(f.pattern)}" placeholder="DD/MM/YYYY HH:mm"></label>
      <label class="field">Pattern time zone<select id="cUtc">${opt("1", "UTC", f.utc ? "1" : "0")}${opt("0", "My local time", f.utc ? "1" : "0")}</select></label>
      <label class="field">Separator<select id="cDelim">${opt(",", "Comma ,", f.delimiter)}${opt(";", "Semicolon ;", f.delimiter)}${opt("\t", "Tab", f.delimiter)}${opt("|", "Pipe |", f.delimiter)}</select></label>
      <label class="field">Decimals<input id="cDec" type="number" min="0" max="12" value="${f.decimals ?? ""}" placeholder="As is"></label>
      <label class="field">Decimal mark<select id="cComma">${opt("0", "Point 1234.5", f.decimalComma ? "1" : "0")}${opt("1", "Comma 1234,5", f.decimalComma ? "1" : "0")}</select></label>
      <label class="field">Header row<select id="cHead">${opt("1", "Yes", f.header ? "1" : "0")}${opt("0", "No", f.header ? "1" : "0")}</select></label>
    </div><h4>Columns</h4><div class="row-flex" style="flex-wrap:wrap;gap:6px 16px">${cols.map((k) => `<label class="hint-text"><input type="checkbox" data-col="${esc(k)}" ${f.off.includes(k) ? "" : "checked"}> ${esc(k)}</label>`).join("")}</div>
    <p class="hint-text">Pattern tokens: YYYY YY MM DD HH mm ss. Put the separator inside the pattern (YYYY.MM.DD,HH:mm) to get separate date and time columns, the way MetaTrader writes them. Your choices are remembered.</p>`,
      { foot: '<button class="btn" data-reset>Defaults</button><button class="btn primary" data-ok>Download</button>' },
    );
    card.querySelector("[data-reset]").onclick = () => {
      delete this.settings.csv;
      this.persist();
      this.closeModal();
      this.exportCsv();
    };
    card.querySelector("[data-ok]").onclick = () => {
      const dec = $("#cDec").value;
      const off = [...card.querySelectorAll("[data-col]")].filter((el) => !el.checked).map((el) => el.dataset.col);
      this.settings.csv = {
        time: $("#cTime").value,
        pattern: $("#cPat").value || "YYYY-MM-DD HH:mm:ss",
        utc: $("#cUtc").value === "1",
        delimiter: $("#cDelim").value,
        decimals: dec === "" ? null : Math.max(0, Math.min(12, Number(dec))),
        decimalComma: $("#cComma").value === "1",
        header: $("#cHead").value === "1",
        off,
      };
      this.persist();
      const ext = this.settings.csv.delimiter === "\t" ? "tsv" : "csv";
      download(
        `${ticker(p.cfg.symbol)}-${p.cfg.tf}.${ext}`,
        toCsv(p.shown, extra, { ...this.settings.csv, columns: cols.filter((k) => !off.includes(k)) }),
      );
      this.closeModal();
    };
  }

  // ---------- keys ----------
  bindKeys() {
    const shortcuts = new Map(TOOLS.filter((t) => t.shortcut).map((t) => [t.shortcut.toLowerCase(), t.id]));
    document.addEventListener("keydown", (e) => {
      const typing = (e.target?.closest?.("input, textarea, select, [contenteditable]:not([contenteditable=false])") ||
        document.activeElement?.isContentEditable);
      const modalOpen = !$("#modal").classList.contains("hidden");
      if (e.key === "Escape") {
        this.closeTopPopovers?.();
        if (modalOpen) return this.closeModal();
        if (this.drawbar?.close()) return;
        if (this.tool !== "cursor") return this.setTool("cursor");
        if (!typing) this.active?.selectDrawing(null);
        return;
      }
      if (typing || modalOpen) return;
      const key = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && !e.altKey && ["z", "y"].includes(key)) {
        if (this.undoDrawings(key === "y" || e.shiftKey ? "redo" : "undo")) e.preventDefault();
        return;
      }
      if (e.metaKey || e.ctrlKey) return;
      const customAction = matchHotkey(e, this.settings.hotkeys);
      if (customAction) {
        e.preventDefault();
        if (customAction === "zenMode") this.toggleZenMode();
        else if (customAction === "toggleSide") this.toggleSide();
        else if (customAction === "toggleBottom") this.toggleBottom();
        else if (customAction === "toggleDrawings") this.toggleHideDrawings();
        else if (customAction === "lockWorkspace") this.toggleWorkspaceLock();
        else if (customAction === "tfPrev") this.stepTf(-1);
        else if (customAction === "tfNext") this.stepTf(1);
        else if (customAction === "invertScale") {
          const inv = this.active?.toggleInvertScale();
          this.saveSymbolScale(this.active);
          this.persist();
          this.toast(inv ? "Inverted price scale" : "Normal price scale");
        } else if (customAction === "logScale") {
          const cur = this.active.cfg.scaleMode || (this.active.cfg.log ? "log" : "normal");
          const next = cur === "log" ? "normal" : "log";
          this.active.cfg.scaleMode = next;
          this.active.cfg.log = next === "log";
          this.saveSymbolScale(this.active);
          this.active.render(false);
          this.syncToolbar();
          this.persist();
          this.toast(next === "log" ? "Logarithmic scale" : "Normal scale");
        } else if (customAction === "goToDate") this.openGoToDate();
        else if (customAction === "replayStepBack") this.active?.replayStep?.(-1);
        else if (customAction === "replayStepFwd") this.active?.replayStep?.(1);
        else if (customAction === "replayToggle") this.active?.toggleReplay?.();
        return;
      }
      if (e.altKey) {
        const pane = paneShortcut(e, this.panes.length);
        if (pane >= 0) {
          e.preventDefault();
          this.setActive(this.panes[pane]);
          return;
        }
        const id = shortcuts.get(`alt+${e.shiftKey ? "shift+" : ""}${e.key.toLowerCase()}`);
        if (id) {
          e.preventDefault();
          this.drawbar?.close();
          this.setTool(id);
        }
        return;
      }
      if (e.key === "Enter" && this.active?.finishPath()) {
        e.preventDefault();
        return;
      }
      if (
        (e.key === "Delete" || e.key === "Backspace") &&
        this.active?.deleteSelectedDrawing()
      ) {
        e.preventDefault();
        return;
      }
      if (/^[a-z0-9^]$/i.test(e.key)) {
        e.preventDefault();
        this.openSymbolSearch(e.key.toUpperCase());
      }
    });
  }

  // A drawn line as an alert condition: trend lines and rays are checked at the line's price on
  // each bar, on the server, so they fire with this tab closed.
  lineOperandFor(d) {
    const [a, b] = d.points;
    const line = (extend, label) => ({ kind: "line", label, line: { t1: a.time, p1: a.price, t2: b.time, p2: b.price, extend } });
    switch (d.type) {
      case "hline": return { kind: "value", v: Number(a.price.toPrecision(8)) };
      case "hray": return { kind: "line", label: "Horizontal ray", line: { t1: a.time, p1: a.price, t2: a.time + 1, p2: a.price, extend: "right" } };
      case "trend": return line("none", "Trend line (between its two points)");
      case "info":
      case "angle":
      case "arrow": return line("none", TOOL_BY_ID[d.type].label);
      case "ray": return line("right", "Ray");
      case "extended": return line("both", "Extended line");
      case "channel": return line("none", "Channel's first line");
      default: return null;
    }
  }

  alertOnSelectedDrawing() {
    const d = this.active?.drawings.selected;
    if (!d) return this.toast("Click a line on the chart first to select it.");
    const right = this.lineOperandFor(d);
    if (!right) return this.toast("Alerts work on trend lines, rays, extended and horizontal lines.");
    this.panels.openAlertDialog({ rules: [{ left: { kind: "price", field: "close" }, op: "crosses", right }] });
  }

  // ---------- replay across charts & replay journal ----------
  activeReplaySession() {
    const list = this.state.replaySessions || [];
    if (!list.length) return null;
    return list.find((s) => s.id === this.state.activeReplaySessionId) || list[0];
  }
  ensureReplaySession() {
    this.state.replaySessions ||= [];
    let s = this.activeReplaySession();
    if (!s) {
      const sym = this.active?.cfg?.symbol || "FX:XAUUSD";
      const tf = this.active?.cfg?.tf || "15m";
      s = createReplaySession({ name: `${ticker(sym)} ${tf} Practice`, symbol: sym, tf });
      this.state.replaySessions.unshift(s);
      this.state.activeReplaySessionId = s.id;
      this.persist();
    }
    return s;
  }
  syncReplayFrom(pane, bar) {
    if (!bar) return;
    const end = bar.time + parseTf(pane.cfg.tf).seconds;
    for (const p of this.panes) if (p !== pane && p.bars.length && !(p.replay && !p.replay.follower)) p.replayTo(end);
  }
  onReplayStart(pane) {
    if (this.settings.syncReplay && !pane.replay?.follower) this.syncReplayFrom(pane, pane.bars[pane.replay.index]);
    pane.syncReplayPriceLines?.();
    this.syncToolbar();
    this.panels?.onReplayChange?.();
  }
  onReplayBar(pane, bar) {
    if (this.settings.syncReplay && !pane.replay?.follower) this.syncReplayFrom(pane, bar);
    const session = this.activeReplaySession();
    if (session && bar) {
      const events = evaluateReplayBar(session, bar, pane.cfg.symbol);
      if (events.length) {
        for (const ev of events) {
          if (ev.type === "filled") this.toast(`Replay ${ev.pos.side.toUpperCase()} filled @ ${pane.formatPrice(ev.pos.entry)}`);
          if (ev.type === "closed") {
            const sign = ev.trade.pnl >= 0 ? "+" : "";
            this.toast(`Replay ${ev.trade.reason}: ${sign}$${ev.trade.pnl.toFixed(0)} (${sign}${ev.trade.rMultiple.toFixed(2)}R)`);
          }
        }
        this.persist();
      }
      pane.syncReplayPriceLines?.();
    }
    this.panels?.onReplayBar?.(pane, bar);
  }
  onReplayStop(pane, { keepSelf = false } = {}) {
    for (const p of this.panes) if (p !== pane && p.replay?.follower) p.stopReplay();
    if (!keepSelf) pane.clearReplayPriceLines?.();
    this.syncToolbar();
    this.panels?.onReplayChange?.();
  }

  // ---------- prices, alerts, status ----------
  onPrice(symbol, price) {
    this.prices[symbol] = price;
    for (const fn of this.priceListeners) fn(symbol, price);
  }

  listenAlerts() {
    if (this.demoMode || this.limitedTest || typeof EventSource === "undefined") return;
    const es = new EventSource("/api/events");
    es.addEventListener("state", () => this.refreshState());
    let opened = false; // after a lost connection, something may have changed without us hearing of it
    es.addEventListener("open", () => { if (opened) this.refreshState(); opened = true; });
    es.addEventListener("alert", (m) => {
      const e = JSON.parse(m.data);
      this.toastAlert("Alert", e.text, 12000);
      this.beep();
      if ("Notification" in window && Notification.permission === "granted")
        new Notification("Meno Charts alert", { body: e.text });
      this.panels?.onAlertFired?.(e);
    });
  }

  beep() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const o = ctx.createOscillator(),
        g = ctx.createGain();
      o.connect(g);
      g.connect(ctx.destination);
      o.frequency.value = 880;
      g.gain.value = 0.08;
      o.start();
      o.stop(ctx.currentTime + 0.25);
    } catch {
      /* no audio */
    }
  }

  async checkHealth() {
    try {
      const h = await api.get("/api/health");
      const failing = Object.entries(h.providers || {})
        .filter(([, v]) => !v.ok)
        .map(([k]) => k);
      this.setStatus(
        failing.length ? "warn" : "ok",
        failing.length
          ? `Some sources are failing (${failing.join(", ")}); fallbacks are in use.`
          : "All data sources responding",
      );
    } catch {
      this.setStatus(
        "bad",
        "The local server is not responding. Is it still running?",
      );
    }
  }
  setStatus(level, title) {
    const el = $("#status");
    el.className = `status ${level}`;
    if (title) el.title = title;
  }

  toast(text, kind = "", ms = 3500) {
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.textContent = String(text ?? "");
    $("#toasts").appendChild(el);
    setTimeout(() => el.remove(), ms);
  }

  toastAlert(title, body, ms = 12000) {
    const el = document.createElement("div");
    el.className = "toast alert";
    const b = document.createElement("strong");
    b.textContent = String(title ?? "Alert");
    const br = document.createElement("br");
    const span = document.createElement("span");
    span.textContent = String(body ?? "");
    el.append(b, br, span);
    $("#toasts").appendChild(el);
    setTimeout(() => el.remove(), ms);
  }
}

if (typeof document !== "undefined") {
  const app = new App();
  window.app = app;
  app.init().catch((e) => {
    console.error(e);
    document.body.insertAdjacentHTML(
      "beforeend",
      `<div class="toast err" style="position:fixed;left:20px;bottom:20px">Startup failed: ${esc(e.message)}</div>`,
    );
  });
}
