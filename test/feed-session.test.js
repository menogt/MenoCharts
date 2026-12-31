import { test } from "node:test";
import assert from "node:assert/strict";
import { datasetKey, feedStatus, marketClosed, mergeCandles, reconcileFeed } from "../public/lib/feed-identity.js";
import { api } from "../public/js/api.js";

globalThis.window = { LightweightCharts: {} };
const { ChartPane } = await import("../public/js/chart.js");
const bar = (time, close) => ({ time, open: close, high: close, low: close, close, volume: 1 });
const sym = "BINANCE:BTCUSDT";
const result = (id, instrument, type, candles, requested = sym) => ({
  symbol: requested, tf: "1m", provider: id,
  feed: { id, venue: id, requested, instrument, type, tf: "1m" },
  candles, notes: [], verifiedAt: new Date().toISOString(),
});

test("same-feed backfill sorts bars, deduplicates and replaces the forming bar; failover replaces the dataset", () => {
  const start = result("binance", sym, "crypto-spot", [bar(60, 99), bar(180, 103)]);
  const patch = result("binance", sym, "crypto-spot", [bar(180, 105), bar(120, 100), bar(180, 106)]);
  const merged = reconcileFeed(start, patch, 20);
  assert.deepEqual(merged.candles, [bar(60, 99), bar(120, 100), bar(180, 106)]);
  const replacement = result("coinbase", "COINBASE:BTC-USD", "crypto-spot", [bar(180, 201)]);
  assert.notEqual(datasetKey(start.feed), datasetKey(replacement.feed));
  assert.deepEqual(reconcileFeed(merged, replacement, 20).candles, [bar(180, 201)]);
  assert.equal(reconcileFeed(replacement, { ...start, failed: true }, 20).feed.id, "coinbase");
  assert.deepEqual(mergeCandles([], [bar(120, Infinity), bar(60, 4)]), [bar(60, 4)]);
});

test("a scheduled forex closure and an open-market outage show different statuses", () => {
  const time = (value) => Date.parse(value) / 1000;
  const feed = { id: "oanda", type: "forex" };
  const saturday = time("2026-11-28T12:00:00Z");
  const fridayClose = time("2026-11-27T21:55:00Z");
  assert.equal(feedStatus(feed, fridayClose, 300, { failed: true, now: saturday }), "Market Closed");
  assert.equal(feedStatus(feed, fridayClose, 300, { failed: true, now: time("2026-11-30T12:00:00Z") }), "Stale");
  assert.equal(feedStatus({ type: "crypto-spot" }, fridayClose, 300, { failed: true, now: saturday }), "Stale");
  assert.equal(marketClosed("forex", time("2026-07-05T20:59:00Z"), "oanda"), true);
  assert.equal(marketClosed("forex", time("2026-07-05T21:01:00Z"), "oanda"), false);
});

test("a Nasdaq preview does not replace the active stock chart, its viewport or drawings", () => {
  const stock = "US:NVDA";
  const make = (id, candles) => result(id, stock, "other", candles, stock);
  const chart = Object.create(ChartPane.prototype);
  const view = { from: 60, to: 180 };
  const drawings = { items: [{ id: "trendline", points: [{ time: 60, price: 99 }, { time: 180, price: 105 }] }] };
  Object.assign(chart, { cfg: { symbol: stock, tf: "1m", type: "candles", view }, app: { settings: {} }, drawings });
  chart.updateLegend = chart.showMsg = chart.render = () => {};
  const full = make("yahoo", [bar(60, 99), bar(180, 103)]);
  const preview = make("nasdaq", [bar(240, 110)]);
  chart.applyFeed(full, false);
  chart.applyFeed(preview, false);
  assert.deepEqual(chart.bars, full.candles);
  assert.equal(chart.feedSnapshot.pricePreview.price, 110);
  assert.equal(chart.drawings, drawings);
  assert.equal(chart.cfg.view, view);
  assert.equal(chart.displayType(), "candles");
  const fresh = Object.create(ChartPane.prototype);
  Object.assign(fresh, { cfg: chart.cfg, app: chart.app, updateLegend() {}, showMsg() {}, render() {} });
  fresh.applyFeed(preview, false);
  assert.equal(fresh.displayType(), "line");
  assert.equal(fresh.showVolume(), false);
  fresh.applyFeed({ ...full, failed: true }, false);
  assert.deepEqual(fresh.bars, full.candles);
});

test("an indicator's saved start time follows its MT5 candles, and nothing else", () => {
  const t = Date.parse("2026-12-16T13:00:00Z") / 1000, H = 3600;
  const make = (cfg = {}) => Object.assign(Object.create(ChartPane.prototype), {
    cfg: { indicators: [{ id: "avwap", params: { anchor: t, src: "hlc3" } }, { id: "ema", params: { len: 9 } }], ...cfg },
    saved: 0, app: { persist() { chart.saved++; } },
  });
  const mt5 = (clock, venue = "Broker") => ({ id: "mt5-bridge", venue, clock });
  const see = (feed) => { chart.settleAnchors(feed); return [(chart.cfg.indicators[0].params.anchor - t) / H, chart.saved]; };
  let chart = make();
  assert.deepEqual(see(mt5()), [0, 0], "the clock isn't known yet");
  assert.deepEqual(see(mt5("120us")), [-2, 1]);
  assert.deepEqual(see(mt5("120us")), [-2, 1], "once");
  chart = Object.assign(make(), { cfg: JSON.parse(JSON.stringify(chart.cfg)) });
  assert.deepEqual(see(mt5("180none")), [-3, 1], "also after a restart, when the clock was corrected");
  assert.deepEqual(see({ id: "binance", venue: "binance" }), [-3, 1]);
  assert.deepEqual(see(mt5("0eu", "Another")), [-3, 1], "another broker's candles are in UTC too");
  assert.deepEqual(chart.cfg.indicators[1].params, { len: 9 });
  chart = make();
  assert.deepEqual(see({ id: "binance", venue: "binance" }), [0, 0]);
  assert.deepEqual(see(mt5("120us")), [0, 0], "set on a chart that was always in UTC");
});

test("a chart that subscribes after an MT5 bridge filled in older bars loads them, once", () => {
  const chart = Object.create(ChartPane.prototype), session = {}, polls = [];
  Object.assign(chart, { isCurrentFeed: () => true, poll: (s, full) => polls.push(full) });
  const subscribed = (history) => { polls.length = 0; chart.onStreamEvent(session, { type: "subscribed", streamable: true, history }); return [...polls]; };
  chart.feedSnapshot = { feed: { id: "mt5-bridge" }, history: 5 };
  assert.deepEqual(subscribed(5), []);
  assert.deepEqual(subscribed(undefined), [], "nothing was sent since the server started");
  assert.deepEqual(subscribed(6), [true]);
  chart.feedSnapshot = { feed: { id: "mt5-bridge" } };
  assert.deepEqual(subscribed(6), [true]);
  chart.feedSnapshot = { feed: { id: "binance" } };
  assert.deepEqual(subscribed(6), []);
  assert.equal(chart.streamLive, true);
});

test("the chart holds its snapshot through a failure, reloads a full replacement, and ignores late polls", async () => {
  const now = Math.floor(Date.now() / 60000) * 60;
  const chart = Object.create(ChartPane.prototype);
  chart.cfg = { symbol: sym, tf: "1m" };
  chart.app = { settings: { bars: 100 } };
  chart.updateLegend = chart.showMsg = chart.render = chart.startLive = () => {};
  chart.feedSession = { symbol: sym, tf: "1m", controller: new AbortController() };
  const session = chart.feedSession;
  const native = result("binance", sym, "crypto-spot", [bar(now - 60, 99), bar(now, 102)]);
  chart.applyFeed(native, false);
  const read = api.candles;
  try {
    api.candles = async () => ({ ...native, failed: true, candles: [] });
    await chart.poll(session);
    assert.deepEqual(chart.bars, native.candles);
    const alternate = result("coinbase", "COINBASE:BTC-USD", "crypto-spot", [bar(now, 202)]);
    const requested = [];
    api.candles = async (_symbol, _tf, limit) => {
      requested.push(limit);
      return limit < 100 ? alternate : { ...alternate, candles: [bar(now - 120, 200), ...alternate.candles] };
    };
    await chart.poll(session);
    assert.deepEqual(requested, [10, 100]);
    assert.deepEqual(chart.bars, [bar(now - 120, 200), bar(now, 202)]);
    assert.equal(chart.provider, "coinbase");
    for (const transition of [
      () => { chart.cfg.symbol = "FX:EURUSD"; },
      () => { chart.cfg.tf = "5m"; },
      () => { chart.stopLive(); chart.replay = { index: 1 }; },
      () => { chart.disposed = true; chart.stopLive(); },
    ]) {
      chart.cfg = { symbol: sym, tf: "1m" };
      chart.replay = null;
      chart.disposed = false;
      chart.feedSession = { symbol: sym, tf: "1m", controller: new AbortController() };
      let respond;
      api.candles = () => new Promise((resolve) => { respond = resolve; });
      const pending = chart.poll(chart.feedSession);
      transition();
      respond(native);
      await pending;
      assert.equal(chart.provider, "coinbase");
    }
  } finally { api.candles = read; }
});
