import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { DrawingLayer } from "../public/js/drawings.js";
import { containingBarBounds, drawingGeometry } from "../public/js/drawing-geometry.js";

globalThis.window = {
  LightweightCharts: {
    PriceScaleMode: { Normal: 0, Logarithmic: 1, Percentage: 2, IndexedTo100: 3 },
    LineStyle: { Solid: 0, Dotted: 1, Dashed: 2 },
    LineSeries: "Line",
    HistogramSeries: "Histogram",
    CandlestickSeries: "Candlestick",
  },
};
globalThis.getComputedStyle = () => ({ getPropertyValue: () => "#2962ff" });

const { ChartPane } = await import("../public/js/chart.js");
const { App } = await import("../public/js/app.js");
globalThis.document = { documentElement: {} };

function makeBars(startSec, count, stepSec, basePrice = 2650) {
  return Array.from({ length: count }, (_, i) => {
    const open = basePrice + Math.sin(i / 5) * 4 + i * 0.05;
    const close = open + ((i % 3) - 1) * 1.2;
    return {
      time: startSec + i * stepSec,
      open,
      high: Math.max(open, close) + 2,
      low: Math.min(open, close) - 2,
      close,
      volume: 100 + (i % 50) * 5,
    };
  });
}

test("MT5 bridge streams live WebSocket ticks, preserves broker venue, resamples timeframes, and patches EA port", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "meno-mt5-live-"));
  const prevData = process.env.QT_DATA_DIR;
  const prevOffline = process.env.QT_OFFLINE;
  const prevWeb = process.env.MENO_WEB_MODE;

  process.env.QT_DATA_DIR = tmpDir;
  process.env.QT_OFFLINE = "1";
  delete process.env.MENO_WEB_MODE;

  const { start } = await import(`../server.js?mt5Live=${Date.now()}`);
  const { server, port } = await start(0);
  const base = `http://127.0.0.1:${port}`;
  const H = { "Content-Type": "application/json", "x-qt": "1" };

  let ws;
  t.after(() => {
    try { ws?.close(); } catch {}
    try { server.closeAllConnections?.(); } catch {}
    try { server.close(); } catch {}
    if (prevData === undefined) delete process.env.QT_DATA_DIR;
    else process.env.QT_DATA_DIR = prevData;
    if (prevOffline === undefined) delete process.env.QT_OFFLINE;
    else process.env.QT_OFFLINE = prevOffline;
    if (prevWeb === undefined) delete process.env.MENO_WEB_MODE;
    else process.env.MENO_WEB_MODE = prevWeb;
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  // 1. EA download injects active server port
  const eaText = await (await fetch(`${base}/api/v1/bridge/ea`)).text();
  assert.ok(eaText.includes(`http://127.0.0.1:${port}`), "EA should contain the running server port");

  // 2. Python bridge script has no undefined base_url inside main()
  const pySrc = fs.readFileSync(path.resolve("examples/mt5/meno_mt5_bridge.py"), "utf8");
  const mainBody = pySrc.slice(pySrc.indexOf("def main():"));
  assert.equal(mainBody.includes("base_url"), false, "meno_mt5_bridge.py main() must use args.url, not undefined base_url");

  // 3. Push 5m bars ONLY with a custom broker name
  const start5m = Math.floor(Date.now() / 1000 / 3600) * 3600 - 3600 * 48; // 48 hours ago, aligned to hour
  const bars5m = makeBars(start5m, 48 * 12, 300, 2640);
  const barRes = await fetch(`${base}/api/v1/bridge/bars`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ symbol: "XAUUSD", tf: "5m", broker: "BrokerZero MT5", bars: bars5m }),
  });
  assert.equal(barRes.status, 201);

  // 4. Subscribe over real WebSocket to MT5:XAUUSD 5m and confirm live push
  ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/ws`);
  const received = [];
  await new Promise((resolve, reject) => {
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: "subscribe", key: "pane-mt5-5m", symbol: "MT5:XAUUSD", tf: "5m" }));
      resolve();
    };
    ws.onerror = reject;
  });
  ws.onmessage = (ev) => {
    try { received.push(JSON.parse(String(ev.data))); } catch {}
  };

  const arrives = async (type) => {
    const find = () => received.find((m) => m.type === type && m.key === "pane-mt5-5m");
    for (let i = 0; i < 400 && !find(); i++) await new Promise((r) => setTimeout(r, 25));
    return find();
  };
  const subMsg = await arrives("subscribed");
  assert.ok(subMsg, "Should receive subscribed ack");
  assert.equal(subMsg.streamable, true, "MT5 must be streamable over local WebSocket");
  assert.equal(subMsg.feed?.venue, "BrokerZero MT5");

  // 5. Push a live tick with default broker ("MT5 Local") -> must keep "BrokerZero MT5" venue and broadcast bar over WS
  const lastTime = bars5m.at(-1).time;
  const tickRes = await fetch(`${base}/api/v1/bridge/tick`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ symbol: "XAUUSD", tf: "5m", bid: 2688.2, ask: 2688.6, time: lastTime + 30 }),
  });
  assert.equal(tickRes.status, 200);

  const barMsg = await arrives("bar");
  assert.ok(barMsg, "MT5 WebSocket client must receive live bar event");
  assert.equal(barMsg.feed.venue, "BrokerZero MT5", "Tick must reuse existing stored broker venue");
  assert.ok(Math.abs(barMsg.bar.close - 2688.4) < 1e-9);
  assert.equal(barMsg.bid, 2688.2);
  assert.equal(barMsg.ask, 2688.6);

  // 6. Switching to 1h (not directly pushed!) resamples stored 5m MT5 bars instead of 404 blank chart
  const h1Res = await fetch(`${base}/api/v1/candles?symbol=MT5:XAUUSD&tf=1h&limit=500&chart=1`);
  assert.equal(h1Res.status, 200);
  const h1 = await h1Res.json();
  assert.equal(h1.failed, undefined);
  assert.equal(h1.symbol, "MT5:XAUUSD");
  assert.equal(h1.tf, "1h");
  assert.equal(h1.feed.id, "mt5-bridge");
  assert.equal(h1.feed.venue, "BrokerZero MT5");
  assert.ok(h1.candles.length >= 47, `Expected >=47 resampled 1h bars, got ${h1.candles.length}`);
});

test("background polls never reset user viewport, preserve manual vertical zoom, and update indicators in-place", () => {
  const pane = Object.create(ChartPane.prototype);
  let visibleRange = { from: 40, to: 100 };
  let rightAutoScale = false;
  let removePaneCalls = 0;
  let removeSeriesCalls = 0;
  let addSeriesCalls = 0;
  let mainSetDataCalls = 0;
  let mainUpdateCalls = 0;
  const indSeriesDataCounts = [];

  const mockSeries = () => ({
    setData(d) { indSeriesDataCounts.push(d.length); },
    update() {},
    createPriceLine() {},
    applyOptions() {},
  });

  pane.app = { settings: { bars: 200, volume: false, look: {} }, persist() {}, onPrice() {} };
  pane.cfg = {
    symbol: "MT5:XAUUSD",
    tf: "5m",
    type: "candles",
    compare: [],
    indicators: [
      { uid: "ema1", id: "ema", params: { length: 10 } },
      { uid: "rsi1", id: "rsi", params: { length: 14 } },
    ],
  };
  pane.indSeries = new Map();
  pane.indResults = {};
  pane.compareSeries = new Map();
  pane.extraMarkers = [];
  pane.vpPrims = [];
  pane.bars = [];
  pane.shown = [];
  pane.times = [];
  pane.mainType = "candles";
  pane.main = {
    applyOptions() {},
    setData() { mainSetDataCalls++; },
    update() { mainUpdateCalls++; },
    attachPrimitive() {},
    detachPrimitive() {},
  };
  pane.markers = { setMarkers() {} };
  pane.drawings = { setOverlays() {}, update() {}, items: [], temp: null };
  pane.sessionBreaks = { update() {} };
  pane.legendEl = { innerHTML: "", onclick: null };
  pane.msgEl = { classList: { toggle() {} }, innerHTML: "" };
  const paneList = [{ getStretchFactor: () => 1, setStretchFactor() {} }];
  pane.chart = {
    applyOptions() {},
    panes: () => paneList,
    removePane() { removePaneCalls++; if (paneList.length > 1) paneList.pop(); },
    removeSeries() { removeSeriesCalls++; },
    addSeries(_cls, _opts, paneIdx = 0) {
      addSeriesCalls++;
      while (paneList.length <= paneIdx) paneList.push({ getStretchFactor: () => 0.28, setStretchFactor() {} });
      return mockSeries();
    },
    priceScale: () => ({
      options: () => ({ autoScale: rightAutoScale }),
      applyOptions(opts) { if (opts && "autoScale" in opts) rightAutoScale = opts.autoScale; },
    }),
    timeScale: () => ({
      getVisibleLogicalRange: () => visibleRange,
      setVisibleLogicalRange: (r) => { visibleRange = r; },
    }),
  };

  const baseBars = makeBars(1730000000, 200, 300, 2650);
  const feed = { id: "mt5-bridge", requested: "MT5:XAUUSD", instrument: "MT5:XAUUSD", venue: "BrokerZero MT5", type: "spot-metal", tf: "5m", delaySeconds: 0 };

  // Initial load resets view to right edge
  pane.applyFeed({ symbol: "MT5:XAUUSD", tf: "5m", provider: "BrokerZero MT5", feed, candles: baseBars, notes: [], verifiedAt: "2026-12-18T10:00:00.000Z" }, true);
  assert.equal(addSeriesCalls, 3); // EMA (1) + RSI (rsi + signal = 2)
  assert.equal(pane.shown.length, 200);

  // User scrolls back into history & disables autoScale (manual vertical zoom)
  visibleRange = { from: 40, to: 100 };
  rightAutoScale = false;
  removePaneCalls = 0;
  removeSeriesCalls = 0;
  addSeriesCalls = 0;
  mainSetDataCalls = 0;

  // Poll 1: penultimate bar volume revised (forces render(false), NOT tail-only update)
  const poll1Bars = structuredClone(baseBars.slice(-10));
  poll1Bars[poll1Bars.length - 2].volume += 15;
  pane.applyFeed({ symbol: "MT5:XAUUSD", tf: "5m", provider: "BrokerZero MT5", feed, candles: poll1Bars, notes: [], verifiedAt: "2026-12-18T10:00:12.000Z" }, false);
  assert.deepEqual(visibleRange, { from: 40, to: 100 }, "Scrolled-back view must NOT jump on poll");
  assert.equal(rightAutoScale, false, "Manual vertical zoom (autoScale: false) must be preserved");
  assert.equal(removePaneCalls, 0, "Indicator sub-panes must NOT be destroyed/recreated on poll");
  assert.equal(addSeriesCalls, 0, "Indicator series must update in-place");

  // Poll 2: 2 new bars arrive at the 200-bar cap (front drops 2 bars!) -> viewport shifts by -2 so same candles stay on screen
  const next2 = makeBars(baseBars.at(-1).time + 300, 2, 300, 2660);
  pane.applyFeed({ symbol: "MT5:XAUUSD", tf: "5m", provider: "BrokerZero MT5", feed, candles: next2, notes: [], verifiedAt: "2026-12-18T10:05:12.000Z" }, false);
  assert.deepEqual(visibleRange, { from: 38, to: 98 }, "Rolling shift at bar cap must keep exact historical candles anchored");
  assert.equal(removePaneCalls, 0, "Still zero pane teardowns");

  // Poll 3: pure forming-bar update -> uses incremental main.update() with zero setData()!
  const beforeSetData = mainSetDataCalls;
  const forming = { ...next2.at(-1), close: next2.at(-1).close + 1.5 };
  pane.applyFeed({ symbol: "MT5:XAUUSD", tf: "5m", provider: "BrokerZero MT5", feed, candles: [forming], notes: [], verifiedAt: "2026-12-18T10:05:24.000Z" }, false);
  assert.equal(mainSetDataCalls, beforeSetData, "Forming bar update must not call main.setData()");
  assert.ok(mainUpdateCalls > 0, "Forming bar update must use incremental main.update()");

  // Poll 4: even if feed venue flips during a background poll, NEVER reset viewport to right edge
  const altFeed = { ...feed, venue: "Backup Broker MT5" };
  pane.applyFeed({ symbol: "MT5:XAUUSD", tf: "5m", provider: "Backup Broker MT5", feed: altFeed, candles: baseBars, notes: [], verifiedAt: "2026-12-18T10:06:00.000Z" }, false);
  assert.ok(visibleRange.to < 150, `Background feed change must not reset scrolled-back viewport (got to=${visibleRange.to})`);
});

test("drawings persist across 5m -> 1h -> 5m timeframe switches, weekend gaps, offscreen anchors, and multi-drawings", () => {
  // 1. containingBarBounds keeps 5m anchors inside a single 1h bar valid on 1h
  const h1Start = 1730016000; // aligned hour
  const h1Bars = makeBars(h1Start, 40, 3600, 2650);
  const [from1h, to1h] = containingBarBounds(h1Bars, h1Start + 3600 * 10 + 900, h1Start + 3600 * 10 + 3000, 3600);
  assert.equal(from1h, 10);
  assert.equal(to1h, 11);

  // 2. step ignores weekend gaps; logicalOf/timeOfLogical round-trip cleanly across a 49-hour weekend gap
  const pane = Object.create(ChartPane.prototype);
  pane.cfg = { symbol: "FX:XAUUSD", tf: "1h", type: "candles" };
  pane.app = { settings: { utc: true } };
  const fri20 = 1730491200; // Fri 20:00 UTC
  const fri21 = fri20 + 3600;
  const sun22 = fri21 + 49 * 3600; // 49h weekend gap!
  const sun23 = sun22 + 3600;
  pane.shown = [
    { time: fri20, open: 2650, high: 2655, low: 2648, close: 2652, volume: 100 },
    { time: fri21, open: 2652, high: 2658, low: 2650, close: 2656, volume: 110 },
    { time: sun22, open: 2657, high: 2662, low: 2655, close: 2660, volume: 90 },
    { time: sun23, open: 2660, high: 2665, low: 2658, close: 2663, volume: 95 },
  ];
  pane.times = pane.shown.map((b) => b.time);

  // Even when last two bars are a weekend gap, step is still 3600 (1h), NOT 49h!
  assert.equal(pane.step, 3600);
  const fri2155 = fri21 + 55 * 60;
  const lGap = pane.logicalOf(fri2155);
  assert.ok(lGap > 1.4 && lGap < 1.5, `5m anchor at Fri 21:55 must land cleanly on Friday bar (got ${lGap})`);
  assert.ok(Math.abs(pane.timeOfLogical(lGap) - fri2155) < 1e-6, "timeOfLogical must invert logicalOf across weekend gap");

  // 3. timeToX extrapolates linearly when Lightweight Charts returns null for far-offscreen logicals
  pane.chart = {
    timeScale: () => ({
      getVisibleLogicalRange: () => ({ from: 0, to: 3 }),
      logicalToCoordinate: (l) => (l < -10 ? null : 200 + l * 10),
    }),
  };
  const farPastUtc = fri20 - 20 * 3600; // logical = -20 -> LW returns null
  const extrapX = pane.timeToX(farPastUtc);
  assert.equal(extrapX, 0, "timeToX must linearly extrapolate instead of returning null for offscreen anchors");

  // 4. DrawingLayer renders hline/vline/avwap/volume-range/regression/trend/fib/rect/long on 1h from 5m anchors without dropping any
  const syncedSelections = [];
  pane.shown = h1Bars;
  pane.times = h1Bars.map((b) => b.time);
  pane.formatPrice = (p) => p.toFixed(2);
  pane.drawingToolbar = { sync: (sel) => syncedSelections.push(sel) };
  pane.chart = {
    timeScale: () => ({
      getVisibleLogicalRange: () => ({ from: 0, to: 39 }),
      logicalToCoordinate: (l) => (l < 0 ? null : 50 + l * 18),
    }),
  };

  const layer = new DrawingLayer(pane);
  layer.attached({ series: { priceToCoordinate: (p) => 400 - (p - 2640) * 5 }, requestUpdate() {} });

  const t1 = h1Start + 3600 * 10 + 900;  // 10:15 (from 5m)
  const t2 = h1Start + 3600 * 10 + 3000; // 10:50 (from 5m, same 1h bar!)
  const t3 = h1Start + 3600 * 15 + 600;  // 15:10 (from 5m)

  const drawings5m = [
    { id: "d-trend", type: "trend", points: [{ time: t1, price: 2650 }, { time: t3, price: 2660 }] },
    { id: "d-hline", type: "hline", points: [{ time: h1Start - 999999, price: 2655 }] },
    { id: "d-rect", type: "rect", points: [{ time: t1, price: 2648 }, { time: t3, price: 2662 }] },
    { id: "d-fib", type: "fib", points: [{ time: t1, price: 2648 }, { time: t3, price: 2662 }] },
    { id: "d-long", type: "long", rr: 2, points: [{ time: t1, price: 2652 }, { time: t3, price: 2648 }, { time: t3, price: 2660 }] },
    { id: "d-avwap", type: "avwap", points: [{ time: t1, price: 2650 }] },
    { id: "d-frvp", type: "volume-range", points: [{ time: t1, price: 2650 }, { time: t2, price: 2655 }] },
    { id: "d-reg", type: "regression", points: [{ time: t1, price: 2650 }, { time: t3, price: 2658 }] },
  ];

  layer.selected = drawings5m[0];
  layer.setItems(structuredClone(drawings5m));
  assert.equal(syncedSelections.at(-1)?.id, "d-trend", "setItems must re-sync drawingToolbar to cloned selected drawing");
  assert.equal(syncedSelections.at(-1), layer.selected, "Toolbar must receive live selected object reference");

  for (const d of layer.items) {
    const pts = layer.anchors(d);
    const cmds = layer.geometry(d, pts);
    assert.ok(cmds.length > 0, `Drawing ${d.id} (${d.type}) must render non-empty geometry after 5m -> 1h switch`);
  }

  // 5. Adding multiple drawings appends cleanly and persists immediately (no lost drawings)
  const app = new App();
  let immediatePersists = 0;
  app.state = { drawings: {} };
  app.panes = [];
  app.persist = (immediate) => { if (immediate) immediatePersists++; };
  app.saveDrawings("FX:XAUUSD", [drawings5m[0]]);
  app.saveDrawings("FX:XAUUSD", [drawings5m[0], drawings5m[1]]);
  assert.equal(app.getDrawings("FX:XAUUSD").length, 2, "Adding a second drawing must preserve the first");
  assert.equal(immediatePersists, 2, "Drawing saves must persist immediately without waiting for debounce");
});

test("end-to-end commitDrawing saves multiple drawings to SQLite and preserves them across 5m -> 1h -> 5m and reload", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "meno-draw-e2e-"));
  const prevData = process.env.QT_DATA_DIR;
  const prevOffline = process.env.QT_OFFLINE;
  const prevWeb = process.env.MENO_WEB_MODE;

  process.env.QT_DATA_DIR = tmpDir;
  process.env.QT_OFFLINE = "1";
  delete process.env.MENO_WEB_MODE;

  const { start } = await import(`../server.js?drawE2E=${Date.now()}`);
  const { server, port } = await start(0);
  const base = `http://127.0.0.1:${port}`;
  const H = { "Content-Type": "application/json", "x-qt": "1" };

  t.after(() => {
    try { server.closeAllConnections?.(); } catch {}
    try { server.close(); } catch {}
    if (prevData === undefined) delete process.env.QT_DATA_DIR;
    else process.env.QT_DATA_DIR = prevData;
    if (prevOffline === undefined) delete process.env.QT_OFFLINE;
    else process.env.QT_OFFLINE = prevOffline;
    if (prevWeb === undefined) delete process.env.MENO_WEB_MODE;
    else process.env.MENO_WEB_MODE = prevWeb;
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  // Push 48 hours of simulated 5m MT5:XAUUSD bars
  const start5m = Math.floor(Date.now() / 1000 / 3600) * 3600 - 3600 * 48;
  const bars5m = makeBars(start5m, 48 * 12, 300, 2650);
  const pushRes = await fetch(`${base}/api/v1/bridge/bars`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ symbol: "XAUUSD", tf: "5m", broker: "SimMT5", bars: bars5m }),
  });
  assert.equal(pushRes.status, 201);

  // Fetch real 5m and resampled 1h candles from the live server
  const m5 = await (await fetch(`${base}/api/v1/candles?symbol=MT5:XAUUSD&tf=5m&limit=1000&chart=1`)).json();
  const h1 = await (await fetch(`${base}/api/v1/candles?symbol=MT5:XAUUSD&tf=1h&limit=1000&chart=1`)).json();
  assert.ok(m5.candles.length >= 400);
  assert.ok(h1.candles.length >= 47);

  // Wire a real App + ChartPane.commitDrawing persisting directly to /api/v1/state
  const app = new App();
  app.state = { layout: "1", panes: [{ symbol: "MT5:XAUUSD", tf: "5m", type: "candles", indicators: [] }], drawings: {}, settings: {} };
  app.settings = app.state.settings;
  app.setTool = () => {};
  app.toast = () => {};
  app.flushState = () => {
    const body = structuredClone(app.state);
    app.saveQueue = app.saveQueue.then(async () => {
      const r = await fetch(`${base}/api/v1/state`, { method: "PUT", headers: H, body: JSON.stringify(body) });
      assert.equal(r.status, 200);
    });
    return app.saveQueue;
  };

  const pane = Object.create(ChartPane.prototype);
  pane.app = app;
  pane.cfg = app.state.panes[0];
  pane.drawingSymbol = "MT5:XAUUSD";
  pane.bars = m5.candles;
  pane.shown = m5.candles;
  pane.times = m5.candles.map((b) => b.time);
  pane.formatPrice = (p) => p.toFixed(2);
  pane.chart = {
    timeScale: () => ({
      getVisibleLogicalRange: () => ({ from: 0, to: pane.shown.length - 1 }),
      logicalToCoordinate: (l) => 40 + l * 8,
    }),
  };
  pane.drawings = new DrawingLayer(pane);
  pane.drawings.attached({ series: { priceToCoordinate: (p) => 400 - (p - 2640) * 5 }, requestUpdate() {} });
  pane.flushPendingLiveSync = () => {};
  app.panes = [pane];
  app.active = pane;

  // Commit 3 drawings sequentially on 5m: Trendline, Rectangle, Fixed Range Volume Profile
  const bA = m5.candles[m5.candles.length - 40];
  const bB = m5.candles[m5.candles.length - 10];
  pane.commitDrawing({ id: "t1", type: "trend", points: [{ time: bA.time, price: bA.low }, { time: bB.time, price: bB.high }] });
  pane.commitDrawing({ id: "r1", type: "rect", points: [{ time: bA.time, price: bA.open }, { time: bB.time, price: bB.close }] });
  pane.commitDrawing({ id: "v1", type: "volume-range", points: [{ time: bA.time, price: bA.low }, { time: bA.time + 900, price: bA.high }] });
  await app.saveQueue;

  assert.equal(pane.drawings.items.length, 3, "All 3 drawings must coexist on 5m without replacing earlier ones");

  // Switch timeframe to 1h (using real resampled MT5 1h bars) and verify all 3 drawings persist & render
  pane.cfg.tf = "1h";
  pane.bars = h1.candles;
  pane.shown = h1.candles;
  pane.times = h1.candles.map((b) => b.time);
  pane.drawings.setItems(app.getDrawings("MT5:XAUUSD"));
  assert.equal(pane.drawings.items.length, 3, "All 3 drawings must remain after 5m -> 1h switch");
  for (const d of pane.drawings.items) {
    const geom = pane.drawings.geometry(d, pane.drawings.anchors(d));
    assert.ok(geom.length > 0, `Drawing ${d.id} (${d.type}) must render on 1h after 5m -> 1h switch`);
  }

  // Reload from SQLite via GET /api/v1/state and verify persistence
  const persisted = await (await fetch(`${base}/api/v1/state`)).json();
  assert.equal(persisted.drawings["MT5:XAUUSD"].length, 3, "All 3 drawings must survive reload from SQLite");
  assert.deepEqual(
    persisted.drawings["MT5:XAUUSD"].map((d) => d.id),
    ["t1", "r1", "v1"],
  );
});

