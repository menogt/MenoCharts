// One chart: candles + volume + any number of indicators, drawings, compare symbols, replay and live data.
import { api, fmtPrice, fmtPct, esc, ticker, exchange, safeColor } from "./api.js";
import { BY_ID, compute, periodKey } from "../lib/indicators.js";
import {
  parseTf,
  isIntraday,
  heikinAshi,
  renko,
  lineBreak,
  rangeBars,
  kagi,
  pointFigure,
} from "../lib/series.js";
import { DrawingLayer, TOOL_BY_ID, constrain45, snapToOHLC, applyMagnetSnap } from "./drawings.js";
import { barBounds, capturePattern } from "./drawing-geometry.js";
import { editDrawing, mountDrawingToolbar } from "./drawing-ui.js";
import { VolumeProfile, SessionVolumeProfile, RangeVolumeProfile } from "./volume-profile.js";
import { SessionBreaksPrimitive } from "./session-breaks.js";
import { chartLook } from "../lib/look.js";
import { openDataSources } from "./data-sources.js";
import { stream } from "./stream.js";
import { enforceLockedRr } from "../lib/position-math.js";
import { findNextSessionBar } from "../lib/replay-journal.js";
import { insideOf, moveTimes, parseClockTag } from "../lib/broker-clock.js";
import { datasetKey, reconcileFeed, feedStatus, instrumentType, instrumentLabels, formatCandleTime, marketClosed, marketSession, sessionTypeForSymbol, isStockPricePreview, mergeCandles, ROUTES, canChooseSpotMetalFeed } from "../lib/feed-identity.js";
import { DEMO_LOCKED, DEMO_LIMITS, MAX_INDICATORS_FULL } from "./edition.js";
import { mountChartWatermark } from "./brand-ui.js";

const LW = window.LightweightCharts;

export const CHART_TYPES = [
  ["candles", "Candles"],
  ["hollow", "Hollow candles"],
  ["bars", "Bars"],
  ["heikin", "Heikin Ashi"],
  ["line", "Line"],
  ["linemarkers", "Line with markers"],
  ["step", "Step line"],
  ["area", "Area"],
  ["baseline", "Baseline"],
  ["columns", "Columns"],
  ["renko", "Renko"],
  ["linebreak", "Line break"],
  ["range", "Range bars"],
  ["kagi", "Kagi"],
  ["pnf", "Point & figure"],
];
// Chart types built from price alone, with no meaningful volume per bar.
const PRICE_ONLY = ["renko", "linebreak", "kagi", "pnf"];

const ICON = {
  gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/></svg>',
  eye: '<svg viewBox="0 0 24 24"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};
const css = (name) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();
let uidSeq = 0;
export const newUid = () =>
  `i${Date.now().toString(36)}${(uidSeq++).toString(36)}`;

// A chart line can't skip a blank point: it joins the neighbours. A segment takes the colour of
// the point it starts from, so hiding a gap means making the point before it transparent and
// parking the gap's points (invisibly) at the next real value.
const CLEAR = "rgba(0,0,0,0)";
function lineData(vals, breaks, timeAt, n) {
  const out = [];
  const next = new Array(vals.length);
  let nv = NaN;
  for (let i = vals.length - 1; i >= 0; i--) { if (Number.isFinite(vals[i])) nv = vals[i]; next[i] = nv; }
  let started = false;
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i], time = timeAt(i);
    if (!Number.isFinite(v)) {
      if (i >= n) continue;
      out.push(started && Number.isFinite(next[i]) ? { time, value: next[i], color: CLEAR } : { time });
      continue;
    }
    started = true;
    const gapAhead = i + 1 < vals.length && (!Number.isFinite(vals[i + 1]) || breaks?.[i + 1]);
    out.push(gapAhead ? { time, value: v, color: CLEAR } : { time, value: v });
  }
  return out;
}
function histData(vals, colors, timeAt, n) {
  const out = [];
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i];
    if (i >= n && !Number.isFinite(v)) continue;
    if (!Number.isFinite(v)) out.push({ time: timeAt(i) });
    else out.push(colors ? { time: timeAt(i), value: v, color: colors[i] } : { time: timeAt(i), value: v });
  }
  return out;
}

// Higher-timeframe values onto chart bars. A chart bar sees a higher-timeframe bar only once that
// bar has finished, except inside the newest one, where it shows the still-forming value in real time.
function mapToChart(res, hb, htf, cb, ctf) {
  const hSec = parseTf(htf).seconds, cSec = parseTf(ctf).seconds;
  const end = (j) => (j + 1 < hb.length ? hb[j + 1].time : hb[j].time + hSec);
  const idx = new Array(cb.length).fill(-1);
  let j = -1;
  for (let i = 0; i < cb.length; i++) {
    const cEnd = cb[i].time + cSec;
    while (j + 1 < hb.length && end(j + 1) <= cEnd) j++;
    idx[i] = j + 1 === hb.length - 1 && cb[i].time >= hb[hb.length - 1].time ? hb.length - 1 : j;
  }
  const out = {};
  for (const [k, v] of Object.entries(res)) {
    if (k === "markers") continue;
    out[k] = Array.isArray(v) && v.length >= hb.length ? idx.map((x) => (x >= 0 ? v[x] : NaN)) : v;
  }
  return out;
}

export class ChartPane {
  constructor(app, el, cfg) {
    this.app = app;
    this.el = el;
    this.cfg = {
      symbol: "BINANCE:BTCUSDT",
      tf: "1D",
      type: "candles",
      indicators: [],
      compare: [],
      log: false,
      ...cfg,
    };
    this.bars = [];
    this.shown = [];
    this.times = [];
    this.indSeries = new Map();
    this.indResults = {};
    this.compareSeries = new Map();
    this.extraMarkers = [];
    this.replay = null;
    el.innerHTML =
      '<div class="chart"></div><div class="legend"></div><div class="pane-msg hidden"></div>';
    this.chartEl = el.querySelector(".chart");
    this.legendEl = el.querySelector(".legend");
    this.msgEl = el.querySelector(".pane-msg");
    this.createChart();
    this.unmountWatermark = mountChartWatermark(el, app);
    this.drawingToolbar = mountDrawingToolbar(el, this);
    el.addEventListener("mousedown", () => app.setActive(this), true);
  }

  // ---------- setup ----------
  look() {
    return chartLook(this.app.settings.look, { up: css("--up"), down: css("--down"), bg: css("--bg") });
  }

  themeOptions() {
    const L = this.look();
    return {
      layout: {
        attributionLogo: false,
        background: { type: "solid", color: L.bg },
        textColor: css("--text"),
        fontSize: 11,
        panes: {
          separatorColor: css("--border"),
          separatorHoverColor: css("--accent-soft"),
          enableResize: true,
        },
      },
      grid: {
        vertLines: { color: css("--grid"), visible: L.vertGrid },
        horzLines: { color: css("--grid"), visible: L.horzGrid },
      },
      rightPriceScale: { borderColor: css("--border") },
      timeScale: { borderColor: css("--border") },
    };
  }

  createChart() {
    this.chart = LW.createChart(this.chartEl, {
      autoSize: true,
      ...this.themeOptions(),
      crosshair: { mode: LW.CrosshairMode.Normal },
      timeScale: {
        borderColor: css("--border"),
        rightOffset: 8,
        timeVisible: true,
        secondsVisible: false,
      },
      localization: { priceFormatter: (p) => fmtPrice(p) },
    });
    this.chart.subscribeCrosshairMove((p) => this.onCrosshair(p));
    this.chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      this.saveViewport(range);
      this.maybeLoadOlder(range);
    });
    this.chart.subscribeClick((p) => {
      if (this.app.tool === "cursor" && !this.suppressClick) this.onClick(p);
    });
    // Lightweight Charts drops a second click that lands within 500ms of the first (it waits for a
    // double-click), so drawing tools read native clicks instead.
    this.chartEl.addEventListener("click", (e) => {
      if (this.app.tool === "cursor" || this.suppressClick) return;
      const input = TOOL_BY_ID[this.app.tool]?.input;
      if (input === "stroke" || (input === "path" && e.detail > 1)) return;
      this.onClick(this.chartEvent(e));
    });
    this.chartEl.addEventListener("dblclick", (e) => {
      const p = this.chartEvent(e).point;
      if (!p) return;
      if (this.finishPath()) {
        e.preventDefault();
      } else if (this.app.tool === "cursor") {
        const item = this.drawings.hitTest(p.x, p.y);
        if (item) this.editSelectedDrawing(item);
      }
    });
    this.chartEl.addEventListener("pointerdown", (e) => {
      this.beginStroke(e);
      this.beginTwoPointDrag(e);
    }, true);
    this.chartEl.addEventListener("pointermove", (e) => {
      this.addStrokePoint(e);
      this.moveTwoPointDrag(e);
    }, true);
    this.chartEl.addEventListener("pointerup", (e) => {
      this.endStroke(e);
      this.endTwoPointDrag(e);
    }, true);
    this.chartEl.addEventListener("pointercancel", () => this.cancelDrawing());
    this.chartEl.addEventListener("lostpointercapture", () => {
      if (this.stroke || this.twoPointDrag?.started) this.cancelDrawing();
    });
    this.chartEl.addEventListener("mousemove", (e) => (this.mods = e), true);
    this.chartEl.addEventListener("mousedown", (e) => this.startDrag(e), true);
    this.drawings = new DrawingLayer(this);
    this.makeMainSeries();
  }

  applyTheme() {
    this.chart.applyOptions(this.themeOptions());
    this.mainType = null;
    this.render(false);
  }

  makeMainSeries() {
    this._indLayoutKey = null;
    for (const vp of this.vpPrims || []) { try { this.main?.detachPrimitive(vp); } catch { /* gone */ } }
    this.vpPrims = [];
    if (this.main) {
      this.main.detachPrimitive(this.drawings);
      this.chart.removeSeries(this.main);
    }
    if (this.volume) {
      this.chart.removeSeries(this.volume);
      this.volume = null;
    }
    const L = this.look();
    const { up, down } = L,
      accent = css("--accent");
    const t = this.displayType();
    const common = { priceLineVisible: L.priceLine, lastValueVisible: true };
    if (t === "bars")
      this.main = this.chart.addSeries(LW.BarSeries, {
        ...common,
        upColor: up,
        downColor: down,
      });
    else if (["line", "linemarkers", "step", "kagi"].includes(t))
      this.main = this.chart.addSeries(LW.LineSeries, {
        ...common,
        color: accent,
        lineWidth: 2,
        lineType: t === "step" || t === "kagi" ? 1 : 0,
        pointMarkersVisible: t === "linemarkers",
      });
    else if (t === "area")
      this.main = this.chart.addSeries(LW.AreaSeries, {
        ...common,
        lineColor: accent,
        topColor: "rgba(41,98,255,0.35)",
        bottomColor: "rgba(41,98,255,0.02)",
        lineWidth: 2,
      });
    else if (t === "baseline")
      this.main = this.chart.addSeries(LW.BaselineSeries, {
        ...common,
        topLineColor: up,
        bottomLineColor: down,
        topFillColor1: "rgba(8,153,129,0.25)",
        topFillColor2: "rgba(8,153,129,0.02)",
        bottomFillColor1: "rgba(242,54,69,0.02)",
        bottomFillColor2: "rgba(242,54,69,0.25)",
      });
    else if (t === "columns")
      this.main = this.chart.addSeries(LW.HistogramSeries, { ...common });
    else if (t === "hollow")
      this.main = this.chart.addSeries(LW.CandlestickSeries, {
        ...common,
        upColor: "rgba(0,0,0,0)",
        downColor: down,
        borderUpColor: up,
        borderDownColor: down,
        wickUpColor: up,
        wickDownColor: down,
        borderVisible: true,
      });
    else
      this.main = this.chart.addSeries(LW.CandlestickSeries, {
        ...common,
        upColor: up,
        downColor: down,
        borderVisible: L.borders,
        borderUpColor: up,
        borderDownColor: down,
        wickVisible: L.wicks,
        wickUpColor: up,
        wickDownColor: down,
      });
    this.sessionBreaks = new SessionBreaksPrimitive(this);
    this.main.attachPrimitive(this.sessionBreaks);
    this.main.attachPrimitive(this.drawings);
    this.bidLine = null;
    this.askLine = null;
    this.markers = LW.createSeriesMarkers(this.main, []);
    this.mainType = t;
    if (this.showVolume()) {
      this.volume = this.chart.addSeries(LW.HistogramSeries, {
        priceScaleId: "vol",
        priceFormat: { type: "volume" },
        lastValueVisible: false,
        priceLineVisible: false,
      });
      this.chart
        .priceScale("vol")
        .applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    }
  }

  // ---------- time helpers (drawings, legend, markers all go through these) ----------
  get shift() {
    if (isIntraday(this.cfg.tf) && this.app.settings.timeZone === "Asia/Colombo") return 19800;
    return isIntraday(this.cfg.tf) && !this.app.settings.utc
      ? -new Date().getTimezoneOffset() * 60
      : 0;
  }
  get step() {
    let tfSec = 0;
    if (this.cfg?.tf) {
      try { tfSec = parseTf(this.cfg.tf).seconds; } catch { tfSec = 0; }
    }
    const type = typeof this.displayType === "function" ? this.displayType() : this.cfg?.type;
    if (tfSec > 0 && !["renko", "linebreak", "range", "kagi", "pnf"].includes(type)) {
      return tfSec;
    }
    if (this.times?.length > 1) {
      const start = Math.max(1, this.times.length - 20);
      const deltas = [];
      for (let i = start; i < this.times.length; i++) {
        const d = this.times[i] - this.times[i - 1];
        if (d > 0) deltas.push(d);
      }
      if (deltas.length) {
        deltas.sort((a, b) => a - b);
        return deltas[deltas.length >> 1];
      }
    }
    return tfSec || 60;
  }
  toChart(t) {
    return t + this.shift;
  }

  logicalOf(utc) {
    const T = this.times,
      t = utc + this.shift,
      n = T.length;
    if (!n) return null;
    const step = this.step;
    if (t <= T[0]) return (t - T[0]) / step;
    if (t >= T[n - 1]) return n - 1 + (t - T[n - 1]) / step;
    let lo = 0,
      hi = n - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (T[m] <= t) lo = m;
      else hi = m;
    }
    const span = T[hi] - T[lo];
    if (span <= 0) return lo;
    // Across weekend/session gaps, map the real bar duration [T[lo], T[lo]+step] onto [lo, lo+0.5]
    // so lower-timeframe anchors near Friday close stay on the Friday bar instead of collapsing.
    if (span > step * 1.5) {
      const dt = t - T[lo];
      if (dt <= step) return lo + 0.5 * (dt / step);
      return lo + 0.5 + 0.5 * ((dt - step) / (span - step));
    }
    return lo + (t - T[lo]) / span;
  }

  timeOfLogical(l) {
    const T = this.times,
      n = T.length;
    if (!n) return null;
    const step = this.step;
    let t;
    if (l <= 0) t = T[0] + l * step;
    else if (l >= n - 1) t = T[n - 1] + (l - (n - 1)) * step;
    else {
      const i = Math.floor(l);
      const frac = l - i;
      const span = T[i + 1] - T[i];
      if (span > step * 1.5) {
        t = frac <= 0.5
          ? T[i] + (frac / 0.5) * step
          : T[i] + step + ((frac - 0.5) / 0.5) * (span - step);
      } else {
        t = T[i] + frac * span;
      }
    }
    return t - this.shift;
  }

  timeToX(utc) {
    const l = this.logicalOf(utc);
    if (l == null || !this.chart) return null;
    const ts = this.chart.timeScale();
    const coord = ts.logicalToCoordinate(l);
    if (Number.isFinite(coord)) return coord;
    // Extrapolate linearly when Lightweight Charts returns null for far-offscreen logicals
    // (e.g. a higher-TF drawing whose start anchor lies left of a lower-TF's loaded window).
    const vis = ts.getVisibleLogicalRange?.();
    const ref = vis ? Math.floor((vis.from + vis.to) / 2) : Math.max(0, this.times.length - 1);
    const x0 = ts.logicalToCoordinate(ref);
    const x1 = ts.logicalToCoordinate(ref + 1);
    if (Number.isFinite(x0) && Number.isFinite(x1) && x1 !== x0) {
      return x0 + (l - ref) * (x1 - x0);
    }
    return null;
  }

  scheduleDrawingsRepaint() {
    this.drawings?.update?.();
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (!this.disposed) this.drawings?.update?.();
      });
    }
  }

  formatPrice(v) {
    return fmtPrice(v);
  }

  // ---------- data ----------
  sourceProvider() {
    const { symbol, feedProvider } = this.cfg;
    return canChooseSpotMetalFeed(symbol) && ROUTES.spotMetals.includes(feedProvider) ? feedProvider : undefined;
  }

  currentAnchorTime() {
    if (!this.times.length || this.loadingSymbol) return null;
    const range = this.chart.timeScale().getVisibleLogicalRange();
    if (!range) return null;
    // If user is already at the live right edge, keep live edge on timeframe switch.
    if (range.to >= this.shown.length - 3) return null;
    const mid = (range.from + range.to) / 2;
    const utc = this.timeOfLogical(mid);
    return Number.isFinite(utc) ? Math.round(utc) : null;
  }

  async load({ keepView = false, retry = false, discard = false, anchorTime = null, resumeReplayAt = null } = {}) {
    this.finishDrawingDrag?.();
    this.cancelDrawing();
    const requested = this.cfg.symbol, tf = this.cfg.tf;
    const prevSymbol = this.drawingSymbol || this.feedSnapshot?.symbol || requested;
    this.restoreView = anchorTime || resumeReplayAt ? null : this.cfg.view;
    const same = this.feedSnapshot?.symbol === requested && this.feedSnapshot?.tf === tf;
    const sameSymbol = prevSymbol === requested;
    this.stopLive();
    clearInterval(this.replayTimer);
    this.replay = null;
    this.clearReplayPriceLines?.();
    this.el.querySelector(".replay-bar")?.remove();
    const session = this.feedSession = { symbol: requested, tf, provider: this.sourceProvider(), controller: new AbortController() };
    this.mtf = {};
    this.mtfLoading = {};
    this.compareData = {};
    this.loadingSymbol = true;
    this.loadingOlder = false;
    this.historyExhausted = false;
    this.clearBidAskLines();
    if (!same || discard) {
      this.feedSnapshot = null;
      this.provider = null;
      this.notes = [];
      this.bars = [];
      this.drawingSymbol = requested;
      if (!sameSymbol || !this.drawings.items.length) {
        this.drawings.setItems(this.app.getDrawings(requested));
      }
      this.drawings.setOverlays([]);
      if (this.main) this.render(false);
    }
    if (!this.bars.length) this.showMsg("Loading " + ticker(requested) + ".");
    this.updateLegend();
    try {
      const result = await api.candles(requested, tf, this.app.settings.bars || 3000, {
        chart: true, retry, provider: session.provider, signal: session.controller.signal,
        extended: Boolean(this.app.settings.extendedHours),
      });
      if (!this.isCurrentFeed(session)) return;
      const resolvedSymbol = result.symbol || requested;
      this.cfg.symbol = session.symbol = resolvedSymbol;
      this.drawingSymbol = resolvedSymbol;
      this.loadingSymbol = false;
      this.drawings.setItems(this.app.getDrawings(resolvedSymbol));
      this.applyFeed(result, !keepView && !anchorTime && !resumeReplayAt);
      if (resumeReplayAt && this.bars.length > 1) {
        const sec = parseTf(tf).seconds;
        let idx = this.bars.length - 1;
        while (idx > 1 && this.bars[idx].time + sec > resumeReplayAt) idx--;
        this.startReplay(idx);
      } else if (anchorTime && this.shown.length) {
        this.goToDate(anchorTime);
      }
      this.scheduleDrawingsRepaint();
      this.loadCompare(session);
      this.app.onPaneLoaded(this);
    } catch {
      if (!this.isCurrentFeed(session)) return;
      this.loadingSymbol = false;
      this.feedFailure("The local data request failed. Retrying automatically.");
    } finally {
      if (this.isCurrentFeed(session)) this.startLive(session);
    }
  }

  isCurrentFeed(session) {
    return !!session && this.feedSession === session && !this.replay && !this.disposed &&
      !session.controller.signal.aborted && this.cfg.symbol === session.symbol && this.cfg.tf === session.tf &&
      this.sourceProvider() === session.provider;
  }

  async loadCompare(session) {
    const symbols = [...this.cfg.compare];
    const entries = await Promise.all(symbols.map(async (sym) => {
      try {
        const result = await api.candles(sym, session.tf, this.app.settings.bars || 3000, { signal: session.controller.signal });
        return [sym, result.candles];
      } catch { return [sym, []]; }
    }));
    if (this.isCurrentFeed(session) && entries.length) {
      this.compareData = Object.fromEntries(entries);
      this.render(false);
    }
  }


  showMsg(text, feed) {
    this.msgEl.classList.toggle("hidden", !text);
    this.msgEl.innerHTML = esc(text).replace(/\n/g, "<br>");
    if (!text || (!feed?.issue && !feed?.proxies?.length)) return;
    const actions = document.createElement("div");
    actions.className = "feed-actions";
    const add = (label, onClick) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn";
      button.textContent = label;
      button.onclick = onClick;
      actions.append(button);
    };
    if (feed.issue === "OANDA_TOKEN_REQUIRED" || feed.proxies?.length) add("Data Sources", () => openDataSources(this.app));
    for (const proxy of feed.proxies || []) add(proxy.label, () => this.app.openProxy(proxy.symbol, this));
    const message = document.createElement("div");
    message.className = "pane-feed-message";
    message.append(...this.msgEl.childNodes, actions);
    this.msgEl.replaceChildren(message);
  }

  displayType() {
    return isStockPricePreview(this.feedSnapshot?.feed) ? "line" : this.cfg.type;
  }

  showVolume() {
    const feed = this.feedSnapshot?.feed;
    return !isStockPricePreview(feed) && !(feed?.id === "deriv" && feed.type === "spot-metal") &&
      !PRICE_ONLY.includes(this.displayType()) && this.app.settings.volume !== false;
  }

  visibleBars() {
    const raw = this.replay
      ? this.bars.slice(0, this.replay.index + 1)
      : this.bars;
    switch (this.displayType()) {
      case "heikin":
        return heikinAshi(raw);
      case "renko":
        return renko(raw);
      case "linebreak":
        return lineBreak(raw);
      case "range":
        return rangeBars(raw);
      case "kagi":
        return kagi(raw);
      case "pnf":
        return pointFigure(raw);
      default:
        return raw;
    }
  }

  pointFor(b) {
    const time = this.toChart(b.time);
    switch (this.mainType) {
      case "line":
      case "linemarkers":
      case "step":
      case "area":
      case "baseline":
        return { time, value: b.close };
      case "kagi":
        return { time, value: b.close, color: b.color };
      case "columns":
        return {
          time,
          value: b.close,
          color: b.close >= b.open ? this.lookNow.up : this.lookNow.down,
        };
      default: {
        const c = this.barColorAt?.get(b.time);
        return { time, open: b.open, high: b.high, low: b.low, close: b.close, ...(c ? (this.mainType === "bars" ? { color: c } : { color: c, borderColor: c, wickColor: c }) : {}) };
      }
    }
  }

  volPoint(b) {
    return {
      time: this.toChart(b.time),
      value: b.volume || 0,
      color: (b.close >= b.open ? this.lookNow.up : this.lookNow.down) + "73",
    };
  }

  render(resetView) {
    this._rendering = true;
    try {
      this.lookNow = this.look();
      const prevShown = this.shown;
      const prevLen = prevShown.length;
      const prevFirstTime = prevShown[0]?.time ?? null;
      const prevRange = this.chart.timeScale().getVisibleLogicalRange();
      const atEnd = Boolean(prevRange && prevLen && prevRange.to >= prevLen - 3);
      const rightScale = this.chart.priceScale("right");
      const prevAutoScale = !resetView && typeof rightScale?.options === "function"
        ? rightScale.options()?.autoScale
        : undefined;
      if (this.mainType !== this.displayType() || !!this.volume !== this.showVolume())
        this.makeMainSeries();
      this.shown = this.visibleBars();
      this.times = this.shown.map((b) => this.toChart(b.time));
      const last = this.shown.at(-1)?.close || 1;
      const precision = last >= 100 ? 2 : last >= 1 ? 4 : last >= 0.01 ? 6 : 8;
      this.main.applyOptions({
        priceFormat: { type: "price", precision, minMove: 1 / 10 ** precision },
      });
      if (this.mainType === "baseline" && this.shown.length)
        this.main.applyOptions({
          baseValue: {
            type: "price",
            price: this.shown[Math.max(0, this.shown.length - 150)].close,
          },
        });
      this.main.setData(this.shown.map((b) => this.pointFor(b)));
      this.volume?.setData(this.shown.map((b) => this.volPoint(b)));
      this.chart.applyOptions({
        timeScale: {
          timeVisible: isIntraday(this.cfg.tf),
          secondsVisible: parseTf(this.cfg.tf).seconds < 60,
        },
      });
      const scaleMode = this.cfg.compare.length
        ? "percent"
        : this.cfg.scaleMode || (this.cfg.log ? "log" : "normal");
      const lwMode = {
        normal: LW.PriceScaleMode.Normal,
        log: LW.PriceScaleMode.Logarithmic,
        percent: LW.PriceScaleMode.Percentage,
        indexed: LW.PriceScaleMode.IndexedTo100,
      }[scaleMode] ?? LW.PriceScaleMode.Normal;
      rightScale.applyOptions({
        mode: lwMode,
        invertScale: Boolean(this.cfg.invertScale),
        ...(prevAutoScale === false ? { autoScale: false } : {}),
      });
      this.renderCompare();
      this.renderIndicators(resetView);
      this.sessionBreaks?.update();
      if (this.shown.length && this.restoreView) {
        const view = this.restoreView;
        this.restoreView = null;
        this.restoreViewport(view);
      } else if (resetView && this.shown.length) {
        this.chart.timeScale().setVisibleLogicalRange({
          from: Math.max(0, this.shown.length - 160),
          to: this.shown.length + 8,
        });
      } else if (!resetView && this.shown.length) {
        const n = this.shown.length;
        if (this.replay) {
          const w = prevRange ? Math.max(20, prevRange.to - prevRange.from) : 160;
          this.chart.timeScale().setVisibleLogicalRange({ from: n - w + 8, to: n + 8 });
        } else if (prevRange && prevLen) {
          if (atEnd) {
            const rightGap = prevRange.to - (prevLen - 1);
            const width = prevRange.to - prevRange.from;
            const to = (n - 1) + rightGap;
            this.chart.timeScale().setVisibleLogicalRange({ from: to - width, to });
          } else {
            let idxShift = 0;
            if (prevFirstTime != null && this.shown[0]?.time != null) {
              if (this.shown[0].time > prevFirstTime) {
                const dropped = prevShown.findIndex((b) => b.time >= this.shown[0].time);
                if (dropped > 0) idxShift = -dropped;
              } else if (this.shown[0].time < prevFirstTime) {
                const prepended = this.shown.findIndex((b) => b.time >= prevFirstTime);
                if (prepended > 0) idxShift = prepended;
              }
            }
            this.chart.timeScale().setVisibleLogicalRange({
              from: prevRange.from + idxShift,
              to: prevRange.to + idxShift,
            });
          }
        }
      }
      this.scheduleDrawingsRepaint();
      this.updateLegend();
    } finally {
      this._rendering = false;
    }
  }

  saveViewport(range) {
    if (this._rendering || !range || !this.times.length || this.loadingSymbol || this.restoreView || this.replay || this.disposed) return;
    const from = Math.round(this.timeOfLogical(range.from)), to = Math.round(this.timeOfLogical(range.to));
    if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to ||
      (this.cfg.view?.from === from && this.cfg.view?.to === to)) return;
    this.cfg.view = { from, to };
    this.app.persist();
  }

  restoreViewport(view) {
    const from = this.logicalOf(view.from), to = this.logicalOf(view.to);
    const n = this.shown.length;
    if (Number.isFinite(from) && Number.isFinite(to) && to > from && from < n && to >= 0) {
      this.chart.timeScale().setVisibleLogicalRange({ from, to });
    } else {
      this.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 160), to: n + 8 });
    }
  }

  toggleInvertScale() {
    this.cfg.invertScale = !this.cfg.invertScale;
    this.render(false);
    this.app.persist();
    return this.cfg.invertScale;
  }

  goToDate(utcSec) {
    if (!Number.isFinite(utcSec) || !this.shown.length) return false;
    const n = this.shown.length;
    const idx = Math.max(0, Math.min(n - 1, Math.round(this.logicalOf(utcSec))));
    const prev = this.chart.timeScale().getVisibleLogicalRange();
    const width = prev ? Math.max(20, prev.to - prev.from) : 120;
    const half = width / 2;
    const from = Math.max(0, idx - half);
    const to = Math.min(n + 8, from + width);
    this.chart.timeScale().setVisibleLogicalRange({ from, to });
    this.scheduleDrawingsRepaint();
    return true;
  }

  maxIndicators() {
    return (DEMO_LOCKED || this.app?.limitedTest)
      ? (this.app?.limits?.maxIndicators || DEMO_LIMITS.maxIndicators)
      : MAX_INDICATORS_FULL;
  }

  applyIndicatorTemplate(indicators) {
    const cap = this.maxIndicators();
    const valid = (indicators || []).filter((x) => x?.id && BY_ID[x.id]);
    const capped = valid.slice(0, cap);
    if (valid.length > cap) {
      this.app.toast?.(`Up to ${cap} indicators allowed per chart — applied the first ${cap}.`);
    }
    const next = capped
      .map((x) => ({
        uid: newUid(),
        id: x.id,
        params: x.params ? structuredClone(x.params) : {},
        ...(x.colors ? { colors: structuredClone(x.colors) } : {}),
        ...(x.tf ? { tf: x.tf } : {}),
      }));
    this.cfg.indicators = next;
    this.render(false);
    this.app.persist();
    return next.length;
  }

  renderCompare() {
    for (const s of this.compareSeries.values()) this.chart.removeSeries(s);
    this.compareSeries.clear();
    const palette = ["#ff9800", "#e91e63", "#00bcd4", "#8bc34a", "#9c27b0"];
    this.cfg.compare.forEach((sym, k) => {
      const data = (this.compareData?.[sym] || []).filter(
        (b) => !this.replay || b.time <= this.shown.at(-1)?.time,
      );
      const s = this.chart.addSeries(LW.LineSeries, {
        color: palette[k % palette.length],
        lineWidth: 2,
        priceLineVisible: false,
        title: ticker(sym),
      });
      s.setData(
        data.map((b) => ({ time: this.toChart(b.time), value: b.close })),
      );
      this.compareSeries.set(sym, s);
    });
  }

  // Indicator values for one instance: on the chart's bars, on another indicator's output
  // (source "ind:<uid>:<output>"), or on a higher timeframe mapped back without look-ahead.
  computeIndicator(ind, bars) {
    if (BY_ID[ind.id]?.chartTimeframeOnly) {
      // Replay candles are revealed whole. Live feeds may include the forming bar.
      const end = this.replay ? this.replay.index + 1 : this.closedBarCount();
      return compute(ind.id, this.bars.slice(0, end), ind.params);
    }
    const src = String(ind.params?.source || "");
    if (ind.tf && ind.tf !== this.cfg.tf) {
      const h = this.mtf[ind.tf];
      if (!h) { this.loadMtf(ind.tf); return { pending: true }; }
      if (h.error) return { error: h.error };
      let hb = h.bars;
      const own = insideOf(ind.tf, bars, this.feedSnapshot?.feed);
      if (this.replay && bars.length) {
        // replay: only higher-timeframe bars that had finished by the replayed bar
        const cEnd = own.at(-1).time + parseTf(this.cfg.tf).seconds, hs = parseTf(ind.tf).seconds;
        hb = hb.filter((x, j) => (j + 1 < hb.length ? hb[j + 1].time : x.time + hs) <= cEnd);
      }
      if (!hb.length) return {};
      const res = compute(ind.id, hb, src.startsWith("ind:") ? { ...ind.params, source: "close" } : ind.params);
      return mapToChart(res, hb, ind.tf, own, this.cfg.tf);
    }
    if (src.startsWith("ind:")) {
      const [, uid, key] = src.split(":");
      const vals = this.indResults[uid]?.[key];
      if (!Array.isArray(vals)) return { error: "Its source indicator is missing" };
      const synth = bars.map((x, i) => { const v = vals[i]; return { ...x, open: v, high: v, low: v, close: v }; });
      return compute(ind.id, synth, { ...ind.params, source: "close" });
    }
    return compute(ind.id, bars, ind.params);
  }

  closedBarCount(now = Date.now() / 1000) {
    const last = this.bars.at(-1);
    if (!last) return 0;
    const { n, unit, seconds } = parseTf(this.cfg.tf);
    let close = last.time + seconds;
    if (unit === "M") {
      const start = new Date(last.time * 1000);
      close = Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + n, 1) / 1000;
    }
    return this.bars.length - Number(close > now);
  }

  async loadMtf(tf) {
    const session = this.feedSession, active = this.feedSnapshot?.feed;
    if (!this.isCurrentFeed(session)) return;
    this.mtfLoading ||= {};
    if (this.mtfLoading[tf]) return;
    this.mtfLoading[tf] = true;
    try {
      if (parseTf(tf).seconds < parseTf(this.cfg.tf).seconds) throw new Error(`Pick a timeframe at or above the chart's (${this.cfg.tf})`);
      const r = await api.candles(session.symbol, tf, 2000, { provider: session.provider, signal: session.controller.signal });
      if (!this.isCurrentFeed(session)) return;
      if (active && r.feed && datasetKey({ ...active, tf }) !== datasetKey(r.feed))
        throw new Error("Higher interval came from a different feed.");
      this.mtf[tf] = { bars: r.candles, at: Date.now() };
    } catch (e) {
      if (!this.isCurrentFeed(session)) return;
      this.mtf[tf] = { error: e.message, at: Date.now() };
    }
    delete this.mtfLoading[tf];
    this.render(false);
  }

  renderIndicators(resetView = false) {
    const bars = this.shown, n = bars.length;
    const preview = isStockPricePreview(this.feedSnapshot?.feed);
    if (preview) {
      this._indLayoutKey = null;
      for (const list of this.indSeries.values())
        for (const s of list) { try { this.chart.removeSeries(s); } catch { /* already gone */ } }
      this.indSeries.clear();
      for (const vp of this.vpPrims || []) { try { this.main.detachPrimitive(vp); } catch { /* gone */ } }
      this.vpPrims = [];
      while (this.chart.panes().length > 1) this.chart.removePane(this.chart.panes().length - 1);
      this.indResults = {};
      return;
    }
    this.mtf ||= {};
    const timeAt = (i) => (i < n ? this.times[i] : this.times[n - 1] + (i - n + 1) * this.step);
    // indicators built on another indicator's output go after their source
    const byUid = new Map(this.cfg.indicators.map((x) => [x.uid, x]));
    const depth = (x, seen = new Set()) => {
      const src = String(x.params?.source || "");
      if (!src.startsWith("ind:") || seen.has(x.uid)) return 0;
      seen.add(x.uid);
      const parent = byUid.get(src.split(":")[1]);
      return parent ? 1 + depth(parent, seen) : 0;
    };
    const ordered = [...this.cfg.indicators].sort((x, y) => depth(x) - depth(y));

    const computed = [];
    const nextResults = {};
    const markers = [];
    const waves = [];
    const barColorAt = new Map();
    let paneIdx = 0;
    const paneOf = {};
    let hasSpecial = false;
    const sigParts = [];

    for (const ind of ordered) {
      const def = BY_ID[ind.id];
      if (!def) continue;
      let res;
      try { res = n ? this.computeIndicator(ind, bars) : {}; } catch (e) { res = { error: e.message }; }
      nextResults[ind.uid] = res;
      if (ind.hidden || !n) {
        sigParts.push(`${ind.uid}:hidden`);
        continue;
      }
      if (res.waves) {
        for (const wave of res.waves) waves.push({
          type: wave.type,
          points: wave.pivots.map(({ time, price }) => ({ time, price })),
          color: wave.type === "elliott-correction" ? css("--gold") : css(wave.direction > 0 ? "--up" : "--down"),
        });
      }
      if (res.markers && !ind.tf) markers.push(...res.markers);
      if (Array.isArray(res.barColors) && !ind.tf)
        res.barColors.forEach((c, i) => c && i < n && barColorAt.set(bars[i].time, c));
      if (res.volumeProfile || res.rangeProfile || res.sessionProfile) hasSpecial = true;
      const outs = def.outputs.filter((o) => Array.isArray(res[o.key]));
      if (!outs.length) {
        sigParts.push(`${ind.uid}:empty`);
        continue;
      }
      const src = String(ind.params?.source || "");
      const parentPane = src.startsWith("ind:") ? paneOf[src.split(":")[1]] : undefined;
      const pane = parentPane !== undefined ? parentPane : def.overlay ? 0 : ++paneIdx;
      paneOf[ind.uid] = pane;
      const useLeft = pane === 0 && ind.scale === "left";
      const colorSig = outs.map((o) => `${o.key}:${o.kind || "line"}:${ind.colors?.[o.key] || o.color}`).join(",");
      sigParts.push(`${ind.uid}:${ind.id}:p${pane}:${useLeft ? "L" : "R"}:${colorSig}`);
      computed.push({ ind, def, res, outs, parentPane, pane, useLeft });
    }

    const layoutKey = sigParts.join("|");
    const recolor = ["candles", "hollow", "bars"].includes(this.cfg.type) ? barColorAt : new Map();
    const canReusePanes =
      !resetView &&
      !hasSpecial &&
      !recolor.size &&
      !(this.barColorAt?.size) &&
      this._indLayoutKey === layoutKey &&
      this.indSeries.size === computed.length &&
      computed.every(({ ind, outs }) => this.indSeries.get(ind.uid)?.length === outs.length);

    this.indResults = nextResults;

    if (canReusePanes) {
      for (const { ind, res, outs } of computed) {
        const list = this.indSeries.get(ind.uid);
        for (let k = 0; k < outs.length; k++) {
          const out = outs[k];
          const vals = res[out.key];
          list[k].setData(out.kind === "histogram" ? histData(vals, res.colors, timeAt, n) : lineData(vals, res.breaks, timeAt, n));
        }
      }
      this.drawings.setOverlays(waves);
      const all = [...markers, ...this.extraMarkers]
        .map((m) => ({ ...m, time: this.toChart(m.time) }))
        .filter((m) => !this.replay || m.time <= this.times.at(-1));
      all.sort((x, y) => x.time - y.time);
      this.markers.setMarkers(all);
      return;
    }

    const prevStretch = this.chart.panes().map((p) => (typeof p.getStretchFactor === "function" ? p.getStretchFactor() : null));
    for (const list of this.indSeries.values())
      for (const s of list) {
        try { this.chart.removeSeries(s); } catch { /* already gone */ }
      }
    this.indSeries.clear();
    for (const vp of this.vpPrims || []) { try { this.main.detachPrimitive(vp); } catch { /* gone with the series */ } }
    this.vpPrims = [];
    while (this.chart.panes().length > 1) this.chart.removePane(this.chart.panes().length - 1);

    for (const ind of ordered) {
      const res = nextResults[ind.uid];
      if (!res || ind.hidden || !n) continue;
      if (res.volumeProfile) {
        const vp = new VolumeProfile(this, res.volumeProfile);
        this.main.attachPrimitive(vp);
        this.vpPrims.push(vp);
      }
      if (res.rangeProfile) {
        const rp = new RangeVolumeProfile(this, res.rangeProfile);
        this.main.attachPrimitive(rp);
        this.vpPrims.push(rp);
      }
      if (res.sessionProfile) {
        const sp = new SessionVolumeProfile(this, res.sessionProfile);
        sp.keyOf = periodKey;
        sp.tfSeconds = parseTf(this.cfg.tf).seconds;
        this.main.attachPrimitive(sp);
        this.vpPrims.push(sp);
      }
    }

    for (const { ind, def, res, outs, parentPane, pane, useLeft } of computed) {
      const list = [];
      for (const out of outs) {
        const color = ind.colors?.[out.key] || out.color;
        const opts = {
          ...(def.noAutoscale ? { autoscaleInfoProvider: () => null } : {}),
          ...(def.volumeFormat ? { priceFormat: { type: "volume" } } : {}),
          ...(useLeft ? { priceScaleId: "left" } : {}),
          color,
          priceLineVisible: false,
          lastValueVisible: pane > 0 || useLeft,
          crosshairMarkerVisible: false,
          title: "",
        };
        const s = out.kind === "histogram"
          ? this.chart.addSeries(LW.HistogramSeries, opts, pane)
          : this.chart.addSeries(LW.LineSeries, { ...opts, lineWidth: out.lineWidth || 1, ...(out.dots ? { lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 1.5 } : {}) }, pane);
        const vals = res[out.key];
        s.setData(out.kind === "histogram" ? histData(vals, res.colors, timeAt, n) : lineData(vals, res.breaks, timeAt, n));
        list.push(s);
      }
      if (parentPane === undefined)
        for (const lv of def.levels || [])
          list[0].createPriceLine({ price: lv, color: css("--muted"), lineWidth: 1, lineStyle: LW.LineStyle.Dashed, axisLabelVisible: false });
      this.indSeries.set(ind.uid, list);
    }
    this._indLayoutKey = hasSpecial ? null : layoutKey;
    this.drawings.setOverlays(waves);
    const hasLeft = ordered.some((ind) => !ind.hidden && ind.scale === "left" && BY_ID[ind.id]?.overlay);
    this.chart.applyOptions({ leftPriceScale: { visible: hasLeft, borderColor: css("--border") } });
    // candle colours from indicators (Pine's barcolor), only on charts drawn from the real bars
    if (recolor.size || this.barColorAt?.size) {
      this.barColorAt = recolor;
      this.main.setData(bars.map((b) => this.pointFor(b)));
    }
    this.chart.panes().forEach((p, i) => p.setStretchFactor(prevStretch[i] ?? (i === 0 ? 1 : 0.28)));
    const all = [...markers, ...this.extraMarkers]
      .map((m) => ({ ...m, time: this.toChart(m.time) }))
      .filter((m) => !this.replay || m.time <= this.times.at(-1));
    all.sort((x, y) => x.time - y.time);
    this.markers.setMarkers(all);
  }

  // "14 on RSI 14 (1D)": the numeric inputs, what it's built on, and its timeframe.
  indicatorParamsLabel(ind) {
    const def = BY_ID[ind.id];
    if (!def) return "";
    const nums = (def.inputs || [])
      .filter((x) => x.type !== "source")
      .map((x) => {
        const v = ind.params?.[x.key] ?? x.default;
        if (x.type !== "time") return v;
        return v ? new Date(v * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : x.key === "to" ? "latest" : "pick a bar";
      })
      .join(" ");
    const src = String(ind.params?.source || "");
    let on = "";
    if (src.startsWith("ind:")) {
      const parent = this.cfg.indicators.find((x) => x.uid === src.split(":")[1]);
      const pd = parent && BY_ID[parent.id];
      on = pd ? ` on ${(/\(([^)]+)\)$/.exec(pd.name)?.[1].split(" / ")[0] || pd.name)} ${this.indicatorParamsLabel(parent)}` : " on (missing)";
    }
    return `${nums}${on}${ind.tf && ind.tf !== this.cfg.tf ? ` (${ind.tf})` : ""}`;
  }

  // ---------- legend ----------
  onCrosshair(p) {
    if (this.app.tool !== "cursor" && this.drawings.temp && !this.stroke && p.point) {
      const pts = this.drawings.temp.points;
      const pt = this.drawingPoint(this.pointAt(p), pts.slice(0, -1), this.mods);
      if (pt) {
        pts[pts.length - 1] = pt;
        this.drawings.update();
      }
    }
    const i =
      p.logical != null && p.point
        ? Math.max(0, Math.min(this.shown.length - 1, Math.round(p.logical)))
        : null;
    this.updateLegend(i);
    if (this.app.settings.syncCrosshair && p.time && p.point)
      this.app.syncCrosshair(this, p);
  }

  updateLegend(index = null) {
    const n = this.shown.length;
    const i = index ?? n - 1;
    const b = this.shown[i],
      prev = this.shown[i - 1];
    const chg = b && prev ? ((b.close - prev.close) / prev.close) * 100 : null;
    const cls = chg == null ? "" : chg >= 0 ? "up" : "down";
    const name = `${ticker(this.cfg.symbol)} · ${this.cfg.tf} · ${this.provider || exchange(this.cfg.symbol)}`;
    let html = `<div class="row"><span class="title" data-act="symbol">${esc(name)}</span>`;
    const preview = isStockPricePreview(this.feedSnapshot?.feed);
    if (b && preview) html += `<span class="ohlc"><span><b>Price</b>${fmtPrice(b.close)}</span></span>`;
    else if (b)
      html += `<span class="ohlc ${cls}"><span><b>O</b>${fmtPrice(b.open)}</span><span><b>H</b>${fmtPrice(b.high)}</span><span><b>L</b>${fmtPrice(b.low)}</span><span><b>C</b>${fmtPrice(b.close)}</span><span>${fmtPct(chg)}</span></span>`;
    html += "</div>";
    const feed = this.feedInfo();
    const cd = this.barCountdown(feed);
    html += `<div class="row"><button class="chart-feed-badge" type="button" data-act="feed" data-status="${esc(feed.status)}" title="Data source details">${this.cfg.proxyFor ? "Proxy · " : ""}${esc(feed.status)} · ${esc(feed.venue)} · ${esc(feed.time)}<span data-countdown>${cd ? " · " + esc(cd) : ""}</span></button></div>`;
    for (const sym of this.cfg.compare) {
      html += `<div class="row ind" data-compare="${esc(sym)}"><span class="name">${esc(ticker(sym))} (compare)</span><span class="acts"><button data-act="rmcompare" title="Remove">${ICON.x}</button></span></div>`;
    }
    for (const ind of this.cfg.indicators) {
      const def = BY_ID[ind.id];
      if (!def) continue;
      const res = this.indResults[ind.uid] || {};
      const params = this.indicatorParamsLabel(ind);
      const vals = res.error
        ? `<span class="down">${esc(res.error)}</span>`
        : res.pending
          ? '<span class="muted">loading…</span>'
          : def.outputs
            .map((o) => {
              const v = res[o.key]?.[i];
              return Number.isFinite(v)
                ? `<span style="color:${safeColor(ind.colors?.[o.key] || o.color, o.color)}">${fmtPrice(v)}</span>`
                : "";
            })
            .join(" ");
      const short =
        /\(([^)]+)\)$/.exec(def.name)?.[1].split(" / ")[0] || def.name;
      html += `<div class="row ind" data-uid="${ind.uid}" style="${ind.hidden ? "opacity:.45" : ""}"><span class="name">${esc(short)} ${esc(params)}</span><span class="vals">${vals}</span><span class="acts"><button data-act="settings" title="Settings">${ICON.gear}</button><button data-act="hide" title="Show/hide">${ICON.eye}</button><button data-act="remove" title="Remove">${ICON.x}</button></span></div>`;
    }
    for (const note of preview || this.feedSnapshot?.pricePreview ? [] : (this.notes || []))
      html += `<div class="row note">${esc(note)}</div>`;
    this.legendEl.innerHTML = html;
    this.legendEl.onclick = (e) => {
      const btn = e.target.closest("[data-act]");
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === "symbol") return this.app.openSymbolSearch();
      if (act === "feed") return this.openFeedDetails();
      if (act === "rmcompare") {
        this.cfg.compare = this.cfg.compare.filter(
          (s) => s !== btn.closest("[data-compare]").dataset.compare,
        );
        this.app.persist();
        return this.load({ keepView: true });
      }
      const uid = btn.closest("[data-uid]")?.dataset.uid;
      const ind = this.cfg.indicators.find((x) => x.uid === uid);
      if (!ind) return;
      if (act === "remove") this.removeIndicator(uid);
      if (act === "hide") {
        ind.hidden = !ind.hidden;
        this.render(false);
        this.app.persist();
      }
      if (act === "settings") this.app.openIndicatorSettings(this, ind);
    };
  }

  barCountdown(feed = this.feedInfo()) {
    if (this.replay || feed.status !== "Live" || !this.bars?.length || isStockPricePreview(feed)) return "";
    const seconds = parseTf(this.cfg.tf).seconds;
    const last = this.bars.at(-1)?.time;
    if (!Number.isFinite(last) || !Number.isFinite(seconds)) return "";
    const rem = Math.max(0, Math.floor(last + seconds - Date.now() / 1000));
    if (rem > seconds * 2) return "";
    const d = Math.floor(rem / 86400);
    const h = Math.floor((rem % 86400) / 3600);
    const m = Math.floor((rem % 3600) / 60);
    const s = rem % 60;
    const p = (n) => String(n).padStart(2, "0");
    if (d > 0) return `${d}d ${p(h)}:${p(m)}`;
    return h > 0 ? `${p(h)}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
  }

  feedInfo() {
    const data = this.feedSnapshot;
    const details = data?.feed || { requested: this.cfg.symbol, instrument: this.cfg.symbol, venue: "No feed", type: instrumentType(this.cfg.symbol) };
    const zone = this.app.settings.timeZone === "Asia/Colombo" ? "Asia/Colombo" : this.app.settings.utc ? "UTC" : "local";
    const last = this.shown.at(-1)?.time ?? this.bars.at(-1)?.time;
    const sessionType = sessionTypeForSymbol(details.requested, details.type);
    const session = marketSession(sessionType, Date.now() / 1000, details.id || "");
    return {
      ...details, time: formatCandleTime(last, zone), zone, session,
      status: this.replay ? "Replay" : data?.issue === "OANDA_TOKEN_REQUIRED" ? "Token required" :
        isStockPricePreview(details) ? "Price preview" : feedStatus(details, last, parseTf(this.cfg.tf).seconds, {
        recovering: this.loadingSymbol || !data, failed: data?.failed,
      }),
    };
  }

  openFeedDetails() {
    const f = this.feedInfo(), snapshot = this.feedSnapshot;
    const pickable = canChooseSpotMetalFeed(this.cfg.symbol) && !this.replay;
    const preview = snapshot?.pricePreview;
    const proxy = this.cfg.proxyFor ? `<p>Proxy for ${esc(this.cfg.proxyFor)}. This is a separate instrument.</p>` : "";
    const choices = (snapshot?.proxies || []).map((p, i) =>
      `<button class="btn" type="button" data-proxy="${i}">Open ${esc(p.label)}</button>`).join("");
    const sessionNote = f.session?.reason
      ? `<p>${esc(f.session.reason)}.${f.status === "Market Closed" ? " The chart keeps its most recent candles." : ""}</p>`
      : f.status === "Market Closed"
        ? "<p>The regular session is closed. The chart keeps its most recent candles.</p>"
        : "";
    const card = this.app.modal("Chart data source", `
      <dl class="feed-details"><dt>Requested</dt><dd>${esc(f.requested)}</dd>
      <dt>Actual instrument</dt><dd>${f.venue === "Unavailable" || f.venue === "No feed" ? "No data" : esc(f.instrument)} · ${esc(instrumentLabels[f.type])}</dd>
      <dt>Feed</dt><dd>${esc(f.venue)} · ${snapshot?.pinned ? "Pinned" : "Automatic or symbol-specific"}${this.streamLive ? " · Live stream" : ""}</dd>
      <dt>${isStockPricePreview(f) ? "Latest price point" : "Latest candle"}</dt><dd>${esc(f.time)} (${esc(f.zone)})</dd>
      ${preview ? `<dt>${esc(preview.venue)} preview</dt><dd>${fmtPrice(preview.price)} · ${esc(formatCandleTime(preview.time, f.zone))}</dd>` : ""}
      <dt>Status</dt><dd>${esc(f.status)}</dd></dl>
      ${pickable ? '<div data-chart-provider><p role="status">Loading spot metals providers…</p></div>' : ""}
      ${proxy}${[...(this.notes || []), snapshot?.clockNote].filter(Boolean).map((n) => `<p>${esc(n)}</p>`).join("")}
      ${sessionNote}
      ${pickable || snapshot?.issue === "OANDA_TOKEN_REQUIRED" ? '<button class="btn" type="button" data-feed-settings>Data Sources</button>' : ""}
      ${choices ? `<p>Gold proxies open in a separate chart.</p><div class="feed-actions">${choices}</div>` : ""}`,
      { foot: this.replay ? "" : '<button class="btn primary" type="button" data-feed-retry>Retry</button>' });
    card.querySelector("[data-feed-retry]")?.addEventListener("click", () => {
      this.app.closeModal();
      this.load({ keepView: true, retry: true });
    });
    card.querySelector("[data-feed-settings]")?.addEventListener("click", () => openDataSources(this.app));
    if (pickable) this.loadSourcePicker(card.querySelector("[data-chart-provider]"), this.cfg.symbol);
    for (const button of card.querySelectorAll("[data-proxy]")) button.onclick = () => {
      this.app.closeModal();
      this.app.openProxy(snapshot.proxies[Number(button.dataset.proxy)].symbol, this);
    };
  }

  async loadSourcePicker(el, symbol) {
    let settings;
    try {
      settings = await api.get("/api/data-sources");
    } catch {
      el.textContent = "Could not load the provider choices. Reopen this menu to retry.";
      return;
    }
    if (!el.isConnected || this.cfg.symbol !== symbol || this.replay) return;
    const providers = settings.providers.filter((p) => ROUTES.spotMetals.includes(p.id));
    const name = (id) => providers.find((p) => p.id === id)?.name || "Automatic";
    const saved = this.sourceProvider() || "";
    const choices = [
      ["", `Use Settings default (${name(settings.routing.spotMetals)})`],
      ["auto", "Automatic"],
      ...providers.map((p) => [p.id, p.configuration === "Key required" ? p.name + " (token required)" : p.name]),
    ];
    el.innerHTML = `<form class="chart-provider-form"><label class="field">Provider for this chart
      <select name="provider">${choices.map(([id, label]) => `<option value="${esc(id)}"${id === saved ? " selected" : ""}>${esc(label)}</option>`).join("")}</select>
      </label><button class="btn primary" type="submit">Apply</button></form>`;
    const form = el.querySelector("form");
    form.onsubmit = (event) => {
      event.preventDefault();
      if (this.cfg.symbol !== symbol || this.replay || this.disposed) return;
      const value = form.elements.provider.value;
      if (value && !ROUTES.spotMetals.includes(value)) return;
      if (value) this.cfg.feedProvider = value;
      else delete this.cfg.feedProvider;
      this.app.closeModal();
      if (value !== saved) {
        this.load({ keepView: true, discard: true });
        this.app.persist();
      }
    };
  }

  // ---------- indicators ----------
  addIndicator(id, params = {}) {
    const maxInd = this.maxIndicators();
    if (this.cfg.indicators.length >= maxInd) {
      const msg = (DEMO_LOCKED || this.app?.limitedTest)
        ? `Demo Edition supports up to ${maxInd} indicators per chart (Full Desktop: ${MAX_INDICATORS_FULL}).`
        : `Maximum ${maxInd} indicators per chart reached.`;
      this.app.toast?.(msg);
      return null;
    }
    const uid = newUid();
    this.cfg.indicators.push({ uid, id, params });
    this.render(false);
    this.app.persist();
    return uid;
  }
  removeIndicator(uid) {
    this.cfg.indicators = this.cfg.indicators.filter((x) => x.uid !== uid);
    this.render(false);
    this.app.persist();
  }

  // ---------- drawing tools ----------
  chartEvent(e) {
    const r = this.chartEl.getBoundingClientRect();
    const ts = this.chart.timeScale();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const inside = x >= 0 && x <= ts.width() && y >= 0 && y <= this.chart.panes()[0].getHeight();
    return { point: inside ? { x, y } : undefined, logical: inside ? ts.coordinateToLogical(x) : null, paneIndex: 0, mods: e };
  }

  pointAt(p) {
    if (this.loadingSymbol) return null;
    if (p.paneIndex) return null; // drawings live on the price pane only
    if (!p.point || p.logical == null) return null;
    const logical =
      this.chart.timeScale().coordinateToLogical(p.point.x) ?? p.logical;
    const price = this.main.coordinateToPrice(p.point.y);
    const time = this.timeOfLogical(logical);
    return price == null || time == null ? null : { time, price };
  }

  onClick(p) {
    const tool = this.app.tool;
    if (tool === "anchor-pick") {
      const pick = this.app.pendingAnchor;
      const ind = pick?.pane === this && this.cfg.indicators.find((x) => x.uid === pick.uid);
      const pt = this.pointAt(p);
      if (!ind || !pt) return;
      // Snap to the raw bar under the click (works on Renko/Heikin Ashi too).
      let i = this.bars.findIndex((b) => b.time > pt.time) - 1;
      if (i < 0) i = this.bars.length - 1;
      ind.params = { ...ind.params, [pick.key]: this.bars[i].time };
      this.app.pendingAnchor = null;
      this.app.setTool("cursor");
      this.render(false);
      this.app.persist();
      this.app.toast("Anchored.");
      return;
    }
    if (tool === "replay-pick") {
      const pt = this.pointAt(p);
      if (!pt) return;
      // map the clicked time back to the raw bars (works for Renko/Heikin Ashi too)
      let i = this.bars.findIndex((b) => b.time > pt.time) - 1;
      if (i < 0) i = this.bars.length - 1;
      this.app.setTool("cursor");
      this.startReplay(Math.max(1, i));
      return;
    }
    if (tool === "cursor") {
      if (!p.point || p.paneIndex) return;
      this.selectDrawing(this.drawings.hitTest(p.point.x, p.point.y));
      return;
    }
    const def = TOOL_BY_ID[tool];
    const d = this.drawings;
    const pt = this.drawingPoint(this.pointAt(p), d.temp?.points.slice(0, -1) || [], p.mods);
    if (!def || !pt) return;
    if (def.input === "path" && d.temp?.points.length > 250) return;
    if (!d.temp) {
      d.temp = this.applyToolDefaults({ id: newUid(), type: tool, points: [pt] });
      if (def.points > 1) d.temp.points.push({ ...pt });
    } else {
      d.temp.points[d.temp.points.length - 1] = pt;
      if (def.input === "path" || d.temp.points.length < def.points) d.temp.points.push({ ...pt });
      else return this.commitDrawing(d.temp);
    }
    if (def.points === 1) return this.commitDrawing(d.temp);
    d.update();
  }

  drawingPoint(raw, anchors, mods) {
    const type = this.app.tool, a = anchors[0];
    const pt = this.adjustPoint(raw, anchors.at(-1), mods);
    if (!pt || !a) return pt;
    if (type === "long" || type === "short") {
      const side = (type === "long" ? 1 : -1) * (anchors.length === 1 ? -1 : 1);
      pt.price = a.price + side * (Math.abs(pt.price - a.price) || Math.abs(a.price) * 0.01);
      if (anchors.length === 2) pt.time = anchors[1].time;
    }
    if (type === "gann-fixed") this.squarePoint(pt, a);
    return pt;
  }

  squarePoint(pt, anchor) {
    const base = this.main.priceToCoordinate(anchor.price), end = this.main.priceToCoordinate(pt.price);
    const x0 = this.timeToX(anchor.time), x1 = this.timeToX(pt.time);
    if (base == null || end == null || x0 == null || x1 == null || x0 === x1) return;
    pt.price = this.main.coordinateToPrice(base + (Math.sign(end - base) || -1) * Math.abs(x1 - x0)) ?? pt.price;
  }

  finishPath() {
    const item = this.drawings.temp, def = TOOL_BY_ID[item?.type];
    if (def?.input !== "path") return false;
    if (item.points.length - 1 < def.points) {
      this.app.toast(`Add at least ${def.points} points first.`);
      return true;
    }
    item.points.pop();
    this.commitDrawing(item);
    return true;
  }

  commitDrawing(item) {
    const d = this.drawings, symbol = this.drawingSymbol || this.cfg.symbol;
    d.temp = null;
    d.update();
    if (item.type === "bars-pattern") {
      item.pattern = capturePattern(this.shown, item.points[0].time, item.points[1].time);
      item.patternStep = this.step;
      if (!item.pattern.length) {
        this.flushPendingLiveSync();
        return this.app.toast("Select a range with candles.");
      }
    }
    if (["avwap", "volume-anchor"].includes(item.type)) {
      const [from] = barBounds(this.shown, item.points[0].time);
      if (from >= this.shown.length) {
        this.flushPendingLiveSync();
        return this.app.toast("Anchor the tool on a bar with market data.");
      }
      item.points[0].time = this.shown[from].time;
    }
    if (["long", "short"].includes(item.type)) {
      const def = this.app.settings.positionDefaults || {};
      if (item.rr == null) item.rr = Number(def.rr) || 2;
      if (item.accountBalance == null) item.accountBalance = Number(def.accountBalance) || 10000;
      if (item.riskPct == null) item.riskPct = Number(def.riskPct) || 1;
      if (item.spreadPips == null) item.spreadPips = Number(def.spreadPips) || 0;
      if (item.lockRr == null) item.lockRr = Boolean(def.lockRr);
      if (item.showRMultiples == null) item.showRMultiples = def.showRMultiples !== false;
      if (item.lockRr && item.points?.length >= 2) {
        const tp = enforceLockedRr({ side: item.type, entry: item.points[0].price, stop: item.points[1].price, rr: item.rr });
        if (item.points[2]) item.points[2].price = tp;
        else item.points.push({ time: item.points[1].time, price: tp });
      }
    }
    const save = (next) => {
      if (symbol !== (this.drawingSymbol || this.cfg.symbol) || !this.app.panes.includes(this)) {
        this.flushPendingLiveSync();
        return;
      }
      this.applyToolDefaults(next);
      d.items.push(next);
      this.selectDrawing(next);
      this.app.saveDrawings(symbol, d.items);
      if (!this.app.settings.stayInDrawMode) this.app.setTool("cursor");
      this.flushPendingLiveSync();
    };
    if (["text", "table", "image", "link"].includes(TOOL_BY_ID[item.type].input))
      editDrawing(this.app, item, { creating: true, save, cancel: () => { this.app.setTool("cursor"); this.flushPendingLiveSync(); } });
    else save(item);
  }

  applyToolDefaults(item) {
    const def = this.app.settings?.drawingDefaults?.[item?.type];
    if (!def || typeof def !== "object") return item;
    for (const [k, v] of Object.entries(def)) {
      if (item[k] === undefined && v !== undefined) {
        item[k] = Array.isArray(v) ? [...v] : (v && typeof v === "object" ? { ...v } : v);
      }
    }
    return item;
  }

  editSelectedDrawing(item = this.drawings.selected) {
    const d = this.drawings, symbol = this.drawingSymbol || this.cfg.symbol;
    if (!item) return this.app.toast("Click a drawing first to select it.");
    if (item.locked) return this.app.toast("Unlock this drawing to edit it.");
    this.selectDrawing(item);
    editDrawing(this.app, item, { save: (next) => {
      if (symbol !== (this.drawingSymbol || this.cfg.symbol) || !d.items.includes(item) || item.locked) return;
      for (const k of Object.keys(item)) {
        if (!(k in next)) delete item[k];
      }
      Object.assign(item, next);
      d.update();
      this.drawingToolbar?.sync(item);
      this.app.saveDrawings(symbol, d.items);
    } });
  }

  duplicateSelectedDrawing(item = this.drawings.selected) {
    const d = this.drawings, symbol = this.drawingSymbol || this.cfg.symbol;
    if (!item) return null;
    const prices = (item.points || []).map((p) => Number(p.price)).filter(Number.isFinite);
    const base = prices.length ? prices[0] : 1;
    const vis = this.shown?.length ? this.shown : [];
    let span = Math.abs(base) * 0.008 || 1;
    if (vis.length) {
      let hi = -Infinity, lo = Infinity;
      for (const b of vis.slice(-80)) {
        if (b.high > hi) hi = b.high;
        if (b.low < lo) lo = b.low;
      }
      if (Number.isFinite(hi - lo) && hi > lo) span = (hi - lo) * 0.03;
    }
    const clone = structuredClone(item);
    clone.id = newUid();
    clone.locked = false;
    clone.points = (clone.points || []).map((p) => ({ ...p, price: Number(p.price) - span }));
    d.items.push(clone);
    this.selectDrawing(clone);
    this.app.saveDrawings(symbol, d.items);
    return clone;
  }

  beginTwoPointDrag(e) {
    const def = TOOL_BY_ID[this.app.tool];
    if (e.button !== 0 || def?.points !== 2 || ["path", "stroke"].includes(def.input) || this.drawings.temp) return;
    const event = this.chartEvent(e), first = this.adjustPoint(this.pointAt(event), null, e);
    if (!first) return;
    this.twoPointDrag = { id: e.pointerId, origin: event.point, first, type: def.id, started: false };
  }

  moveTwoPointDrag(e) {
    const drag = this.twoPointDrag;
    if (drag?.id !== e.pointerId) return;
    const event = this.chartEvent(e);
    if (!event.point) return;
    if (!drag.started && Math.hypot(event.point.x - drag.origin.x, event.point.y - drag.origin.y) < 5) return;
    const next = this.drawingPoint(this.pointAt(event), [drag.first], e);
    if (!next) return;
    if (!drag.started) {
      this.app.setActive(this);
      this.chartEl.setPointerCapture(drag.id);
      drag.started = true;
      this.drawings.temp = this.applyToolDefaults({ id: newUid(), type: drag.type, points: [drag.first, next] });
    } else {
      this.drawings.temp.points[1] = next;
    }
    this.drawings.update();
  }

  endTwoPointDrag(e) {
    const drag = this.twoPointDrag;
    if (drag?.id !== e.pointerId) return;
    this.moveTwoPointDrag(e);
    this.twoPointDrag = null;
    if (!drag.started) {
      this.flushPendingLiveSync();
      return; // The ordinary click handler owns click-click placement.
    }
    this.suppressClick = true;
    setTimeout(() => (this.suppressClick = false), 0);
    if (this.chartEl.hasPointerCapture(e.pointerId)) this.chartEl.releasePointerCapture(e.pointerId);
    this.commitDrawing(this.drawings.temp);
  }

  beginStroke(e) {
    if (e.button !== 0 || this.stroke || TOOL_BY_ID[this.app.tool]?.input !== "stroke") return;
    const event = this.chartEvent(e), first = this.pointAt(event);
    if (!first) return;
    e.preventDefault();
    e.stopPropagation();
    this.app.setActive(this);
    this.chartEl.setPointerCapture(e.pointerId);
    this.stroke = { id: e.pointerId, last: event.point };
    this.drawings.temp = this.applyToolDefaults({ id: newUid(), type: this.app.tool, points: [first] });
  }

  addStrokePoint(e) {
    if (this.stroke?.id !== e.pointerId) return;
    const event = this.chartEvent(e), points = this.drawings.temp?.points;
    if (!event.point || !points || points.length >= 1500) return;
    const { x, y } = this.stroke.last;
    if (Math.hypot(x - event.point.x, y - event.point.y) < 2) return;
    const next = this.pointAt(event);
    if (!next) return;
    points.push(next);
    this.stroke.last = event.point;
    this.drawings.update();
  }

  endStroke(e) {
    if (this.stroke?.id !== e.pointerId) return;
    this.addStrokePoint(e);
    const item = this.drawings.temp;
    this.stroke = null;
    this.suppressClick = true;
    setTimeout(() => (this.suppressClick = false), 0);
    if (this.chartEl.hasPointerCapture(e.pointerId)) this.chartEl.releasePointerCapture(e.pointerId);
    if (item?.points.length > 1) this.commitDrawing(item);
    else this.cancelDrawing();
  }

  cancelDrawing() {
    const pointer = this.stroke?.id ?? this.twoPointDrag?.id;
    this.stroke = null;
    this.twoPointDrag = null;
    if (pointer != null && this.chartEl?.hasPointerCapture?.(pointer)) this.chartEl.releasePointerCapture(pointer);
    if (this.drawings?.temp) {
      this.drawings.temp = null;
      this.drawings.update();
    }
    this.flushPendingLiveSync?.();
  }

  // Shift locks the line to 45° steps from `anchor`; Ctrl (Cmd on Mac) snaps to the bar's open, high, low or close.
  adjustPoint(pt, anchor, mods) {
    if (!pt || !mods) return pt;
    let { time, price } = pt;
    if (mods.shiftKey && anchor) {
      const a = { x: this.timeToX(anchor.time), y: this.main.priceToCoordinate(anchor.price) };
      const b = { x: this.timeToX(time), y: this.main.priceToCoordinate(price) };
      if (a.x != null && a.y != null && b.x != null && b.y != null) {
        const c = constrain45(a, b);
        const t = this.timeOfLogical(this.chart.timeScale().coordinateToLogical(c.x));
        const pr = this.main.coordinateToPrice(c.y);
        if (t != null) time = c.axis === "v" ? anchor.time : t;
        if (pr != null) price = c.axis === "h" ? anchor.price : pr;
      }
    }
    const magnetMode = this.app.settings.magnet || "off";
    const forceSnap = Boolean(mods.ctrlKey || mods.metaKey);
    if ((forceSnap || magnetMode !== "off") && this.shown.length) {
      const l = this.logicalOf(time);
      const bar = this.shown[Math.max(0, Math.min(this.shown.length - 1, Math.round(l)))];
      const res = applyMagnetSnap({
        mode: magnetMode,
        force: forceSnap,
        bar,
        price,
        priceToY: (p) => this.main?.priceToCoordinate(p),
      });
      if (res.snapped) {
        time = bar.time;
        price = res.price;
      }
    }
    return { ...pt, time, price };
  }

  // Cursor tool: drag a drawing to move it, or drag one of its points to resize it.
  selectDrawing(item) {
    this.drawings.selected = item || null;
    this.drawings.update();
    this.drawingToolbar?.sync(this.drawings.selected);
    this.app.objectTree?.render({ selectionOnly: true });
  }

  startDrag(e) {
    if (this.loadingSymbol || this.app.tool !== "cursor" || e.button !== 0) return;
    const r = this.chartEl.getBoundingClientRect();
    const x0 = e.clientX - r.left,
      y0 = e.clientY - r.top;
    if (x0 < 0 || x0 > this.chart.timeScale().width() || y0 < 0 || y0 > this.chart.panes()[0].getHeight()) return;
    const d = this.drawings;
    const handle = d.selected ? d.handleAt(d.selected, x0, y0) : -1;
    const item = handle >= 0 ? d.selected : d.hitTest(x0, y0);
    if (!item) return;
    this.selectDrawing(item);
    if (item.locked || this.app.settings?.workspaceLocked) return;
    e.stopPropagation(); // keeps the chart from panning while the drawing moves
    e.preventDefault();
    const symbol = this.drawingSymbol || this.cfg.symbol;
    const orig = item.points.map((p) => ({ ...p }));
    const ts = this.chart.timeScale();
    const move = (ev) => {
      const x = ev.clientX - r.left,
        y = ev.clientY - r.top;
      if (handle >= 0) {
        const pt = this.pointAt({ point: { x, y }, logical: ts.coordinateToLogical(x) });
        const anchor = orig[handle === 0 ? 1 : 0];
        if (pt) {
          const next = this.adjustPoint(pt, anchor, ev);
          if (item.type === "gann-fixed") this.squarePoint(next, anchor);
          if (handle > 0 && ["long", "short"].includes(item.type)) {
            const entry = item.points[0], side = (item.type === "long" ? 1 : -1) * (handle === 1 ? -1 : 1);
            next.price = entry.price + side * Math.abs(entry.price - next.price);
            if (handle === 2) {
              next.time = item.points[1].time;
              if (item.lockRr) {
                const stopDist = Math.abs(entry.price - item.points[1].price);
                if (stopDist > 0) item.rr = Math.max(0.1, Number((Math.abs(next.price - entry.price) / stopDist).toFixed(2)));
              }
            }
            if (handle === 1 && item.points[2]) {
              item.points[2].time = next.time;
              if (item.lockRr) {
                item.points[2].price = enforceLockedRr({ side: item.type, entry: entry.price, stop: next.price, rr: item.rr || 2 });
              }
            }
          }
          item.points[handle] = next;
          if (handle === 0 && ["long", "short"].includes(item.type) && item.lockRr && item.points[1] && item.points[2]) {
            item.points[2].price = enforceLockedRr({ side: item.type, entry: next.price, stop: item.points[1].price, rr: item.rr || 2 });
          }
        }
      } else {
        item.points = orig.map((p) => {
          const time = this.timeOfLogical(ts.coordinateToLogical(this.timeToX(p.time) + x - x0));
          const price = this.main.coordinateToPrice(this.main.priceToCoordinate(p.price) + y - y0);
          return time == null || price == null ? p : { ...p, time, price };
        });
      }
      d.update();
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      if (item.points.some((p, i) => p.time !== orig[i].time || p.price !== orig[i].price)) {
        if (item.type === "bars-pattern" && (handle === 0 || handle === 1)) {
          const pattern = capturePattern(this.shown, item.points[0].time, item.points[1].time);
          if (pattern.length) {
            item.pattern = pattern;
            item.patternStep = this.step;
          }
        }
        this.app.saveDrawings(symbol, d.items);
        d.update();
      }
      this.finishDrawingDrag = null;
      this.flushPendingLiveSync();
    };
    this.finishDrawingDrag = up;
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  deleteSelectedDrawing() {
    const d = this.drawings;
    if (!d.selected) return false;
    if (d.selected.locked) {
      this.app.toast("Unlock this drawing to delete it.");
      return true;
    }
    d.items = d.items.filter((x) => x !== d.selected);
    d.selected = null;
    d.update();
    this.drawingToolbar?.sync(null);
    this.app.saveDrawings(this.drawingSymbol || this.cfg.symbol, d.items);
    return true;
  }

  clearDrawings() {
    this.cancelDrawing();
    this.drawings.items = this.drawings.items.filter((d) => d.locked);
    this.drawings.selected = null;
    this.drawings.temp = null;
    this.drawings.update();
    this.drawingToolbar?.sync(null);
    this.app.saveDrawings(this.drawingSymbol || this.cfg.symbol, this.drawings.items);
  }

  setInteractive(on) {
    this.chart.applyOptions({ handleScroll: on, handleScale: on });
    this.chartEl.classList.toggle("drawing-mode", !on);
    if (on) this.cancelDrawing();
  }

  // ---------- live updates ----------
  // Multiplexed WebSocket (/api/v1/ws) pushes live forming-bar ticks when supported by the
  // active feed, with strict datasetKey matching (never stitches across venues). HTTP polling
  // stays active as gap backfill and primary transport for REST-only feeds.
  startLive(session = null) {
    if (this.replay || this.disposed) return;
    if (!session) {
      this.stopLive();
      session = this.feedSession = { symbol: this.cfg.symbol, tf: this.cfg.tf, provider: this.sourceProvider(), controller: new AbortController() };
    }
    if (!this.isCurrentFeed(session) || this.feedSnapshot?.issue === "OANDA_TOKEN_REQUIRED") return;
    if (!this.streamUnsub) {
      if (!this.streamKey) this.streamKey = `pane-${this.cfg.id || Math.random().toString(36).slice(2, 10)}`;
      this.streamUnsub = stream.subscribe(
        this.streamKey,
        { symbol: session.symbol, tf: session.tf, ...(session.provider ? { provider: session.provider } : {}) },
        (ev) => this.onStreamEvent(session, ev),
      );
    }
    if (!this.countdownTimer && this.legendEl) {
      this.countdownTimer = setInterval(() => {
        if (this.disposed || this.replay) return;
        const el = this.legendEl?.querySelector("[data-countdown]");
        if (!el) return;
        const cd = this.barCountdown();
        el.textContent = cd ? ` · ${cd}` : "";
      }, 1000);
      this.countdownTimer.unref?.();
    }
    const feed = this.feedSnapshot?.feed;
    const fast = ["crypto-spot", "tokenized-gold", "perpetual"].includes(feed?.type);
    const slow = feed?.id === "deriv" && feed.type === "spot-metal" && parseTf(session.tf).seconds >= 3600;
    const delay = this.streamLive ? 60000 : fast ? 4000 : slow ? 30000 : 12000;
    this.liveTimer = setTimeout(() => this.poll(session), delay);
    this.liveTimer.unref?.();
  }

  clearBidAskLines() {
    if (this.main && this.bidLine) {
      try { this.main.removePriceLine(this.bidLine); } catch { /* ignore */ }
    }
    if (this.main && this.askLine) {
      try { this.main.removePriceLine(this.askLine); } catch { /* ignore */ }
    }
    this.bidLine = null;
    this.askLine = null;
  }

  updateBidAskLines(bid, ask) {
    if (!this.app.settings.showBidAsk || !this.main) {
      this.clearBidAskLines();
      return;
    }
    const look = this.lookNow || this.look();
    if (Number.isFinite(bid)) {
      if (!this.bidLine) {
        this.bidLine = this.main.createPriceLine({
          price: bid, color: look.up, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: "Bid",
        });
      } else {
        this.bidLine.applyOptions({ price: bid });
      }
    }
    if (Number.isFinite(ask)) {
      if (!this.askLine) {
        this.askLine = this.main.createPriceLine({
          price: ask, color: look.down, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: "Ask",
        });
      } else {
        this.askLine.applyOptions({ price: ask });
      }
    }
  }

  async maybeLoadOlder(range) {
    if (!range || range.from >= 20 || this.loadingSymbol || this.loadingOlder || this.historyExhausted || this.replay || this.disposed) return;
    if (!this.bars.length || !this.feedSnapshot?.feed || isStockPricePreview(this.feedSnapshot.feed)) return;
    const session = this.feedSession;
    if (!this.isCurrentFeed(session)) return;
    const oldest = this.bars[0].time;
    this.loadingOlder = true;
    try {
      const res = await api.candles(session.symbol, session.tf, 500, {
        before: oldest,
        fetch: true,
        provider: session.provider,
        extended: Boolean(this.app.settings.extendedHours),
        signal: session.controller.signal,
      });
      if (!this.isCurrentFeed(session)) return;
      if (!res?.feed || datasetKey(res.feed) !== datasetKey(this.feedSnapshot.feed)) return;
      const older = (res.candles || []).filter((b) => b.time < oldest);
      if (!older.length) {
        this.historyExhausted = true;
        return;
      }
      const prevRange = this.chart.timeScale().getVisibleLogicalRange();
      this.bars = older.concat(this.bars);
      this.feedSnapshot = { ...this.feedSnapshot, candles: this.bars };
      this.render(false);
      if (prevRange) {
        this.chart.timeScale().setVisibleLogicalRange({
          from: prevRange.from + older.length,
          to: prevRange.to + older.length,
        });
      }
    } catch {
      /* ignore transient scroll-back errors */
    } finally {
      this.loadingOlder = false;
    }
  }

  isActivelyDrawing() {
    return Boolean(this.drawings?.temp || this.stroke || this.twoPointDrag || this.finishDrawingDrag);
  }

  deferLiveSync(needRender = false, delta = 0) {
    const prev = this.pendingLiveSync;
    this.pendingLiveSync = {
      render: Boolean(prev?.render || needRender),
      delta: Math.max(prev?.delta || 0, delta || 0),
    };
  }

  flushPendingLiveSync() {
    if (!this.pendingLiveSync || this.isActivelyDrawing() || this.disposed || this.replay) return;
    const pending = this.pendingLiveSync;
    this.pendingLiveSync = null;
    if (pending.render) this.render(false);
    else this.applyLiveUpdate(pending.delta);
  }

  applyLiveUpdate(newBarsCount = 0) {
    const transformed = ["heikin", "renko", "linebreak", "range", "kagi", "pnf"].includes(this.displayType());
    if (
      transformed ||
      isStockPricePreview(this.feedSnapshot?.feed) ||
      !this.main ||
      !this.shown?.length ||
      !this.bars?.length ||
      this.bars.length < this.shown.length ||
      this.mainType !== this.displayType() ||
      !!this.volume !== this.showVolume()
    ) {
      return this.render(false);
    }

    const oldLen = this.shown.length;
    this.shown = this.bars;
    const n = this.shown.length;
    this.times = this.shown.map((b) => this.toChart(b.time));
    const startIdx = Math.max(0, oldLen - 1);

    try {
      for (let i = startIdx; i < n; i++) {
        const b = this.shown[i];
        this.main.update(this.pointFor(b));
        this.volume?.update(this.volPoint(b));
      }

      if (this.cfg.indicators?.length) {
        this.indResults ||= {};
        this.mtf ||= {};
        const byUid = new Map(this.cfg.indicators.map((x) => [x.uid, x]));
        const depth = (x, seen = new Set()) => {
          const src = String(x.params?.source || "");
          if (!src.startsWith("ind:") || seen.has(x.uid)) return 0;
          seen.add(x.uid);
          const parent = byUid.get(src.split(":")[1]);
          return parent ? 1 + depth(parent, seen) : 0;
        };
        const ordered = [...this.cfg.indicators].sort((x, y) => depth(x) - depth(y));
        const timeAt = (i) => (i < n ? this.times[i] : this.times[n - 1] + (i - n + 1) * this.step);

        for (const ind of ordered) {
          const def = BY_ID[ind.id];
          if (!def) continue;
          let res;
          try { res = this.computeIndicator(ind, this.shown); } catch (e) { res = { error: e.message }; }
          this.indResults[ind.uid] = res;
          if (ind.hidden) continue;
          if (newBarsCount > 0 && (res.waves || res.barColors || res.volumeProfile || res.rangeProfile || res.sessionProfile)) {
            return this.render(false);
          }
          const outs = def.outputs.filter((o) => Array.isArray(res[o.key]));
          if (!outs.length) continue;
          const seriesList = this.indSeries?.get(ind.uid);
          if (!seriesList || seriesList.length !== outs.length) return this.render(false);

          for (let k = 0; k < outs.length; k++) {
            const out = outs[k];
            const s = seriesList[k];
            const vals = res[out.key];
            const canIncremental = !res.breaks && vals.slice(startIdx, n).every((v) => Number.isFinite(v));
            let updated = false;
            if (canIncremental) {
              try {
                for (let i = startIdx; i < n; i++) {
                  const pt = out.kind === "histogram"
                    ? (res.colors ? { time: timeAt(i), value: vals[i], color: res.colors[i] } : { time: timeAt(i), value: vals[i] })
                    : { time: timeAt(i), value: vals[i] };
                  s.update(pt);
                }
                updated = true;
              } catch {
                updated = false;
              }
            }
            if (!updated) {
              s.setData(out.kind === "histogram" ? histData(vals, res.colors, timeAt, n) : lineData(vals, res.breaks, timeAt, n));
            }
          }
        }
      }

      this.sessionBreaks?.update?.();
      this.drawings?.update?.();
      this.updateLegend();
    } catch {
      this.render(false);
    }
  }

  onStreamEvent(session, ev) {
    if (!this.isCurrentFeed(session)) return;
    if (ev.type === "subscribed") {
      this.streamLive = Boolean(ev.streamable);
      if (this.missedHistory(ev.history)) this.poll(session, true);
      return;
    }
    if (ev.type === "status") {
      const live = ev.state === "live";
      const changed = live !== Boolean(this.streamLive);
      this.streamLive = live;
      // The waiting poll may be a minute away. Without the stream, prices would sit still until then;
      // with the stream back, bars missed in between would.
      if (changed && this.liveTimer) {
        clearTimeout(this.liveTimer);
        this.liveTimer = setTimeout(() => this.poll(session), 1000);
        this.liveTimer.unref?.();
      }
      return;
    }
    if (ev.type !== "bar" || !ev.bar) return;
    const isMt5Bootstrap = ev.feed?.id === "mt5-bridge" && (!this.bars.length || this.feedSnapshot?.feed?.id === "unavailable");
    if (isMt5Bootstrap) {
      if (ev.feed.requested === this.cfg.symbol && ev.feed.tf === this.cfg.tf) {
        this.applyFeed({
          symbol: this.cfg.symbol,
          tf: this.cfg.tf,
          provider: ev.feed.venue || "MT5 Local",
          feed: ev.feed,
          candles: [ev.bar],
          notes: [`Local MetaTrader 5 bridge feed (${ev.feed.venue || "MT5 Local"}).`],
          verifiedAt: new Date().toISOString(),
        }, true);
        if (ev.bid != null || ev.ask != null) this.updateBidAskLines(ev.bid, ev.ask);
        this.poll(session);
      }
      return;
    }
    if (!this.feedSnapshot?.feed) return;
    const sameDataset = datasetKey(ev.feed) === datasetKey(this.feedSnapshot.feed) ||
      (ev.feed?.id === "mt5-bridge" && this.feedSnapshot.feed.id === "mt5-bridge" &&
        ev.feed.requested === this.feedSnapshot.feed.requested && ev.feed.tf === this.feedSnapshot.feed.tf);
    if (!sameDataset) return;
    if (ev.feed?.id === "mt5-bridge" && ev.feed.clock !== this.feedSnapshot.feed.clock) {
      // The broker's time zone has just been worked out, so every candle time changes: load them again.
      if (this.clockReload !== ev.feed.clock) {
        this.clockReload = ev.feed.clock;
        this.app.refreshState?.(); // drawings moved with the candles
        this.poll(session);
      }
      return;
    }
    this.clockReload = null;
    if (ev.reload) this.poll(session, true); // the bridge filled in bars from before this one
    if (ev.bid != null || ev.ask != null) this.updateBidAskLines(ev.bid, ev.ask);
    const bar = ev.bar;
    const last = this.bars.at(-1);
    if (!last || bar.time < last.time) return;
    const isNewBar = bar.time > last.time;
    const limit = this.app.settings.bars || 3000;
    let rolledFront = false;
    if (isNewBar) {
      const next = [...this.bars, bar];
      if (next.length > limit) {
        next.shift();
        rolledFront = true;
      }
      this.bars = next;
    } else {
      this.bars[this.bars.length - 1] = bar;
    }
    this.feedSnapshot = {
      ...this.feedSnapshot,
      failed: false,
      verifiedAt: new Date().toISOString(),
      candles: this.bars,
    };
    this.app.onPrice?.(this.cfg.symbol, bar.close);

    if (this.isActivelyDrawing()) {
      this.deferLiveSync(rolledFront, isNewBar ? 1 : 0);
      this.updateLegend();
      return;
    }
    if (rolledFront) this.render(false);
    else this.applyLiveUpdate(isNewBar ? 1 : 0);
  }

  // Whether an MT5 bridge has sent older bars since this chart read its own.
  missedHistory(mark) {
    return Boolean(mark && this.feedSnapshot?.feed?.id === "mt5-bridge" && mark !== this.feedSnapshot.history);
  }

  async poll(session, full = false) {
    if (!this.isCurrentFeed(session)) return;
    clearTimeout(this.liveTimer);
    this.liveTimer = null;
    const limit = this.app.settings.bars || 3000;
    const last = this.bars.at(-1)?.time;
    const seconds = parseTf(session.tf).seconds;
    const now = Date.now() / 1000, active = this.feedSnapshot?.feed;
    const want = full ? limit : last && marketClosed(active?.type, now, active?.id) ? 10 :
      last ? Math.min(limit, Math.max(10, Math.ceil((now - last) / seconds) + 3)) : limit;
    const read = (count) => api.candles(session.symbol, session.tf, count, { chart: true, provider: session.provider, extended: Boolean(this.app.settings.extendedHours), signal: session.controller.signal });
    const asked = new Set(this.bars);
    try {
      let result = await read(want);
      if (!this.isCurrentFeed(session)) return;
      const prior = this.feedSnapshot?.feed;
      if (want < limit && !result.failed && this.missedHistory(result.history)) {
        full = true;
        result = await read(limit);
        if (!this.isCurrentFeed(session)) return;
      }
      if (full && !result.failed && prior && result.feed && datasetKey(prior) === datasetKey(result.feed)) {
        // Live prices make this chart look newer than the history it asked for. Only the bars that came in
        // since then really are.
        const since = this.bars.filter((bar) => !asked.has(bar));
        result = { ...result, candles: mergeCandles(result.candles, since), verifiedAt: new Date().toISOString() };
      }
      if (!result.failed && want < limit && prior && result.feed && datasetKey(prior) !== datasetKey(result.feed)) {
        result = await read(limit);
        if (!this.isCurrentFeed(session)) return;
      }
      this.applyFeed(result, false);
    } catch {
      if (this.isCurrentFeed(session)) this.feedFailure("Could not refresh candles. Retrying automatically.");
    } finally {
      if (this.isCurrentFeed(session)) this.startLive(session);
    }
  }

  stopLive() {
    clearTimeout(this.liveTimer);
    this.liveTimer = null;
    clearInterval(this.countdownTimer);
    this.countdownTimer = null;
    this.streamUnsub?.();
    this.streamUnsub = null;
    this.streamLive = false;
    this.feedSession?.controller.abort();
    this.feedSession = null;
  }

  feedFailure(message) {
    if (this.feedSnapshot) this.feedSnapshot = { ...this.feedSnapshot, failed: true, notes: [message] };
    this.notes = [message];
    if (!this.bars.length) this.showMsg(message);
    this.updateLegend();
  }

  // Times saved in this chart's indicators, such as an anchored VWAP's start, are in UTC. On MT5 charts from
  // before the broker's clock was known they are still in the broker's time, and a corrected clock moves the
  // candles again: `utcAnchors` keeps the clock they were moved with, or true if they never needed it.
  settleAnchors(feed) {
    const was = this.cfg.utcAnchors;
    if (feed?.id !== "mt5-bridge") { this.cfg.utcAnchors = was || true; return; }
    const same = was?.venue === feed.venue && !!was, clock = feed.clock || "", to = parseClockTag(clock);
    if (same ? was.clock === clock : !to) return;
    this.cfg.utcAnchors = { venue: feed.venue, clock };
    if (was && !same) return;
    let moved = false;
    for (const ind of this.cfg.indicators || []) for (const p of BY_ID[ind.id]?.inputs || []) {
      const time = p.type === "time" ? ind.params?.[p.key] : 0;
      if (!(time > 0)) continue;
      ind.params = { ...ind.params, [p.key]: moveTimes([time], parseClockTag(was?.clock), to)[0] };
      moved = true;
    }
    if (moved) this.app.persist();
  }

  applyFeed(response, resetView) {
    if (response.symbol !== this.cfg.symbol || response.tf !== this.cfg.tf) return;
    const before = this.feedSnapshot;
    const current = reconcileFeed(before, response, this.app.settings.bars || 3000);
    if (!current || current === before) return;
    const changedFeed = !before?.feed || datasetKey(before.feed) !== datasetKey(current.feed);
    if (changedFeed) {
      this.mtf = {};
      this.mtfLoading = {};
    }
    this.feedSnapshot = current;
    this.settleAnchors(current.feed);
    this.provider = current.provider;
    this.notes = current.notes || [];
    this.bars = current.candles;
    const prevCandles = before?.candles || [];
    const changed = changedFeed || this.bars.length !== prevCandles.length || this.bars.some((bar, i) => {
      const prev = prevCandles[i];
      return ["time", "open", "high", "low", "close", "volume"].some((k) => bar[k] !== prev[k]);
    });
    if (this.bars.length) {
      this.showMsg("");
      if (!current.failed && !isStockPricePreview(current.feed))
        this.app.onPrice?.(this.cfg.symbol, this.bars.at(-1).close);
    } else this.showMsg(this.notes[0] || "No data for this symbol and timeframe.", current);
    if (!changed) {
      this.updateLegend();
      return;
    }
    if (!this.bars.length && !prevCandles.length && !resetView) {
      this.updateLegend();
      return;
    }
    const delta = this.bars.length - prevCandles.length;
    const isTailUpdate = !resetView && !changedFeed && prevCandles.length > 0 && delta >= 0 && delta <= 10 &&
      this.bars[0]?.time === prevCandles[0]?.time &&
      prevCandles.slice(0, -1).every((prev, i) => {
        const b = this.bars[i];
        return ["time", "open", "high", "low", "close", "volume"].every((k) => b?.[k] === prev[k]);
      });
    // A background poll must NEVER reset the user's viewport once candles are already on screen.
    const shouldResetViewport = Boolean(resetView || (!prevCandles.length && this.bars.length));
    if (this.isActivelyDrawing()) {
      this.deferLiveSync(!isTailUpdate || shouldResetViewport, Math.max(0, delta));
      this.updateLegend();
      return;
    }
    if (isTailUpdate) this.applyLiveUpdate(delta);
    else this.render(shouldResetViewport);
  }


  // ---------- bar replay ----------
  clearReplayPriceLines() {
    if (this.main && Array.isArray(this.replayLines)) {
      for (const line of this.replayLines) {
        try { this.main.removePriceLine(line); } catch { /* ignore */ }
      }
    }
    this.replayLines = [];
  }

  syncReplayPriceLines() {
    this.clearReplayPriceLines();
    if (!this.replay || !this.main) return;
    const session = this.app.activeReplaySession?.();
    if (!session) return;
    const open = (session.positions || []).filter((p) => !p.symbol || p.symbol === this.cfg.symbol);
    for (const pos of open) {
      const tag = pos.status === "pending" ? `${pos.side.toUpperCase()} ${pos.orderType.toUpperCase()}` : `${pos.side.toUpperCase()} ${pos.size}`;
      this.replayLines.push(this.main.createPriceLine({
        price: pos.entry,
        color: pos.side === "long" ? "#2962ff" : "#f7a600",
        lineWidth: 1,
        lineStyle: pos.status === "pending" ? 2 : 0,
        axisLabelVisible: true,
        title: tag,
      }));
      if (pos.sl != null) {
        this.replayLines.push(this.main.createPriceLine({
          price: pos.sl,
          color: "#f23645",
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: "SL",
        }));
      }
      if (pos.tp != null) {
        this.replayLines.push(this.main.createPriceLine({
          price: pos.tp,
          color: "#089981",
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: "TP",
        }));
      }
    }
  }

  replayJumpSession(sessionId) {
    if (!this.replay) return;
    const target = findNextSessionBar(this.bars, this.replay.index, sessionId);
    if (target < 0) {
      this.app.toast(`No later ${sessionId.toUpperCase()} session open in loaded bars.`);
      return;
    }
    if (this.replay.playing) this.toggleReplay();
    // Advance bar-by-bar silently through replay journal so pending fills & SL/TP evaluate accurately.
    for (let i = this.replay.index + 1; i <= target; i++) {
      this.replay.index = i;
      this.app.onReplayBar?.(this, this.bars[i]);
    }
    this.render(false);
    this.syncReplayPriceLines();
  }

  startReplay(index) {
    this.stopLive();
    this.replay = {
      index: Math.max(1, Math.min(index, this.bars.length - 1)),
      playing: false,
      speed: 2,
    };
    let bar = this.el.querySelector(".replay-bar");
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "replay-bar";
      bar.innerHTML = `<span class="hint">Replay</span>
        <button data-r="back" aria-label="Step back" title="Step back (Shift+←)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 6l-6 6 6 6M19 6l-6 6 6 6"/></svg></button>
        <button data-r="play" aria-label="Play or pause" title="Play / pause (Shift+Space)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5l12 7-12 7z"/></svg></button>
        <button data-r="fwd" aria-label="Step forward" title="Step forward (Shift+→)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 6l6 6-6 6M5 6l6 6-6 6"/></svg></button>
        <select data-r="speed" title="Replay speed"><option value="0.5">0.5x</option><option value="1">1x</option><option value="2" selected>2x</option><option value="5">5x</option><option value="10">10x</option></select>
        <span class="r-sep"></span>
        <button data-r="sess-asia" title="Jump to next Asia Open (00:00 UTC)">Asia</button>
        <button data-r="sess-london" title="Jump to next London Open (08:00 UTC)">London</button>
        <button data-r="sess-ny" title="Jump to next NY Open (13:00 UTC)">NY</button>
        <span class="r-sep"></span>
        <button data-r="buy" class="r-buy" title="Place Replay Long">Buy</button>
        <button data-r="sell" class="r-sell" title="Place Replay Short">Sell</button>
        <button data-r="journal" title="Open Replay Journal & Prop-Firm Stats">Journal</button>
        <button data-r="pick" title="Pick a new start bar">Jump…</button>
        ${this.app.panes.length > 1 ? `<label class="hint" title="Replay every chart in the layout to the same moment"><input type="checkbox" data-r="sync" ${this.app.settings.syncReplay ? "checked" : ""}> Sync</label>` : ""}
        <button data-r="exit" title="Back to live">Exit</button>`;
      this.el.appendChild(bar);
      bar.addEventListener("click", (e) => {
        const r = e.target.closest("[data-r]")?.dataset.r;
        if (r === "back") this.replayStep(-1);
        if (r === "fwd") this.replayStep(1);
        if (r === "play") this.toggleReplay();
        if (r === "sess-asia") this.replayJumpSession("asia");
        if (r === "sess-london") this.replayJumpSession("london");
        if (r === "sess-ny") this.replayJumpSession("ny");
        if (r === "buy") this.app.panels?.openReplayOrderDialog?.("long", this);
        if (r === "sell") this.app.panels?.openReplayOrderDialog?.("short", this);
        if (r === "journal") this.app.panels?.showBottom?.("journal");
        if (r === "pick") this.app.setTool("replay-pick");
        if (r === "exit") this.stopReplay();
      });
      const sync = bar.querySelector('[data-r="sync"]');
      if (sync)
        sync.onchange = (e) => {
          this.app.settings.syncReplay = e.target.checked;
          this.app.persist();
          if (e.target.checked) this.app.onReplayStart?.(this);
          else this.app.onReplayStop?.(this, { keepSelf: true });
        };
      bar.querySelector('[data-r="speed"]').onchange = (e) => {
        this.replay.speed = Number(e.target.value);
        if (this.replay.playing) {
          this.toggleReplay();
          this.toggleReplay();
        }
      };
    }
    this.render(false);
    this.app.onReplayStart?.(this);
  }

  // Follow another chart's replay: show only the bars that had finished by `endTime`.
  replayTo(endTime) {
    const sec = parseTf(this.cfg.tf).seconds;
    let i = this.bars.length - 1;
    while (i > 0 && this.bars[i].time + sec > endTime) i--;
    if (!this.replay) {
      this.stopLive();
      this.replay = { index: i, playing: false, speed: 2, follower: true };
      this.el.querySelector(".replay-bar")?.remove();
      const tag = document.createElement("div");
      tag.className = "replay-bar follower";
      tag.innerHTML = '<span class="hint">Synced replay</span>';
      this.el.appendChild(tag);
    } else this.replay.index = i;
    this.render(false);
  }

  replayStep(dir) {
    if (!this.replay) return;
    const next = this.replay.index + dir;
    if (next < 1 || next >= this.bars.length) {
      if (this.replay.playing) this.toggleReplay();
      return;
    }
    this.replay.index = next;
    this.render(false);
    this.app.onReplayBar?.(this, this.bars[next]);
  }

  toggleReplay() {
    if (!this.replay) return;
    this.replay.playing = !this.replay.playing;
    clearInterval(this.replayTimer);
    if (this.replay.playing)
      this.replayTimer = setInterval(
        () => this.replayStep(1),
        1000 / this.replay.speed,
      );
    const btn = this.el.querySelector('[data-r="play"]');
    if (btn)
      btn.innerHTML = this.replay.playing
        ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14"/></svg>'
        : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5l12 7-12 7z"/></svg>';
  }

  stopReplay() {
    clearInterval(this.replayTimer);
    const wasFollower = this.replay?.follower;
    this.replay = null;
    this.clearReplayPriceLines();
    this.el.querySelector(".replay-bar")?.remove();
    this.render(true);
    this.startLive();
    if (!wasFollower) this.app.onReplayStop?.(this);
  }

  // ---------- export ----------
  screenshot() {
    const canvas = this.chart.takeScreenshot(true);
    const ctx = canvas.getContext("2d");
    ctx.font = "600 14px -apple-system, Segoe UI, Roboto, sans-serif";
    ctx.fillStyle = css("--text");
    ctx.fillText(`${ticker(this.cfg.symbol)} · ${this.cfg.tf}`, 12, 22);
    return canvas;
  }

  destroy() {
    this.disposed = true;
    this.finishDrawingDrag?.();
    this.cancelDrawing();
    this.stopLive();
    clearInterval(this.replayTimer);
    this.unmountWatermark?.();
    this.drawingToolbar?.destroy();
    this.chart.remove();
  }
}
