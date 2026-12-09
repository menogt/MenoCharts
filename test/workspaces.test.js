import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { request } from "node:http";
import os from "node:os";
import path from "node:path";
import { DrawingHistory, Workspaces, paneShortcut, workspaceSnapshot } from "../public/lib/workspaces.js";
import { DrawingLayer } from "../public/js/drawings.js";

globalThis.window = { LightweightCharts: {} };
const { ChartPane } = await import("../public/js/chart.js");
const { App } = await import("../public/js/app.js");

const symbol = "FX:XAUUSD";
const fib = { id: "fib", type: "fib", name: "Daily retracement", hidden: false, locked: true, group: "Gold", points: [{ time: 10, price: 10 }, { time: 90, price: 50 }] };
const wave = { id: "wave", type: "elliott-impulse", group: "Gold", points: [20, 35, 55, 75, 95, 120].map((time, i) => ({ time, price: [85, 65, 78, 57, 65, 45][i] })) };
const four = ["4h", "1h", "15m", "5m"].map((tf, i) => ({
  symbol, tf, indicators: i === 0 ? [{ id: "auto-elliott", uid: "ind" }] : [],
  view: { from: 1700000000 + i * 600, to: 1700003600 + i * 600 },
}));

test("opening a gold proxy from one chart uses only two panes", () => {
  const origin = { cfg: { symbol, tf: "1h" } };
  const proxy = { cfg: {}, load() {} };
  const app = {
    panes: [origin],
    setLayout(layout) {
      assert.equal(layout, "2v");
      this.panes.push(proxy);
    },
    setActive(pane) { assert.equal(pane, proxy); },
    persist() {},
  };
  App.prototype.openProxy.call(app, "YAHOO:GC=F", origin);
  assert.deepEqual(proxy.cfg, { symbol: "YAHOO:GC=F", tf: "1h", proxyFor: symbol });
  assert.equal(origin.cfg.symbol, symbol);
});

test("four-chart workspace reopens with independent ranges, sync settings and separate drawing groups", () => {
  const state = { layout: "4", panes: structuredClone(four), active: 3,
    drawings: { [symbol]: [structuredClone(fib), structuredClone(wave)] },
    settings: { syncSymbol: false, syncCrosshair: true, syncInterval: true } };
  const makeBook = (s) => new Workspaces(s,
    () => workspaceSnapshot(s, s.panes, s.active), (snapshot) => Object.assign(s, snapshot));
  const book = makeBook(state);
  book.create("gold", "Gold four");
  book.duplicate("gold", "research", "Gold research");
  book.rename("research", "Replay study");
  assert.ok(book.reopen("research"));
  state.drawings[symbol][0].hidden = true;
  state.drawings[symbol][1].points[0].price = 133;
  state.settings.syncInterval = false;
  state.panes[2].view = { from: 1000, to: 1200 };
  assert.ok(book.reopen("gold"));
  const restarted = JSON.parse(JSON.stringify(state));
  const afterRestart = makeBook(restarted);
  assert.equal(afterRestart.current.name, "Gold four");
  assert.equal(restarted.layout, "4");
  assert.equal(restarted.active, 3);
  assert.deepEqual(restarted.panes, four);
  assert.deepEqual(restarted.settings, { syncSymbol: false, syncCrosshair: true, syncInterval: true });
  assert.deepEqual(restarted.drawings[symbol], [fib, wave]);
  assert.ok(afterRestart.reopen("research"));
  assert.equal(restarted.drawings[symbol][0].hidden, true);
  assert.equal(restarted.drawings[symbol][1].points[0].price, 133);
  assert.equal(restarted.settings.syncInterval, false);
  assert.deepEqual(restarted.panes[2].view, { from: 1000, to: 1200 });
});

test("protected Fibonacci drawing can be selected, one wave drag makes one undo entry, and redo restores it", () => {
  const app = new App(), chart = Object.create(ChartPane.prototype);
  const items = structuredClone([fib, wave]);
  app.state = { drawings: { [symbol]: structuredClone(items) } };
  app.persist = app.toast = () => {};
  app.active = chart;
  app.panes = [chart];
  chart.app = app;
  chart.cfg = { symbol };
  chart.chartEl = { getBoundingClientRect: () => ({ top: 0, left: 0 }) };
  chart.chart = { timeScale: () => ({ width: () => 350, coordinateToLogical: (x) => x, getVisibleLogicalRange: () => null }), panes: () => [{ getHeight: () => 150 }] };
  chart.main = { priceToCoordinate: (p) => p, coordinateToPrice: (y) => y };
  chart.timeToX = chart.logicalOf = chart.timeOfLogical = (v) => v;
  chart.formatPrice = String;
  chart.drawings = new DrawingLayer(chart);
  chart.drawings.attached({ series: chart.main, requestUpdate() {} });
  chart.drawings.setItems(items);
  const handlers = new Map();
  Object.assign(window, {
    addEventListener: (type, fn) => handlers.set(type, fn), removeEventListener: (type) => handlers.delete(type),
  });
  const drag = (x, y) => chart.startDrag({ button: 0, clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} });
  drag(10, 10);
  assert.equal(chart.drawings.selected.id, "fib");
  assert.equal(handlers.size, 0);
  chart.deleteSelectedDrawing();
  assert.equal(chart.drawings.items.length, 2);
  assert.equal(chart.drawings.handleAt(items[0], 10, 10), -1);

  drag(45, 71);
  assert.equal(chart.drawings.selected.id, "wave");
  handlers.get("mousemove")({ clientX: 54, clientY: 80 });
  handlers.get("mousemove")({ clientX: 62, clientY: 85 });
  handlers.get("mouseup")();
  const moved = app.getDrawings(symbol);
  assert.notDeepEqual(moved[1].points, wave.points);
  assert.ok(app.undoDrawings("undo"));
  assert.deepEqual(app.getDrawings(symbol), [fib, wave]);
  assert.equal(app.undoDrawings("undo"), false);
  assert.ok(app.undoDrawings("redo"));
  assert.deepEqual(app.getDrawings(symbol), moved);
  const [visible, hidden] = chart.drawings.items;
  hidden.hidden = true;
  chart.drawings.setItems([visible, hidden]);
  assert.equal(chart.drawings.hitTest(hidden.points[0].time, hidden.points[0].price), null);
});

test("interval changes go to all charts only when interval sync is enabled", () => {
  const app = new App();
  app.panes = four.map((cfg) => ({ cfg: structuredClone(cfg), load() { this.loads = (this.loads || 0) + 1; } }));
  app.active = app.panes[1];
  app.syncToolbar = app.persist = () => {};
  app.settings = { syncSymbol: true, syncCrosshair: true, syncInterval: false };
  app.setTf("1D");
  assert.deepEqual(app.panes.map((p) => p.cfg.tf), ["4h", "1D", "15m", "5m"]);
  app.settings.syncInterval = true;
  app.settings.syncSymbol = false;
  app.setTf("1W");
  assert.deepEqual(app.panes.map((p) => p.cfg.tf), ["1W", "1W", "1W", "1W"]);
  assert.equal(paneShortcut({ altKey: true, code: "Digit4", key: "4" }, 4), 3);
  assert.equal(paneShortcut({ altKey: true, shiftKey: true, code: "Digit2", key: "@" }, 16), 9);
  assert.equal(paneShortcut({ altKey: true, key: "8" }, 4), -1);
});

test("saved UTC ranges restore across a shifted time axis and do not change during replay", () => {
  const pane = Object.create(ChartPane.prototype);
  const from = 1700000000;
  pane.cfg = { symbol, tf: "1h" };
  pane.app = { settings: { timeZone: "Asia/Colombo" }, persist() {} };
  pane.times = [from, from + 3600, from + 7200].map((t) => pane.toChart(t));
  pane.shown = [1, 2, 3];
  let visible;
  pane.chart = { timeScale: () => ({ setVisibleLogicalRange: (range) => { visible = range; } }) };
  pane.saveViewport({ from: 0.5, to: 2 });
  assert.deepEqual(pane.cfg.view, { from: from + 1800, to: from + 7200 });
  pane.restoreViewport(pane.cfg.view);
  assert.deepEqual(visible, { from: 0.5, to: 2 });
  pane.replay = { index: 1 };
  pane.saveViewport({ from: 1, to: 2 });
  assert.equal(pane.cfg.view.from, from + 1800);
});

test("drawing history leaves an empty stack untouched and clears redo on a different edit", () => {
  const history = new DrawingHistory();
  history.record(symbol, [], [fib]);
  history.record(symbol, [fib], [fib]);
  assert.deepEqual(history.step(symbol, "undo"), []);
  assert.equal(history.step(symbol, "undo"), null);
  history.record(symbol, [], [wave]);
  assert.equal(history.step(symbol, "redo"), null);
});

test("the app serves the workspace controls and reloads the saved setup after a server restart", async () => {
  process.env.QT_OFFLINE = "1";
  process.env.QT_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "qt-workspaces-"));
  const { start } = await import("../server.js");
  const listen = async () => (await start(0)).server;
  let server = await listen();
  function call(route, method = "GET", payload) {
    return new Promise((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port: server.address().port, path: route, method, agent: false,
        headers: { "x-qt": "1", "Content-Type": "application/json" } }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => { body += chunk; });
        res.on("error", reject);
        res.on("end", () => resolve({ status: res.statusCode, body }));
      });
      req.on("error", reject);
      req.end(payload ? JSON.stringify(payload) : undefined);
    });
  }
  const stop = () => new Promise((resolve) => server.close(resolve));
  const snapshot = { layout: "4", panes: four, active: 3, drawings: { [symbol]: [fib, wave] }, settings: { syncInterval: true } };
  const state = { ...snapshot, workspaces: [{ id: "gold", name: "Gold four", snapshot }], activeWorkspace: "gold" };
  try {
    const page = await call("/");
    assert.match(page.body, /id="objectTree"/);
    assert.match(page.body, /id="syncInterval"/);
    assert.equal((await call("/api/state", "PUT", state)).status, 200);
    await stop();
    server = await listen();
    const loaded = await call("/api/state");
    assert.deepEqual(JSON.parse(loaded.body), state);
  } finally { await stop(); }
});
