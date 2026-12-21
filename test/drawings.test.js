import { test } from "node:test";
import assert from "node:assert/strict";
import { DrawingLayer, constrain45, snapToOHLC } from "../public/js/drawings.js";
import { TOOLS } from "../public/js/drawing-tools.js";
import { anchoredVwap, barBounds, capturePattern, drawingGeometry, regression } from "../public/js/drawing-geometry.js";

const close = (a, b) => Math.abs(a - b) < 1e-9;

test("Shift locks a line to the nearest 45° step and keeps its length", () => {
  const a = { x: 100, y: 100 };
  const flat = constrain45(a, { x: 200, y: 108 });
  assert.equal(flat.axis, "h");
  assert.ok(close(flat.y, 100));
  const up = constrain45(a, { x: 104, y: 20 });
  assert.equal(up.axis, "v");
  assert.ok(close(up.x, 100));
  const diag = constrain45(a, { x: 160, y: 50 });
  assert.equal(diag.axis, null);
  assert.ok(close(diag.x - 100, 100 - diag.y));
  assert.ok(close(Math.hypot(diag.x - 100, diag.y - 100), Math.hypot(60, 50)));
  assert.equal(constrain45(a, { x: 20, y: 103 }).axis, "h");
  assert.deepEqual(constrain45(a, a), { x: 100, y: 100, axis: null });
});

test("Ctrl snaps to the bar's nearest open, high, low or close", () => {
  const bar = { open: 10, high: 15, low: 8, close: 12 };
  assert.equal(snapToOHLC(bar, 14.2), 15);
  assert.equal(snapToOHLC(bar, 8.9), 8);
  assert.equal(snapToOHLC(bar, 11.3), 12);
  assert.equal(snapToOHLC(bar, 9.9), 10);
});

test("A drawing's points can be grabbed by their handles", () => {
  const layer = new DrawingLayer({ timeToX: (t) => t });
  layer.attached({ series: { priceToCoordinate: (p) => p }, requestUpdate() {} });
  const d = { type: "trend", points: [{ time: 10, price: 10 }, { time: 50, price: 90 }] };
  layer.setItems([d]);
  assert.equal(layer.handleAt(d, 12, 13), 0);
  assert.equal(layer.handleAt(d, 48, 88), 1);
  assert.equal(layer.handleAt(d, 30, 50), -1);
  assert.equal(layer.hitTest(30, 50), d);
});

const bars = Array.from({ length: 100 }, (_, i) => ({
  time: i * 60, open: 99 + i, high: 102 + i, low: 98 + i, close: 100 + i, volume: i + 1,
}));
const env = {
  width: 650, height: 320, bars,
  logical: (t) => t / 60, time: (i) => i * 60,
  x: (t) => t / 10, y: (p) => 320 - p, price: (p) => p.toFixed(2),
};
const anchors = [[600, 110], [1440, 145], [2100, 122], [2640, 165]].map(([time, price]) =>
  ({ time, price, x: env.x(time), y: env.y(price) }));

test("every registered drawing renders selectable finite geometry with chart data", () => {
  const ids = new Set();
  for (const tool of TOOLS.filter((t) => t.group)) {
    assert.ok(!ids.has(tool.id), tool.id);
    ids.add(tool.id);
    const pts = anchors.slice(0, tool.points);
    const geometry = drawingGeometry({
      type: tool.id, text: "Test", image: "a".repeat(64),
    }, pts, env);
    assert.ok(geometry.length, tool.id);
    assert.ok(geometry.every((g) => (g.points || [g.point]).every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))), tool.id);
  }
});

test("volume and regression calculations use the selected bar interval and actual weights", () => {
  assert.deepEqual(barBounds(bars, 90, 180), [2, 4]);
  assert.deepEqual(barBounds(bars, 180, 90), [2, 4]);
  assert.deepEqual(capturePattern(bars, 90, 180).map((b) => b.close), [102, 103]);
  assert.deepEqual(regression(bars.slice(10, 20)), { start: 110, end: 119, deviation: 0 });
  const [first, second] = anchoredVwap(bars, 1);
  assert.equal(first, 101);
  assert.equal(second, (101 * 2 + 102 * 3) / 5);
  assert.deepEqual(anchoredVwap([{ ...bars[0], volume: 0 }], 0), [null]);
});

test("three-point Fibonacci extensions project price ratios from the retracement", () => {
  const geometry = drawingGeometry({ type: "fib-extension" }, anchors.slice(0, 3), env);
  assert.ok(geometry.some((g) => g.kind === "label" && g.text === "1 · 157.00" && g.point.x === anchors[2].x + 4));
});

test("positions use the explicit stop and target and still render legacy two-point saves", () => {
  const [entry, stop, target] = [130, 125, 145].map((price, i) => ({ ...anchors[i], price, y: env.y(price) }));
  const three = drawingGeometry({ type: "long" }, [entry, stop, target], env);
  assert.ok(three.some((g) => g.text === "Entry 130.00 · R/R 3.00"));
  const two = drawingGeometry({ type: "long", rr: 2 }, [entry, stop], env);
  assert.ok(two.some((g) => g.text === "Target 140.00"));
});

test("Fibonacci retracement and extension render classic multi-color levels and shaded bands", () => {
  const fib = drawingGeometry({ type: "fib" }, anchors.slice(0, 2), env);
  const bands = fib.filter((g) => g.kind === "path" && g.bandFill && g.fill > 0);
  assert.equal(bands.length, 7, "8 default Fib levels produce 7 shaded bands between levels");
  const goldenLabel = fib.find((g) => g.kind === "label" && g.text.startsWith("0.618 · "));
  const redLabel = fib.find((g) => g.kind === "label" && g.text.startsWith("0.236 · "));
  const extLabel = fib.find((g) => g.kind === "label" && g.text.startsWith("1.618 · "));
  assert.equal(goldenLabel?.color, "#009688");
  assert.equal(redLabel?.color, "#f44336");
  assert.equal(extLabel?.color, "#2962ff");

  // Custom per-level override + background toggle + single-color mode
  const custom = drawingGeometry({
    type: "fib",
    fibBackground: false,
    levelColors: { "0.618": "#f5b301" },
  }, anchors.slice(0, 2), env);
  assert.equal(custom.filter((g) => g.bandFill).length, 0);
  assert.equal(custom.find((g) => g.kind === "label" && g.text.startsWith("0.618 · "))?.color, "#f5b301");

  const single = drawingGeometry({ type: "fib", fibColorMode: "single", color: "#ec4899" }, anchors.slice(0, 2), env);
  assert.equal(single.find((g) => g.kind === "label" && g.text.startsWith("0.618 · "))?.color, undefined);
});

test("Pitchfork, Regression Trend, Gann Fan and default tools use authentic multi-color styling", () => {
  const pf = drawingGeometry({ type: "pitchfork" }, anchors.slice(0, 3), env);
  assert.ok(pf.some((g) => g.kind === "path" && g.color === "#f23645"), "Pitchfork has red median line");
  assert.ok(pf.some((g) => g.kind === "path" && g.color === "#2962ff"), "Pitchfork has blue outer tines");
  assert.ok(pf.some((g) => g.kind === "path" && g.color === "#089981"), "Pitchfork has teal inner tines");

  const reg = drawingGeometry({ type: "regression" }, anchors.slice(0, 2), env);
  assert.ok(reg.some((g) => g.kind === "path" && g.fill > 0 && g.color === "#f23645"), "Regression has red upper band");
  assert.ok(reg.some((g) => g.kind === "path" && g.fill > 0 && g.color === "#2962ff"), "Regression has blue lower band");

  const gann = drawingGeometry({ type: "gann-fan" }, anchors.slice(0, 2), env);
  const gannColors = new Set(gann.filter((g) => g.kind === "label").map((g) => g.color));
  assert.ok(gannColors.size >= 6, "Gann fan uses distinct angle colors");
});
