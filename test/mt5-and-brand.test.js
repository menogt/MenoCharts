import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { economicCalendar, yahooAvailable } from "../lib/providers.js";
import { DrawingLayer } from "../public/js/drawings.js";
import { TRADER_SWATCHES } from "../public/js/drawing-ui.js";

test("drawing styles support curated swatches, independent fill/text colors, opacity, and custom labels", () => {
  assert.equal(TRADER_SWATCHES.length, 16);
  for (const hex of TRADER_SWATCHES) assert.match(hex, /^#[a-f0-9]{6}$/i);

  const ops = [];
  const fakeCtx = {
    save() { ops.push("save"); },
    restore() { ops.push("restore"); },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    arc() {},
    fill() { ops.push(["fill", this.fillStyle, this.globalAlpha]); },
    stroke() { ops.push(["stroke", this.strokeStyle, this.globalAlpha]); },
    fillRect(x, y, w, h) { ops.push(["fillRect", this.fillStyle, w, h]); },
    fillText(text) { ops.push(["fillText", text, this.fillStyle, this.font]); },
    measureText(s) { return { width: String(s).length * 7 }; },
    setLineDash() {},
    globalAlpha: 1,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineJoin: "",
    lineCap: "",
    font: "",
    textBaseline: "",
    textAlign: "",
  };
  const fakePane = {
    cfg: { tf: "1D", symbol: "BINANCE:BTCUSDT" },
    app: { settings: {} },
    shown: [{ time: 1000, open: 100, high: 110, low: 90, close: 105, volume: 10 }],
    timeToX: (t) => t === 1000 ? 100 : 220,
    timeOfLogical: (n) => n,
    logicalOf: (t) => t,
    formatPrice: (p) => String(p),
    chart: { timeScale: () => ({ getVisibleLogicalRange: () => ({ from: 0, to: 10 }) }) },
  };
  const layer = new DrawingLayer(fakePane);
  layer.series = { priceToCoordinate: (p) => 400 - p };
  layer.items = [
    {
      id: "d1",
      type: "rect",
      color: "#f5b301",
      opacity: 0.8,
      fillColor: "#089981",
      fillOpacity: 0.35,
      textColor: "#f8fafc",
      fontSize: 15,
      bold: true,
      label: "Daily Orderblock",
      points: [
        { time: 1000, price: 100 },
        { time: 2000, price: 150 },
      ],
    },
  ];
  layer.draw(fakeCtx, { width: 800, height: 500 });

  const fillOp = ops.find((o) => Array.isArray(o) && o[0] === "fill");
  assert.ok(fillOp);
  assert.equal(fillOp[1], "#089981");
  assert.ok(Math.abs(fillOp[2] - 0.8 * 0.35) < 1e-6);

  const labelOp = ops.find((o) => Array.isArray(o) && o[0] === "fillText" && o[1] === "Daily Orderblock");
  assert.ok(labelOp);
  assert.equal(labelOp[2], "#f8fafc");
  assert.ok(labelOp[3].startsWith("bold 15px"));
});

test("open-source LICENSE, NOTICE & clickable brand links are complete", () => {
  const root = path.resolve(".");
  const lic = fs.readFileSync(path.join(root, "LICENSE"), "utf8");
  assert.match(lic, /MIT License/);
  assert.match(lic, /Menaka \/ Meno Pixels/);
  assert.match(lic, /Lewis Jackson/);

  const notice = fs.readFileSync(path.join(root, "NOTICE"), "utf8");
  assert.match(notice, /https:\/\/menopixels\.studio/);
  assert.match(notice, /https:\/\/github\.com\/menogt\/MenoCharts/);
  assert.match(notice, /TradingView Lightweight Charts/);
  assert.match(notice, /Apache License 2\.0/);
  assert.match(notice, /https:\/\/www\.tradingview\.com\//);

  const brandUi = fs.readFileSync(path.join(root, "public", "js", "brand-ui.js"), "utf8");
  assert.ok(brandUi.includes("https://menopixels.studio"));
  assert.ok(brandUi.includes("https://github.com/menogt/MenoCharts"));
  assert.ok(brandUi.includes("https://www.youtube.com/@meno6767?sub_confirmation=1"));
  assert.ok(brandUi.includes("https://www.tradingview.com/"));

  const panels = fs.readFileSync(path.join(root, "public", "js", "panels.js"), "utf8");
  assert.equal(panels.includes("TradingView's path"), false);
  assert.ok(panels.includes("Standard OHLC path"));
});

test("MENO_SAFE_WEB_FEEDS=1 disables scraped Yahoo and Forex Factory calendar calls", async () => {
  const prev = process.env.MENO_SAFE_WEB_FEEDS;
  process.env.MENO_SAFE_WEB_FEEDS = "1";
  try {
    assert.equal(yahooAvailable(), false);
    const cal = await economicCalendar();
    assert.deepEqual(cal, []);
  } finally {
    if (prev === undefined) delete process.env.MENO_SAFE_WEB_FEEDS;
    else process.env.MENO_SAFE_WEB_FEEDS = prev;
  }
});

test("MT5 bridge endpoints, MQL5 EA download, edition metadata, and web-mode blocks", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "meno-mt5-brand-"));
  const prevData = process.env.QT_DATA_DIR;
  const prevOffline = process.env.QT_OFFLINE;
  const prevWeb = process.env.MENO_WEB_MODE;

  process.env.QT_DATA_DIR = tmpDir;
  process.env.QT_OFFLINE = "1";
  delete process.env.MENO_WEB_MODE;

  const { start } = await import(`../server.js?mt5Test=${Date.now()}`);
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

  const ed = await (await fetch(`${base}/api/v1/edition`)).json();
  assert.equal(ed.defaultFeedMode, "api");
  assert.equal(ed.editionLabel, "Standard Edition");

  const st0 = await (await fetch(`${base}/api/v1/bridge/status`)).json();
  assert.equal(st0.webMode, false);
  assert.equal(st0.process.scriptFound, true);
  assert.equal(st0.process.eaFound, true);

  const eaRes = await fetch(`${base}/api/v1/bridge/ea`);
  assert.equal(eaRes.status, 200);
  assert.match(eaRes.headers.get("content-disposition") || "", /MenoChartsBridge\.mq5/);
  const eaBody = await eaRes.text();
  assert.ok(eaBody.includes("WebRequest"));
  assert.ok(eaBody.includes("/api/v1/bridge/bars"));
  assert.ok(eaBody.includes("/api/v1/bridge/tick"));

  // Ingest MT5 bars + live tick cleanly
  const nowSec = Math.floor(Date.now() / 1000) - 3600;
  const barRes = await fetch(`${base}/api/v1/bridge/bars`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      symbol: "XAUUSD",
      tf: "1h",
      broker: "Test Broker MT5",
      bars: [
        { time: nowSec - 3600, open: 2640, high: 2645, low: 2638, close: 2643, volume: 120 },
        { time: nowSec, open: 2643, high: 2648, low: 2641, close: 2646, volume: 150 },
      ],
    }),
  });
  assert.equal(barRes.status, 201);
  const barJson = await barRes.json();
  assert.equal(barJson.symbol, "MT5:XAUUSD");

  const tickRes = await fetch(`${base}/api/v1/bridge/tick`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ symbol: "XAUUSD", tf: "1h", bid: 2647, ask: 2647.4, time: nowSec + 60, broker: "Test Broker MT5" }),
  });
  assert.equal(tickRes.status, 200);

  const st1 = await (await fetch(`${base}/api/v1/bridge/status`)).json();
  assert.ok(st1.symbols.some((s) => s.symbol === "MT5:XAUUSD"));

  // Invalid symbol rejected on /bridge/start
  const badStart = await fetch(`${base}/api/v1/bridge/start`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ symbols: "XAU USD; rm -rf /" }),
  });
  assert.equal(badStart.status, 400);

  // In MENO_WEB_MODE=1, writes/start/stop are blocked (403) while /status hides host symbols and /ea downloads cleanly
  process.env.MENO_WEB_MODE = "1";
  const webStart = await fetch(`${base}/api/v1/bridge/start`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ symbols: "XAUUSD" }),
  });
  assert.equal(webStart.status, 403);

  const webStatus = await (await fetch(`${base}/api/v1/bridge/status`)).json();
  assert.equal(webStatus.webMode, true);
  assert.deepEqual(webStatus.symbols, []);
});
