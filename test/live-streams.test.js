import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.QT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "meno-streams-"));
const { StreamHub } = await import("../engine/stream-hub.js");
const { MarketDb } = await import("../engine/db.js");
const { ingestBridgeBars, ingestBridgeTick } = await import("../engine/mt5-bridge.js");
const { resample } = await import("../public/lib/series.js");

const client = () => ({ got: [], sendJson(m) { this.got.push(m); }, states() { return this.got.filter((m) => m.type === "status").map((m) => m.state); }, bars() { return this.got.filter((m) => m.type === "bar").map((m) => m.bar); } });
const sub = (symbol, tf) => ({ type: "subscribe", key: "pane", symbol, tf });
const pass = (seconds) => { for (let i = 0; i < seconds; i++) mock.timers.tick(1000); };

function network(t) {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_800_000_000_000 });
  t.after(() => mock.timers.reset());
  const net = { online: true, sockets: [], open: 0 };
  net.hub = new StreamHub({ offline: false, wsFactory: () => {
    const ws = { send() {}, close() { if (!ws.closed) { ws.closed = true; net.open--; } } };
    net.sockets.push(ws);
    net.open++;
    setTimeout(() => { if (ws.closed) return; if (net.online) ws.onopen?.(); else { net.open--; ws.closed = true; ws.onclose?.(); } }, 10);
    return ws;
  } });
  t.after(() => net.hub.close());
  net.drop = () => { net.online = false; const ws = net.sockets.at(-1); ws.closed = true; net.open--; ws.onclose(); };
  return net;
}

test("a live stream comes back after an outage of any length", async (t) => {
  const net = network(t), c = client();
  await net.hub.handleMessage(c, sub("BINANCE:BTCUSDT", "1h"));
  pass(1);
  assert.deepEqual(c.states(), ["live"]);
  net.drop();
  pass(3600);
  assert.equal(c.states().at(-1), "polling-fallback");
  assert.ok(net.sockets.length < 80, `retries stay gentle (${net.sockets.length} in an hour)`);
  net.online = true;
  pass(61);
  assert.equal(c.states().at(-1), "live");
  assert.equal(net.open, 1);
});

test("a page opened during an outage is told the truth and reconnects at once", async (t) => {
  const net = network(t), first = client(), second = client(), third = client();
  await net.hub.handleMessage(first, sub("BINANCE:BTCUSDT", "1h"));
  pass(1);
  net.drop();
  pass(300);
  net.hub.removeClient(first);
  await net.hub.handleMessage(second, sub("BINANCE:BTCUSDT", "1h"));
  assert.deepEqual(second.states(), ["polling-fallback"]);
  net.online = true;
  const before = net.sockets.length;
  await net.hub.handleMessage(third, sub("BINANCE:BTCUSDT", "1h"));
  pass(120);
  assert.equal(second.states().at(-1), "live");
  assert.equal(third.states().at(-1), "live");
  assert.ok(net.sockets.length - before <= 2);
  assert.equal(net.open, 1);
});

test("a socket that goes silent without closing is replaced, a busy one is left alone", async (t) => {
  const net = network(t), c = client();
  await net.hub.handleMessage(c, sub("BINANCE:BTCUSDT", "1h"));
  pass(1);
  const kline = JSON.stringify({ k: { t: 1_800_000_000_000, o: 1, h: 1, l: 1, c: 1, v: 1 } });
  for (let i = 0; i < 20; i++) { net.sockets[0].onmessage({ data: kline }); pass(60); }
  assert.equal(net.sockets.length, 1);
  pass(300);
  assert.ok(net.sockets.length > 1);
  assert.equal(c.states().at(-1), "live");
  assert.equal(net.open, 1);
});

test("a refused subscription (closed market) is asked again later", async (t) => {
  const net = network(t), c = client();
  await net.hub.handleMessage(c, sub("DERIV:FRXXAUUSD", "1h"));
  pass(1);
  net.sockets[0].onmessage({ data: JSON.stringify({ error: { message: "This market is presently closed." } }) });
  assert.equal(c.got.at(-1).reason, "This market is presently closed.");
  pass(62);
  assert.equal(net.sockets.length, 2);
  assert.equal(c.states().at(-1), "live");
});

const HOUR = 1_700_002_800 - (1_700_002_800 % 14_400);
const minutes = (from, count) => Array.from({ length: count }, (_, i) => ({ time: from + i * 60, open: 100 + i, high: 101 + i, low: 99 + i, close: 100.5 + i, volume: 10 }));

test("a higher MT5 timeframe streams the same candle the stored bars add up to", async (t) => {
  const db = new MarketDb({ dbPath: ":memory:" }), hub = new StreamHub({ db }), c = client();
  t.after(() => { hub.close(); db.close(); });
  const send = (tf, mid, time) => ingestBridgeTick(db, null, { symbol: "XAUUSD", tf, mid, time, broker: "T" }, hub);
  const hour = () => {
    const [row] = db.listSymbolFeeds("MT5:XAUUSD", "mt5-bridge").filter((r) => r.tf === "1m");
    return resample(db.readCandles(row.datasetHash, { limit: 5000 }), "1h").at(-1);
  };
  ingestBridgeBars(db, { symbol: "XAUUSD", tf: "1m", bars: minutes(HOUR, 30), broker: "T" }, hub);
  await hub.handleMessage(c, sub("MT5:XAUUSD", "1h"));
  for (let i = 0; i < 20; i++) send("1m", 130, HOUR + 30 * 60 + i);
  assert.deepEqual(c.bars().at(-1), { time: HOUR, open: 100, high: 130, low: 99, close: 130, volume: 320 });
  // Across minutes, a new low, an hour boundary, and history sent again: always what the stored bars say.
  for (const [mid, at] of [[90, 31 * 60], [95, 31 * 60 + 5], [140, 45 * 60], [120, 59 * 60 + 59], [121, 3600], [119, 3600 + 61]]) {
    send("1m", mid, HOUR + at);
    assert.deepEqual(c.bars().at(-1), hour());
  }
  ingestBridgeBars(db, { symbol: "XAUUSD", tf: "1m", bars: [{ time: HOUR + 3600, open: 50, high: 150, low: 40, close: 100, volume: 7 }], broker: "T" }, hub);
  assert.deepEqual(c.bars().at(-1), hour());
  assert.equal(c.bars().at(-1).low, 40);
});

test("when a bridge sends several timeframes, a missing one follows the largest that fits", async (t) => {
  const db = new MarketDb({ dbPath: ":memory:" }), hub = new StreamHub({ db }), c = client(), odd = client();
  t.after(() => { hub.close(); db.close(); });
  const fives = resample(minutes(HOUR, 30), "5m");
  ingestBridgeBars(db, { symbol: "XAUUSD", tf: "1m", bars: minutes(HOUR + 20 * 60, 10), broker: "T" }, hub);
  ingestBridgeBars(db, { symbol: "XAUUSD", tf: "5m", bars: fives, broker: "T" }, hub);
  await hub.handleMessage(c, sub("MT5:XAUUSD", "1h"));
  await hub.handleMessage(odd, sub("MT5:XAUUSD", "7m"));
  for (let i = 0; i < 3; i++) for (const tf of ["1m", "5m"]) ingestBridgeTick(db, null, { symbol: "XAUUSD", tf, mid: 131, time: HOUR + 30 * 60 + i, broker: "T" }, hub);
  // The first 1m tick arrives before any 5m tick; from then on every bar has the full hour's open.
  assert.ok(c.bars().slice(1).every((b) => b.open === 100 && b.low === 99), JSON.stringify(c.bars()));
  assert.equal(c.bars().at(-1).volume, 303);
  assert.equal(odd.bars().length, 3, "7m can only be built from 1m");
});
