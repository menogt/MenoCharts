import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { request } from "node:http";
import os from "node:os";
import path from "node:path";
import { confirmedPivots, detectElliottWaves, impulseDirection } from "../public/lib/elliott.js";
import { drawingGeometry } from "../public/js/drawing-geometry.js";
import { DrawingLayer } from "../public/js/drawings.js";
import { compute } from "../public/lib/indicators.js";

globalThis.window = { LightweightCharts: {} };
const { ChartPane } = await import("../public/js/chart.js");

const bullish = [16, 10, 14, 20, 15, 12, 23, 29, 25, 22, 28, 37, 33, 32, 31];
const barsFrom = (values) => values.map((price, i) => ({
  time: i * 60, open: price, high: price + 0.1, low: price - 0.1, close: price, volume: 1,
}));
const fixture = barsFrom(bullish);
const settings = { left: 1, right: 2, mode: "Impulses" };

test("replay reveals pivots and a full impulse only on the right-side confirmation bar", () => {
  const chart = Object.create(ChartPane.prototype);
  chart.bars = fixture;
  chart.replay = { index: 1 };
  chart.app = {};
  const ind = { id: "auto-elliott", params: settings };
  chart.render = () => {
    const end = chart.replay.index;
    const visible = chart.bars.slice(0, end + 1);
    const pivots = confirmedPivots(visible, 1, 2);
    assert.ok(pivots.every((p) => p.index + 2 <= end));
    if (end === 2 || end === 3) assert.equal(pivots.some((p) => p.index === 1), end === 3);
    const { waves } = chart.computeIndicator(ind, chart.bars);
    assert.equal(waves.length, end >= 13 ? 1 : 0);
    if (waves.length) {
      assert.equal(waves[0].confirmedAt, 13);
      assert.deepEqual(waves[0].pivots.map((p) => p.index), [1, 3, 5, 7, 9, 11]);
    }
  };
  while (chart.replay.index < 14) chart.replayStep(1);
  chart.replayStep(-1);
  chart.replayStep(-1);
});

test("live calculation excludes the forming candle even when it would confirm a count", () => {
  const chart = Object.create(ChartPane.prototype);
  chart.bars = fixture.slice(0, 14);
  chart.cfg = { tf: "1m" };
  const last = chart.bars.at(-1).time;
  assert.equal(chart.closedBarCount(last + 59), 13);
  assert.equal(chart.closedBarCount(last + 60), 14);
  chart.closedBarCount = () => 13;
  assert.deepEqual(chart.computeIndicator({ id: "auto-elliott", params: settings }, chart.bars).waves, []);
});

test("recognizes opposite impulses and ABC zigzags, prefers impulse on overlap and ignores flat candles", () => {
  assert.equal(detectElliottWaves(fixture, settings)[0].direction, 1);
  assert.equal(detectElliottWaves(barsFrom(bullish.map((price) => 100 - price)), settings)[0].direction, -1);
  for (const sign of [1, -1]) {
    const abc = barsFrom([16, 10, 14, 20, 18, 15, 19, 24, 22, 21].map((p) => 100 + p * sign));
    const [wave] = detectElliottWaves(abc, { ...settings, mode: "Corrections" });
    assert.equal(wave.type, "elliott-correction");
    assert.equal(wave.direction, sign);
  }
  assert.deepEqual(compute("auto-elliott", fixture, { ...settings, mode: "Both" }).waves.map((w) => w.type), ["elliott-impulse"]);
  assert.deepEqual(confirmedPivots(barsFrom(Array(20).fill(10)), 1, 1), []);
  assert.deepEqual(detectElliottWaves(barsFrom(Array(20).fill(10)), settings), []);
});

test("rejects origin breaks, failed third waves, fourth-wave overlap and a shortest third wave in either direction", () => {
  const invalid = [
    [10, 20, 9, 29, 22, 37],
    [10, 20, 12, 19, 15, 37],
    [10, 20, 12, 29, 20, 37],
    [10, 20, 19, 23, 21, 32],
    [10, 20, 12, 29, 22, 28],
  ];
  for (const prices of invalid)
    for (const sign of [1, -1])
      assert.equal(impulseDirection(prices.map((price, index) => ({
        index, price: price * sign, kind: (index % 2 ? sign === 1 : sign === -1) ? "high" : "low",
      }))), 0);
});

const chartStub = () => {
  const chart = Object.create(ChartPane.prototype);
  chart.cfg = { symbol: "FX:XAUUSD" };
  chart.drawingSymbol = chart.cfg.symbol;
  chart.chart = {
    timeScale: () => ({ coordinateToLogical: (x) => x / 20, width: () => 400, getVisibleLogicalRange: () => null }),
    panes: () => [{ getHeight: () => 160 }], applyOptions() {},
  };
  const captured = new Set();
  chart.chartEl = {
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    hasPointerCapture: (id) => captured.has(id), setPointerCapture: (id) => captured.add(id),
    releasePointerCapture: (id) => captured.delete(id), classList: { toggle() {} },
  };
  chart.main = { coordinateToPrice: (y) => 110 - y, priceToCoordinate: (p) => 110 - p };
  chart.timeOfLogical = (i) => i * 60;
  chart.logicalOf = (t) => t / 60;
  chart.timeToX = (t) => t / 3;
  chart.formatPrice = (p) => p.toFixed(2);
  chart.shown = fixture;
  chart.drawings = new DrawingLayer(chart);
  chart.drawings.attached({ series: chart.main, requestUpdate() {} });
  const saves = [];
  chart.app = {
    tool: "cursor", panes: [chart], settings: {}, toast() {}, setActive() {},
    setTool(tool) { this.tool = tool; chart.cancelDrawing(); },
    saveDrawings(symbol, items) { saves.push({ symbol, items: JSON.parse(JSON.stringify(items)) }); },
  };
  const click = (x, y, mods = {}) => chart.onClick({ point: { x, y }, logical: x / 20, paneIndex: 0, mods });
  return { chart, click, saves };
};

test("manual impulse saves at click six and correction at click four, with snapping and Keep Drawing", () => {
  const { chart, click, saves } = chartStub();
  chart.app.setTool("elliott-impulse");
  [90, 79, 85, 60, 73].forEach((y, i) => click(20 + i * 20, y));
  assert.equal(saves.length, 0);
  click(127, 80.5, { ctrlKey: true });
  assert.equal(saves.length, 1);
  assert.equal(saves[0].items[0].points.length, 6);
  assert.deepEqual(saves[0].items[0].points.at(-1), { time: fixture[6].time, price: fixture[6].high });
  assert.equal(chart.app.tool, "cursor");
  chart.app.setTool("elliott-correction");
  chart.app.settings.stayInDrawMode = true;
  click(20, 60); click(80, 90); click(120, 74);
  assert.equal(saves.length, 1);
  click(150, 115);
  assert.equal(saves.at(-1).items[1].points.length, 4);
  assert.equal(chart.app.tool, "elliott-correction");
  assert.equal(chart.drawings.temp, null);
});

test("draft shows only committed labels, and cancellation or changing tools saves nothing", () => {
  const { chart, click, saves } = chartStub();
  chart.app.setTool("elliott-impulse");
  click(20, 75); click(80, 65);
  const draft = chart.drawings.temp;
  draft.points[2] = { time: 300, price: 30 };
  const geometry = drawingGeometry(draft, chart.drawings.anchors(draft), { draft: true });
  assert.deepEqual(geometry.filter((c) => c.kind === "label").map((c) => c.text), ["1"]);
  assert.equal(geometry.filter((c) => c.kind === "path").length, 2);
  assert.ok(geometry.at(-1).dash);
  chart.cancelDrawing();
  click(20, 75);
  chart.app.setTool("trend");
  assert.equal(chart.drawings.temp, null);
  assert.equal(saves.length, 0);
});

test("a saved wave reloads and supports selecting each leg, dragging an anchor and moving the whole drawing", () => {
  const { chart, click, saves } = chartStub();
  chart.app.setTool("elliott-correction");
  [[20, 90], [60, 60], [100, 80], [140, 50]].forEach(([x, y]) => click(x, y));
  chart.drawings.setItems(saves[0].items);
  const item = chart.drawings.items[0];
  for (const [x, y] of [[40, 75], [80, 70], [120, 65]]) assert.equal(chart.drawings.hitTest(x, y), item);
  chart.drawings.selected = item;
  const events = new Map();
  Object.assign(window, {
    addEventListener: (id, fn) => events.set(id, fn), removeEventListener: (id) => events.delete(id),
  });
  const start = (x, y) => chart.startDrag({ clientX: x, clientY: y, button: 0, stopPropagation() {}, preventDefault() {} });
  const move = (x, y) => events.get("mousemove")({ clientX: x, clientY: y });
  start(60, 60); move(65, 52); events.get("mouseup")();
  assert.deepEqual(item.points[1], { time: 195, price: 58 });
  const before = structuredClone(item.points);
  start(120, 65); move(130, 69); events.get("mouseup")();
  assert.deepEqual(item.points, before.map(({ time, price }) => ({ time: time + 30, price: price - 4 })));
  assert.ok(chart.deleteSelectedDrawing());
  assert.equal(saves.at(-1).items.length, 0);
});

test("trendline keeps click-click and click-drag placement, and a note still uses the existing editor", () => {
  const { chart, click, saves } = chartStub();
  chart.app.setTool("trend");
  click(20, 85); click(80, 60);
  assert.equal(saves[0].items[0].points.length, 2);
  chart.app.setTool("trend");
  chart.beginTwoPointDrag({ button: 0, pointerId: 4, clientX: 30, clientY: 70 });
  chart.moveTwoPointDrag({ pointerId: 4, clientX: 60, clientY: 65 });
  chart.endTwoPointDrag({ pointerId: 4, clientX: 90, clientY: 50 });
  assert.equal(saves[1].items[1].points.length, 2);
  let title = "";
  chart.app.modal = (name) => {
    title = name;
    const form = { querySelector: () => null };
    return { querySelector: () => form };
  };
  chart.app.setTool("note");
  click(100, 70);
  assert.equal(title, "Note");
  assert.equal(saves.length, 2);
});

test("the running app serves the toolbox and stores waves across reloads and symbol changes", async () => {
  process.env.QT_OFFLINE = "1";
  process.env.QT_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "qt-wave-test-"));
  const { start } = await import("../server.js");
  const { server } = await start(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const realFetch = globalThis.fetch;
  // Close each test socket after reading its response.
  globalThis.fetch = (url, { body, ...opts } = {}) => new Promise((resolve, reject) => {
    const req = request(new URL(url, base), { ...opts, agent: false }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode })));
    });
    req.on("error", reject);
    req.end(body);
  });
  try {
    const toolbox = await (await fetch(base + "/js/drawing-ui.js")).text();
    assert.match(toolbox, /elliott-picker-trigger/);
    const indicators = await (await fetch(base + "/api/indicators")).json();
    assert.ok(indicators.some(({ id, name }) => id === "auto-elliott" && name === "Auto Elliott Wave"));

    const { chart, click, saves } = chartStub();
    chart.cfg.tf = "1D";
    chart.cfg.compare = [];
    chart.cfg.symbol = chart.drawingSymbol = "BINANCE:BTCUSDT";
    chart.app.setTool("elliott-correction");
    click(20, 75); click(40, 65); click(80, 80); click(120, 48);
    const symbol = chart.cfg.symbol;
    const response = await fetch(base + "/api/state", {
      method: "PUT",
      headers: { "x-qt": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ drawings: { [symbol]: saves[0].items } }),
    });
    assert.equal(response.status, 200);
    const state = await (await fetch(base + "/api/state")).json();

    chart.app.getDrawings = (sym) => structuredClone(state.drawings[sym] || []);
    chart.app.onPaneLoaded = () => {};
    chart.el = { querySelector: () => null };
    chart.showMsg = () => {};
    chart.render = () => {};
    chart.updateLegend = () => {};
    chart.startLive = () => {};
    await chart.load();
    assert.deepEqual(chart.drawings.items, saves[0].items);
    chart.app.setTool("elliott-impulse");
    click(20, 90); click(60, 80);
    chart.cfg.symbol = "US:AAPL";
    const switching = chart.load();
    assert.equal(chart.drawings.temp, null);
    assert.equal(chart.drawings.items.length, 0);
    await switching;
    assert.equal(chart.drawingSymbol, "US:AAPL");
    assert.equal(chart.drawings.items.length, 0);
    chart.cfg.symbol = symbol;
    await chart.load();
    assert.deepEqual(chart.drawings.items, saves[0].items);
    assert.equal(saves.length, 1);
  } finally {
    globalThis.fetch = realFetch;
    await new Promise((resolve) => server.close(resolve));
  }
});
