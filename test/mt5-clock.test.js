// MetaTrader reports the broker's wall clock. These tests cover working out what that clock is, and that
// everything leaving the server is in UTC while storage keeps the broker's own bars.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.QT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "meno-clock-"));
process.env.QT_OFFLINE = "1";
delete process.env.MENO_WEB_MODE;
const { MarketDb } = await import("../engine/db.js");
const { StateDb } = await import("../engine/state-db.js");
const { StreamHub } = await import("../engine/stream-hub.js");
const { ingestBridgeBars, ingestBridgeTick } = await import("../engine/mt5-bridge.js");
const { describeClock, getClock, inferClock, insideOf, isSummer, moveDrawings, observeTick, offsetAt, publicSnapshot, toBroker, toUtc } = await import("../engine/mt5-clock.js");
const { datasetKey } = await import("../public/lib/feed-identity.js");

const H = 3600, DAY = 24 * H;
const at = (iso) => Date.parse(iso) / 1000;
const NEW_YORK_CLOSE = { base: 2 * H, dst: "us" }; // most forex brokers: UTC+2, UTC+3 in US summer time
const CLOCKS = [NEW_YORK_CLOSE, { base: 2 * H, dst: "eu" }, { base: 0, dst: "eu" }, { base: H, dst: "eu" }, { base: 3 * H, dst: "none" }, { base: 0, dst: "none" }];
const WINTER = at("2026-12-16T12:00:00Z"), SUMMER = at("2026-07-15T12:00:00Z");

const formats = new Map();
const zoneOffset = (zone, utc) => { // of a time on a whole or half hour, from the time zone database
  if (!formats.has(zone)) formats.set(zone, new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", hour: "numeric", minute: "numeric" }));
  const [h, m] = formats.get(zone).format(utc * 1000).split(":").map(Number), diff = (h * H + m * 60 - (utc % DAY)) % DAY;
  return diff > 12 * H ? diff - DAY : diff < -12 * H ? diff + DAY : diff;
};
// Forex trades from Sunday 17:00 to Friday 17:00 in New York.
const forexOpen = (utc) => {
  const local = new Date((utc + zoneOffset("America/New_York", utc)) * 1000), day = local.getUTCDay(), hour = local.getUTCHours();
  return day === 0 ? hour >= 17 : day === 5 ? hour < 17 : day !== 6;
};
const hourly = (clock, end, count) => {
  const out = [];
  for (let t = end - (end % H); out.length < count; t -= H) if (forexOpen(t)) out.push({ time: toBroker(t, "1h", clock), open: 1, high: 2, low: 0.5, close: 1.5, volume: 1 });
  return out.reverse();
};
const market = (t, options) => { const db = new MarketDb({ dbPath: ":memory:", ...options }); t.after(() => db.close()); return db; };
const clockAt = (t, sec) => { mock.timers.enable({ apis: ["Date"], now: sec * 1000 }); t.after(() => mock.timers.reset()); return { pass: (s) => mock.timers.tick(s * 1000) }; };
const bar = (time, price = 100) => ({ time, open: price, high: price + 1, low: price - 1, close: price, volume: 5 });

test("summer time follows the real US and European rules", () => {
  for (let t = at("2024-01-01T00:30:00Z"); t < at("2029-01-01T00:00:00Z"); t += 5 * H) {
    assert.equal(isSummer("us", t), zoneOffset("America/New_York", t) === -4 * H, new Date(t * 1000).toISOString());
    assert.equal(isSummer("eu", t), zoneOffset("Europe/London", t) === H, new Date(t * 1000).toISOString());
  }
  for (const [rule, change] of [["us", "2026-03-08T07:00:00Z"], ["us", "2026-11-01T06:00:00Z"], ["eu", "2026-03-29T01:00:00Z"], ["eu", "2026-10-25T01:00:00Z"]])
    assert.notEqual(isSummer(rule, at(change) - 1), isSummer(rule, at(change)), change);
});

test("broker time converts to UTC and back, except in the hour that a clock repeats", () => {
  for (const clock of CLOCKS) {
    let wrong = 0;
    for (let t = at("2025-01-01T00:00:00Z"); t < at("2027-01-01T00:00:00Z"); t += H) if (toUtc(toBroker(t, "1h", clock), "1h", clock) !== t) wrong++;
    assert.equal(wrong, clock.dst === "none" ? 0 : 2, JSON.stringify(clock));
  }
  assert.equal(toUtc(at("2026-07-15T00:00:00Z"), "1D", NEW_YORK_CLOSE), at("2026-07-15T00:00:00Z"), "daily bars keep the broker's date");
  assert.equal(toUtc(123, "1h", null), 123, "nothing changes while the clock is unknown");
  assert.equal(describeClock(NEW_YORK_CLOSE), "UTC+2, UTC+3 in US summer time");
  assert.equal(describeClock({ base: 5.5 * H, dst: "none" }), "UTC+5:30");
});

test("a broker's summer time rule is worked out from when its weeks open", (t) => {
  for (const now of [WINTER, SUMMER]) for (const clock of CLOCKS) {
    clockAt(t, now);
    const db = market(t);
    ingestBridgeBars(db, { symbol: "XAUUSD", tf: "1h", broker: "B", utcOffset: offsetAt(clock, now), bars: hourly(clock, now, 6000) });
    assert.deepEqual(getClock(db, "B"), clock, `${JSON.stringify(clock)} seen on ${new Date(now * 1000).toISOString()}`);
    mock.timers.reset();
  }
});

test("without a year of bars, the usual forex clocks are assumed", () => {
  assert.deepEqual(inferClock(2 * H, WINTER), NEW_YORK_CLOSE);
  assert.deepEqual(inferClock(3 * H, SUMMER), NEW_YORK_CLOSE);
  assert.deepEqual(inferClock(H, WINTER), { base: H, dst: "eu" });
  assert.deepEqual(inferClock(0, WINTER), { base: 0, dst: "none" });
  assert.deepEqual(inferClock(3 * H, WINTER), { base: 3 * H, dst: "none" });
});

test("bridges that don't report an offset: live ticks reveal it, old ones never do", (t) => {
  const db = market(t), see = (tick, now) => observeTick(db, "B", "XAUUSD", tick, now).clock;
  const friday = at("2026-12-18T21:59:58Z") + 2 * H;
  for (let s = 0; s < 40 * H; s += 1800) assert.equal(see(friday, at("2026-12-19T09:00:00Z") + s), null, "Friday's last price, resent over the weekend");
  assert.equal(see(WINTER + 2 * H, WINTER), null, "one tick proves nothing");
  assert.equal(see(WINTER + 2 * H + 1, WINTER + 1), null);
  assert.deepEqual(see(WINTER + 2 * H + 5, WINTER + 5), NEW_YORK_CLOSE);
  assert.deepEqual(see(WINTER + 9 * H, WINTER + 9), NEW_YORK_CLOSE, "a stray tick changes nothing");
  assert.deepEqual(see(WINTER + 9 * H + 1, WINTER + 60), NEW_YORK_CLOSE);
  // The broker really moves to another clock.
  see(WINTER + 3 * H + 100, WINTER + 100);
  assert.deepEqual(see(WINTER + 3 * H + 105, WINTER + 105), { base: 3 * H, dst: "none" });
});

test("a reported offset that contradicts the bars or ticks is not believed", (t) => {
  clockAt(t, WINTER);
  const db = market(t), clean = { symbol: "XAUUSD", broker: "B" }, broker = WINTER + 2 * H;
  ingestBridgeBars(db, { ...clean, tf: "1m", utcOffset: 0, bars: [bar(broker - 60), bar(broker)] });
  assert.equal(getClock(db, "B"), null, "bars can't be from the future");
  ingestBridgeTick(db, null, { ...clean, tf: "1m", mid: 100, time: broker, utcOffset: 5 * H });
  assert.equal(getClock(db, "B"), null, "a live tick is from now");
  ingestBridgeTick(db, null, { ...clean, tf: "1m", mid: 100, time: broker, utcOffset: 2 * H });
  assert.deepEqual(getClock(db, "B"), NEW_YORK_CLOSE);
  for (const wrong of [3 * H, 5 * H]) for (const tf of ["1m", "1h", "1D"]) ingestBridgeBars(db, { ...clean, tf, utcOffset: wrong, bars: [bar(broker - (broker % 60))] });
  assert.deepEqual(getClock(db, "B"), NEW_YORK_CLOSE, "a wrong report later on doesn't replace what live prices showed");
  for (const odd of [NaN, "7200", null, 99 * H, Infinity]) ingestBridgeTick(db, null, { ...clean, tf: "1m", mid: 100, time: broker, utcOffset: odd });
  assert.deepEqual(getClock(db, "B"), NEW_YORK_CLOSE);
});

test("what is known about a broker survives a restart and is separate per broker", (t) => {
  clockAt(t, WINTER);
  const file = path.join(process.env.QT_DATA_DIR, "restart.db");
  const first = new MarketDb({ dbPath: file });
  ingestBridgeTick(first, null, { symbol: "XAUUSD", tf: "1m", broker: "A", mid: 100, time: WINTER + 2 * H, utcOffset: 2 * H });
  ingestBridgeTick(first, null, { symbol: "EURUSD", tf: "1m", broker: "B", mid: 1, time: WINTER, utcOffset: 0 });
  first.close();
  const again = new MarketDb({ dbPath: file });
  t.after(() => again.close());
  assert.deepEqual(getClock(again, "A"), NEW_YORK_CLOSE);
  assert.deepEqual(getClock(again, "B"), { base: 0, dst: "none" });
  assert.equal(getClock(again, "C"), null);
});

test("live bars go out in UTC, higher timeframes keep the broker's boundaries, and a new clock changes the dataset", async (t) => {
  clockAt(t, WINTER);
  const db = market(t), hub = new StreamHub({ db, offline: true });
  t.after(() => hub.close());
  const got = { "1h": [], "4h": [] };
  const listen = async (tf) => hub.handleMessage({ sendJson: (m) => m.type === "bar" && got[tf].push(m) }, { type: "subscribe", key: tf, symbol: "MT5:XAUUSD", tf });
  const broker = WINTER + 2 * H, bars = hourly(NEW_YORK_CLOSE, WINTER, 300);
  ingestBridgeBars(db, { symbol: "XAUUSD", tf: "1h", broker: "B", bars }, hub);
  await listen("1h");
  await listen("4h");
  const tick = (extra) => ingestBridgeTick(db, null, { symbol: "XAUUSD", tf: "1h", broker: "B", mid: 1.7, time: broker + 30, ...extra }, hub);
  tick();
  const before = got["1h"].at(-1);
  assert.equal(before.bar.time, broker, "still unconverted while the clock is unknown");
  tick({ utcOffset: 2 * H });
  const h1 = got["1h"].at(-1), h4 = got["4h"].at(-1);
  assert.equal(h1.bar.time, WINTER);
  assert.notEqual(datasetKey(h1.feed), datasetKey(before.feed), "charts see that their bars must be loaded again");
  assert.equal((h4.bar.time + 2 * H) % (4 * H), 0, "4h starts at 00:00, 04:00, ... in the broker's time");
  assert.equal(h4.bar.time, WINTER - 2 * H);
  assert.equal(h4.feed.clock, h1.feed.clock);
  ingestBridgeBars(db, { symbol: "XAUUSD", tf: "1h", broker: "B", bars: bars.slice(-3) }, hub);
  assert.equal(got["1h"].at(-1).reload, undefined, "the regular top-up is just the latest bars");
  ingestBridgeBars(db, { symbol: "XAUUSD", tf: "1h", broker: "B", bars }, hub);
  assert.equal(got["1h"].at(-1).reload, true, "resent history tells charts to load the bars before this one");
});

test("a late tick changes its own bar without flattening it", (t) => {
  clockAt(t, WINTER);
  const db = market(t), m = WINTER + 2 * H;
  ingestBridgeBars(db, { symbol: "XAUUSD", tf: "1m", broker: "B", bars: [bar(m - 60, 100), bar(m, 200)] });
  const { bar: late } = ingestBridgeTick(db, null, { symbol: "XAUUSD", tf: "1m", broker: "B", mid: 100.5, time: m - 1 });
  assert.deepEqual(late, { time: m - 60, open: 100, high: 101, low: 99, close: 100.5, volume: 6 });
});

test("the API answers in UTC, reads ranges in UTC, and moves old drawings once", async (t) => {
  const { start } = await import("../server.js");
  const { server, port } = await start(0);
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json", "x-qt": "1" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const json = await r.json();
    assert.ok(r.ok, `${method} ${url}: ${r.status} ${JSON.stringify(json).slice(0, 200)}`);
    return json;
  };
  const now = Math.floor(Date.now() / 1000), hour = now - (now % H), off = 3 * H;
  const send = (tf, bars, extra) => call("POST", "/api/v1/bridge/bars", { symbol: "BTCUSD.X", tf, broker: "API", bars, ...extra });
  const day = now + off - ((now + off) % DAY);
  const h1 = Array.from({ length: 200 }, (_, i) => bar(hour + off - (199 - i) * H, 100 + i));
  await send("1h", h1);
  await send("1D", Array.from({ length: 30 }, (_, i) => bar(day - (29 - i) * DAY)));
  const trend = { id: "a", type: "trend", points: [{ time: hour + off - 5 * H, price: 1 }, { time: hour + off - H, price: 2 }] };
  const daily = { id: "d", type: "hline", points: [{ time: day - 3 * DAY, price: 1 }] };
  await call("PATCH", "/api/v1/state", { ops: [{ path: ["drawings", "MT5:BTCUSD.X"], value: [trend, daily] }] }).catch(() => call("PUT", "/api/v1/state", { drawings: { "MT5:BTCUSD.X": [trend, daily] } }));
  const line = { line: { t1: trend.points[0].time, p1: 1, t2: trend.points[1].time, p2: 2, extend: "right" } };
  for (const symbol of ["MT5:BTCUSD.X", "BINANCE:BTCUSDT"]) await call("POST", "/api/alerts", { symbol, tf: "1h", conditions: [{ left: "close", op: ">", right: line }] });
  const events = [], stream = await fetch(base + "/api/events");
  (async () => { try { for await (const part of stream.body) events.push(Buffer.from(part).toString()); } catch { /* the server closed */ } })();
  const candles = async (q) => (await call("GET", `/api/candles?symbol=MT5:BTCUSD.X&${q}`));
  assert.equal((await candles("tf=1h&limit=50")).candles.at(-1).time, hour + off, "unknown clock: as sent");

  await call("POST", "/api/v1/bridge/tick", { symbol: "BTCUSD.X", tf: "1h", broker: "API", mid: 300, time: now + off, utcOffset: off });
  for (const url of ["/api/candles?symbol=MT5:BTCUSD.X&tf=1h&limit=50", "/api/v1/candles?symbol=MT5:BTCUSD.X&tf=1h&limit=50"]) {
    const r = await call("GET", url);
    assert.equal(r.candles.at(-1).time, hour, url);
    assert.match(r.clockNote, /^Your broker's clock is UTC\+/);
  }
  const h4 = await candles("tf=4h&limit=20");
  assert.ok(h4.candles.every((c) => (c.time + off) % (4 * H) === 0), "4h built from 1h keeps the broker's boundaries");
  assert.equal((await candles("tf=1D&limit=20")).candles.at(-1).time, day, "daily bars keep the broker's date");
  const older = await call("GET", `/api/v1/candles?symbol=MT5:BTCUSD.X&tf=1h&limit=10&before=${hour - 20 * H}`);
  assert.equal(older.candles.length, 10);
  assert.ok(older.candles.every((c) => c.time <= hour - 20 * H && c.time > hour - 32 * H), "scrolling back continues where the chart ends");

  const drawings = async () => (await call("GET", "/api/v1/state")).drawings["MT5:BTCUSD.X"];
  const moved = await drawings();
  assert.deepEqual(moved.find((d) => d.id === "a").points.map((p) => p.time), trend.points.map((p) => p.time - off));
  assert.deepEqual(moved.find((d) => d.id === "d").points, daily.points, "drawings on daily dates stay");
  const lines = Object.fromEntries((await call("GET", "/api/alerts")).map((a) => [a.symbol, [a.right.line.t1, a.conditions[0].right.line.t1, a.conditions[0].right.line.t2]]));
  assert.deepEqual(lines["MT5:BTCUSD.X"], [line.line.t1 - off, line.line.t1 - off, line.line.t2 - off], "alerts on drawn lines move too");
  assert.deepEqual(lines["BINANCE:BTCUSDT"], [line.line.t1, line.line.t1, line.line.t2]);
  for (let i = 0; i < 100 && !events.join("").includes("event: state"); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(events.join("").includes("event: state"), "open windows are told");
  await send("1h", h1, { utcOffset: off });
  await call("POST", "/api/v1/bridge/tick", { symbol: "BTCUSD.X", tf: "1h", broker: "API", mid: 300, time: now + off, utcOffset: off });
  assert.deepEqual(await drawings(), moved, "and are never moved again");
});

test("drawings move once per symbol, in saved workspaces too, even after the candle store is cleared", (t) => {
  const state = new StateDb({ dbPath: ":memory:" });
  t.after(() => state.close());
  clockAt(t, WINTER);
  const d = [{ id: "x", points: [{ time: WINTER + 2 * H, price: 1 }] }];
  state.patchState({ drawings: { "MT5:XAUUSD": d, "MT5:NEW": d }, workspaces: [{ id: "w", name: "W", snapshot: { drawings: { "MT5:XAUUSD": d } } }] });
  const learn = (db) => ingestBridgeTick(db, null, { symbol: "XAUUSD", tf: "1m", broker: "B", mid: 100, time: WINTER + 2 * H, utcOffset: 2 * H }, null, { stateDb: state });
  learn(market(t));
  learn(market(t));
  const s = state.getState();
  assert.equal(s.drawings["MT5:XAUUSD"][0].points[0].time, WINTER);
  assert.equal(s.workspaces[0].snapshot.drawings["MT5:XAUUSD"][0].points[0].time, WINTER);
  assert.equal(s.drawings["MT5:NEW"][0].points[0].time, WINTER + 2 * H, "symbols without MT5 bars are left alone");
  assert.deepEqual(moveDrawings([{ id: "odd" }, null, { points: [{ price: 1 }] }], null, NEW_YORK_CLOSE), [{ id: "odd" }, null, { points: [{ price: 1 }] }]);
});

test("drawings follow when a broker's clock turns out to be another one", (t) => {
  const state = new StateDb({ dbPath: ":memory:" }), db = market(t);
  t.after(() => state.close());
  const told = [], user = { stateDb: state, changed: () => told.push(1) };
  const candle = at("2026-01-14T10:00:00Z") + 3 * H; // 13:00 on the broker's clock, which is always UTC+3
  state.patchState({ drawings: { "MT5:XAUUSD": [{ id: "x", points: [{ time: candle, price: 1 }] }] } });
  const seen = (now, broker = "B") => {
    clockAt(t, now);
    ingestBridgeTick(db, null, { symbol: "XAUUSD", tf: "1m", broker, mid: 100, time: now + 3 * H, utcOffset: 3 * H }, null, user);
    mock.timers.reset();
    return [state.getState().drawings["MT5:XAUUSD"][0].points[0].time, toUtc(candle, "1h", getClock(db, broker))];
  };
  const july = seen(SUMMER);
  assert.deepEqual(getClock(db, "B"), NEW_YORK_CLOSE, "UTC+3 in July is usually a UTC+2 broker");
  assert.equal(july[0], july[1], "the drawing is on its candle");
  const december = seen(WINTER);
  assert.deepEqual(getClock(db, "B"), { base: 3 * H, dst: "none" });
  assert.equal(december[1], at("2026-01-14T10:00:00Z"));
  assert.equal(december[0], december[1], "and still is after the correction");
  assert.equal(told.length, 2, "open windows are told each time");
  assert.equal(seen(WINTER + 60, "Another")[0], december[0], "another broker's candles are in UTC too: nothing to move");
  assert.equal(told.length, 2);
});

test("a server that changes its clock some hours early or late keeps its summer time rule", (t) => {
  const db = market(t), tick = (iso, offset) => {
    clockAt(t, at(iso));
    ingestBridgeTick(db, null, { symbol: "BTCUSD", tf: "1m", broker: "B", mid: 100, time: at(iso) + offset, utcOffset: offset });
    mock.timers.reset();
    return getClock(db, "B");
  };
  for (const [iso, offset] of [["2026-03-06T12:00:00Z", 2], ["2026-03-08T00:00:30Z", 3], ["2026-03-08T06:59:00Z", 3], ["2026-03-08T07:01:00Z", 3], ["2026-03-20T00:00:00Z", 3], ["2026-11-01T00:00:30Z", 2], ["2026-11-01T20:00:00Z", 3], ["2026-11-03T00:00:00Z", 2]])
    assert.deepEqual(tick(iso, offset * H), NEW_YORK_CLOSE, iso);
  assert.deepEqual(tick("2026-11-10T00:00:00Z", 3 * H), { base: 3 * H, dst: "none" }, "a week later it means something");
});

test("shorter bars are found inside the broker's day they belong to", () => {
  const feed = { id: "mt5-bridge", tf: "5m", clock: "120us" }, shown = [];
  for (let t = at("2026-03-04T00:00:00Z"); t < at("2026-03-13T00:00:00Z"); t += 300) shown.push({ time: t, open: t, high: t, low: t, close: t });
  const stored = shown.map((b) => ({ ...b, time: toBroker(b.time, "5m", NEW_YORK_CLOSE) }));
  for (const outer of ["1D", "1W"]) assert.deepEqual(insideOf(outer, shown, feed).map((b) => b.time), stored.map((b) => b.time), outer);
  assert.equal(insideOf("4h", shown, feed), shown, "4h bars are in UTC as well");
  assert.equal(insideOf("1D", shown, { ...feed, clock: undefined }), shown);
  assert.equal(insideOf("1D", shown, { ...feed, tf: "1D" }), shown);
});

test("topping up the latest bars doesn't read or count the whole history", (t) => {
  clockAt(t, WINTER);
  const db = market(t), all = Array.from({ length: 2000 }, (_, i) => bar(WINTER + 2 * H - (1999 - i) * 60, i));
  const send = (bars) => ingestBridgeBars(db, { symbol: "XAUUSD", tf: "1m", broker: "B", bars, utcOffset: 2 * H });
  assert.equal(send(all).stored, 2000);
  const read = db.readCandles.bind(db), count = db._stmts.countCandlesForDataset;
  let most = 0, counts = 0;
  db.readCandles = (hash, options) => { most = Math.max(most, options.limit); return read(hash, options); };
  db._stmts.countCandlesForDataset = { get: (h) => { counts++; return count.get(h); } };
  const next = [bar(all.at(-1).time, 5), bar(all.at(-1).time + 60, 6)], r = send(next);
  assert.deepEqual([r.stored, r.latestTime, most, counts], [2001, next[1].time, 1, 0]);
  assert.deepEqual(read(db.listFeedsById("mt5-bridge")[0].datasetHash, { limit: 2 }), next);
});

test("history from many charts at once looks up each symbol's weeks once per push", (t) => {
  clockAt(t, WINTER);
  const db = market(t), pairs = ["EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "NZDUSD", "USDCAD", "USDCHF", "EURGBP", "EURJPY", "GBPJPY", "XAUUSD", "XAGUSD"];
  const read = db.barsAfterGap.bind(db), looked = [];
  db.barsAfterGap = (hash, range) => { looked.push(hash); return read(hash, range); };
  const bars = Array.from({ length: 1500 }, (_, i) => bar(Math.floor(WINTER / H) * H + 2 * H - (1499 - i) * H, 100));
  for (let round = 0; round < 2; round++) for (const symbol of pairs) {
    looked.length = 0;
    ingestBridgeBars(db, { symbol, tf: "1h", broker: "B", bars, utcOffset: 2 * H });
    assert.ok(looked.length <= 1 + (symbol === pairs[0]), `${symbol}: ${looked.length}`);
  }
  assert.deepEqual(getClock(db, "B"), NEW_YORK_CLOSE);
});

test("new weeks that fit two rules don't change the one that is known", () => {
  const winterWeeks = Array.from({ length: 6 }, (_, i) => at("2026-01-05T00:00:00Z") + i * 7 * 24 * H);
  assert.deepEqual(inferClock(2 * H, WINTER, [winterWeeks]), NEW_YORK_CLOSE);
  assert.deepEqual(inferClock(2 * H, WINTER, [winterWeeks], "eu"), { base: 2 * H, dst: "eu" });
});

test("stored MT5 bars stay in broker time", (t) => {
  clockAt(t, WINTER);
  const db = market(t), bars = hourly(NEW_YORK_CLOSE, WINTER, 50);
  ingestBridgeBars(db, { symbol: "XAUUSD", tf: "1h", broker: "B", bars, utcOffset: 2 * H });
  const [row] = db.listSymbolFeeds("MT5:XAUUSD", "mt5-bridge");
  const raw = db.readCandles(row.datasetHash ?? row.hash, { limit: 100 });
  assert.deepEqual(raw.map((b) => b.time), bars.map((b) => b.time));
  const out = publicSnapshot(db, { feed: { id: "mt5-bridge", venue: "B", tf: "1h" }, candles: raw });
  assert.equal(out.candles.at(-1).time, WINTER);
  assert.equal(raw.at(-1).time, WINTER + 2 * H, "converting never changes the bars it was given");
});

test("live ticks don't recount the whole history, and the limit still holds", (t) => {
  const db = market(t, { maxBarsPerDataset: 1000 });
  const feed = { id: "mt5-bridge", requested: "MT5:X", instrument: "MT5:X", venue: "B", type: "forex", tf: "1m", delaySeconds: 0 };
  const real = db._stmts.countCandlesForDataset;
  let counts = 0;
  db._stmts.countCandlesForDataset = { get: (h) => { counts++; return real.get(h); } };
  for (let i = 0; i < 3000; i++) for (let k = 0; k < 2; k++) db.upsertBar(feed, bar(60 * i, 100 + k));
  const [row] = db.listSymbolFeeds("MT5:X", "mt5-bridge");
  const kept = db.readCandles(row.datasetHash ?? row.hash, { limit: 5000 });
  assert.ok(kept.length > 980 && kept.length <= 1000, `${kept.length} bars kept`);
  assert.equal(kept.at(-1).time, 60 * 2999);
  assert.equal(kept[0].time, 60 * (3000 - kept.length), "only the oldest bars go");
  assert.ok(counts < 250, `counted ${counts} times for 6000 ticks`);
});
