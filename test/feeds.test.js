// Your own data keys (data/feeds.json), with a fake network: no live calls and no real keys.
// Viewers asked to plug in their own feed instead of the free public sources (YouTube, Oct 2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.QT_TIMEOUT_MS = "300";
process.env.QT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "qt-feeds-"));
const FILE = path.join(process.env.QT_DATA_DIR, "feeds.json");
let stamp = Date.now() / 1000;
function writeFeeds(obj) {
  if (obj == null) fs.rmSync(FILE, { force: true });
  else {
    fs.writeFileSync(FILE, JSON.stringify(obj));
    stamp += 5; // a clearly newer mtime, whatever the file system's clock resolution
    fs.utimesSync(FILE, stamp, stamp);
  }
}
const KEYS = {
  keyId: "PKTESTKEYID",
  secretKey: "TESTSECRET",
  apiKey: "POLYTESTKEY",
  token: "OANDATESTTOKEN",
};

// 5-minute bars for one day, 08:00 to 19:55 New York (EDT, UTC-4): pre-market, the session, after hours.
const DAY = Date.UTC(2026, 9, 14) / 1000;
const fiveMin = Array.from(
  { length: 144 },
  (_, i) => DAY + 12 * 3600 + i * 300,
);
const bar = (t, k) => ({
  o: 100 + k,
  h: 101 + k,
  l: 99 + k,
  c: 100.5 + k,
  v: 1000 + k,
});

let alpacaStatus = 200;
let polygonFuturesStatus = 200;
let oandaStatus = 200;
let yahooStatus = 200;
const calls = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  calls.push({ host: u.host, url: String(url), headers: opts.headers || {} });
  if (u.host === "data.alpaca.markets") {
    if (alpacaStatus !== 200)
      return Response.json({ message: "forbidden." }, { status: alpacaStatus });
    const sym = u.searchParams.get("symbols");
    const tf = u.searchParams.get("timeframe");
    let rows;
    if (tf === "1Day")
      rows = Array.from({ length: 30 }, (_, i) => ({
        t: new Date((DAY - i * 86400 + 4 * 3600) * 1000).toISOString(),
        ...bar(0, i),
      }));
    else
      rows = fiveMin
        .map((t, i) => ({ t: new Date(t * 1000).toISOString(), ...bar(t, i) }))
        .reverse();
    assert.equal(u.searchParams.get("sort"), "desc");
    const page2 = u.searchParams.get("page_token") === "p2";
    const half = Math.ceil(rows.length / 2);
    return Response.json({
      bars: { [sym]: page2 ? rows.slice(half) : rows.slice(0, half) },
      next_page_token: page2 ? null : "p2",
    });
  }
  if (u.host === "api.massive.com" && u.pathname.startsWith("/futures/")) {
    if (polygonFuturesStatus !== 200) return Response.json({ status: "NOT_AUTHORIZED" }, { status: polygonFuturesStatus });
    assert.equal(u.searchParams.get("sort"), "window_start.desc");
    const rows = fiveMin
      .map((t, i) => ({ window_start: t * 1e9, open: 20000 + i, high: 20001 + i, low: 19999 + i, close: 20000.5 + i, volume: 50 }))
      .reverse();
    return Response.json({ results: rows, status: "OK" });
  }
  if (u.host === "api-fxpractice.oanda.com" || u.host === "api-fxtrade.oanda.com") {
    if (oandaStatus !== 200) return Response.json({ errorMessage: "Insufficient authorization" }, { status: oandaStatus });
    const iso = (t) => new Date(t * 1000).toISOString().replace(".000Z", ".000000000Z");
    const daily = u.searchParams.get("granularity") === "D";
    const times = daily ? Array.from({ length: 5 }, (_, i) => DAY + i * 86400) : fiveMin;
    return Response.json({
      candles: times.map((t, i) => ({
        time: iso(t),
        complete: true,
        volume: 12,
        mid: { o: String(2000 + i), h: String(2001 + i), l: String(1999 + i), c: String(2000.5 + i) },
      })),
    });
  }
  if (u.host === "query1.finance.yahoo.com") {
    if (yahooStatus !== 200) return Response.json({}, { status: yahooStatus });
    const ts = fiveMin;
    return Response.json({
      chart: {
        result: [
          {
            meta: { gmtoffset: -14400 },
            timestamp: ts,
            indicators: { quote: [{ open: ts.map(() => 25000), high: ts.map(() => 25010), low: ts.map(() => 24990), close: ts.map(() => 25005), volume: ts.map(() => 7) }] },
          },
        ],
      },
    });
  }
  if (u.host === "api.nasdaq.com" && u.pathname.endsWith("/chart")) {
    return Response.json({ data: { chart: [{ x: (DAY + 10 * 3600) * 1000, y: 291 }] } });
  }
  if (u.host === "api.massive.com") {
    const rows = fiveMin
      .map((t, i) => ({ t: t * 1000, ...bar(t, i) }))
      .reverse();
    return Response.json({ results: rows, status: "OK" });
  }
  return new Response("not mocked", { status: 404 });
};
const P = await import("../lib/providers.js");
const F = await import("../lib/feeds.js");
const { retainHistory } = await import("../lib/feed-history.js");

const leaks = () =>
  calls.filter((c) => {
    const sentTo = c.host;
    const carries = JSON.stringify(c.headers) + c.url;
    const own =
      {
        "data.alpaca.markets": [KEYS.keyId, KEYS.secretKey],
        "api.massive.com": [KEYS.apiKey],
        "api-fxpractice.oanda.com": [KEYS.token],
        "api-fxtrade.oanda.com": [KEYS.token],
      }[sentTo] || [];
    return Object.values(KEYS).some(
      (k) => carries.includes(k) && !own.includes(k),
    );
  });

test("with no feeds.json, stock charts use only the public sources", async () => {
  writeFeeds(null);
  assert.deepEqual(F.configured(), []);
  assert.equal(F.stockChain("AAPL", "1D", 100).length, 0);
});

test("an Alpaca key takes over US stock charts: session bars only, keys in headers only", async () => {
  writeFeeds({ alpaca: { keyId: KEYS.keyId, secretKey: KEYS.secretKey } });
  calls.length = 0;
  const r = await P.getCandles("US:AAPL", "5m", 50);
  assert.equal(r.provider, "Alpaca (IEX)");
  assert.equal(r.candles.length, 50);
  assert.ok(
    r.candles.every((b) => F.inUsSession(b.time)),
    "pre-market and after-hours bars are left out",
  );
  assert.equal(
    r.candles.at(-1).time,
    DAY + 19 * 3600 + 55 * 60,
    "last bar is 15:55 New York",
  );
  for (let i = 1; i < r.candles.length; i++)
    assert.ok(r.candles[i].time > r.candles[i - 1].time);
  assert.ok(
    r.notes.some((n) => /IEX/.test(n)),
    "the chart says it's the IEX feed",
  );
  const alpaca = calls.filter((c) => c.host === "data.alpaca.markets");
  assert.equal(alpaca.length, 2, "follows Alpaca's next_page_token");
  assert.equal(alpaca[0].headers["APCA-API-KEY-ID"], KEYS.keyId);
  assert.ok(
    alpaca.every(
      (c) => !c.url.includes(KEYS.secretKey) && !c.url.includes(KEYS.keyId),
    ),
    "keys never go in the URL",
  );
  assert.deepEqual(leaks(), []);
  assert.equal(
    JSON.stringify(F.configured()),
    '["alpaca"]',
    "health lists names, never keys",
  );
});

test("daily bars from a key land on the trading date at UTC midnight, like the public sources", async () => {
  const r = await P.getCandles("US:MSFT", "1D", 20);
  assert.equal(r.provider, "Alpaca (IEX)");
  assert.ok(r.candles.every((b) => b.time % 86400 === 0));
  assert.equal(r.candles.at(-1).time, DAY);
});

test("weekly charts are built from the key's daily bars", async () => {
  const r = await P.getCandles("US:NVDA", "1W", 3);
  assert.equal(r.provider, "Alpaca (IEX)");
  assert.ok(r.candles.length >= 3);
});

test("a refused Alpaca key falls back to Polygon, and the chart says why in plain words", async () => {
  writeFeeds({
    alpaca: { keyId: KEYS.keyId, secretKey: KEYS.secretKey },
    polygon: { apiKey: KEYS.apiKey },
  });
  alpacaStatus = 401;
  calls.length = 0;
  const r = await P.getCandles("US:TSLA", "15m", 10);
  assert.equal(r.provider, "Polygon");
  assert.ok(r.candles.length > 0);
  assert.ok(r.candles.every((b) => F.inUsSession(b.time)));
  assert.ok(
    r.notes.includes("Alpaca refused your key, so this chart uses Polygon."),
    r.notes.join(" | "),
  );
  assert.doesNotMatch(r.notes.join(" "), /HTTP|401|\.com/);
  const poly = calls.find((c) => c.host === "api.massive.com");
  assert.equal(poly.headers.Authorization, `Bearer ${KEYS.apiKey}`);
  assert.ok(
    !poly.url.includes(KEYS.apiKey),
    "the Polygon key goes in a header, not the URL",
  );
  assert.deepEqual(leaks(), []);
  // A refused key rests for a minute instead of being asked again on every chart.
  calls.length = 0;
  await P.getCandles("US:AMD", "15m", 10);
  assert.equal(calls.filter((c) => c.host === "data.alpaca.markets").length, 0);
});

test("a broken feeds.json leaves the public sources working", async () => {
  fs.writeFileSync(FILE, "{ not json");
  stamp += 5;
  fs.utimesSync(FILE, stamp, stamp);
  const errors = [];
  const orig = console.error;
  console.error = (m) => errors.push(m);
  try {
    assert.deepEqual(F.configured(), []);
  } finally {
    console.error = orig;
  }
  assert.ok(errors.some((m) => /feeds\.json/.test(m)));
});

// ---------- CME futures (NQ, MNQ, ES, MES) ----------
test("the front contract rolls 8 days before the third Friday of each quarter month", () => {
  const at = (d) => F.frontContract("NQ", Date.parse(d));
  assert.equal(at("2026-10-15T12:00:00Z"), "NQZ6");
  assert.equal(at("2026-12-09T12:00:00Z"), "NQZ6");
  assert.equal(at("2026-12-10T14:00:00Z"), "NQH7", "Dec 2026 expires Fri 18th, so it rolls Thu 10th");
  assert.equal(at("2027-03-12T12:00:00Z"), "NQM7");
  assert.equal(F.frontContract("MNQ", Date.parse("2026-01-02T12:00:00Z")), "MNQH6");
});

test("NQ, MNQ, ES and MES resolve and search as CME futures", async () => {
  for (const [typed, id] of [
    ["NQ", "CME:NQ1!"],
    ["nq1!", "CME:NQ1!"],
    ["MNQ", "CME:MNQ1!"],
    ["CME_MINI:NQ1!", "CME:NQ1!"],
    ["CME:ES1!", "CME:ES1!"],
    ["MES1!", "CME:MES1!"],
  ])
    assert.equal((await P.resolve(typed)).id, id, typed);
  assert.equal((await P.search("MNQ"))[0].symbol, "CME:MNQ1!");
  const es = await P.search("ES");
  assert.equal(es[0].symbol, "CME:ES1!");
  assert.equal(es[0].type, "futures");
});

test("without a Polygon key, futures chart Yahoo's delayed feed and say so", async () => {
  writeFeeds(null);
  const r = await P.getCandles("NQ1!", "5m", 30);
  assert.equal(r.provider, "Yahoo (delayed)");
  assert.equal(r.candles.length, 30);
  assert.ok(r.notes.some((n) => /^Delayed about 10 minutes/.test(n)), r.notes.join(" | "));
});

test("with a Polygon key, futures chart the live front contract, key in a header", async () => {
  writeFeeds({ polygon: { apiKey: KEYS.apiKey } });
  calls.length = 0;
  const r = await P.getCandles("CME:MNQ1!", "15m", 20);
  const contract = F.frontContract("MNQ");
  assert.equal(r.provider, `Polygon ${contract}`);
  assert.ok(r.candles.length > 0 && r.candles.length <= 20);
  assert.ok(r.notes.some((n) => n.includes(`Front contract ${contract}`)), r.notes.join(" | "));
  const c = calls.find((x) => x.url.includes("/futures/v1/aggs/"));
  assert.ok(c.url.includes(`/futures/v1/aggs/${contract}?`), c.url);
  assert.equal(c.headers.Authorization, `Bearer ${KEYS.apiKey}`);
  assert.deepEqual(leaks(), []);
});

test("a Polygon plan without futures falls back to the delayed chart, in plain words", async () => {
  polygonFuturesStatus = 403;
  const r = await P.getCandles("CME:ES1!", "1h", 20);
  assert.equal(r.provider, "Yahoo (delayed)");
  assert.ok(r.notes.includes("Your Polygon plan doesn't include this, so this chart uses Yahoo (delayed)."), r.notes.join(" | "));
  polygonFuturesStatus = 200;
});

test("an OANDA token charts OANDA: symbols with mid prices, token in a header, practice server by default", async () => {
  writeFeeds({ oanda: { token: KEYS.token } });
  calls.length = 0;
  const r = await P.getCandles("OANDA:NAS100_USD", "5m", 30);
  assert.equal(r.provider, "OANDA");
  assert.equal(r.candles.length, 30);
  assert.equal(typeof r.candles[0].close, "number");
  assert.ok(r.notes.some((n) => /not exchange data/.test(n)), r.notes.join(" | "));
  const c = calls.find((x) => x.host === "api-fxpractice.oanda.com");
  assert.ok(c.url.includes("/v3/instruments/NAS100_USD/candles?"), c.url);
  assert.equal(c.headers.Authorization, `Bearer ${KEYS.token}`);
  assert.deepEqual(leaks(), []);
});

test("a live OANDA account uses the live server, and daily bars land on UTC midnight", async () => {
  writeFeeds({ oanda: { token: KEYS.token, account: "live" } });
  calls.length = 0;
  const r = await P.getCandles("OANDA:XAU_USD", "1D", 5);
  const c = calls.find((x) => x.host === "api-fxtrade.oanda.com");
  assert.ok(c.url.includes("dailyAlignment=0") && c.url.includes("alignmentTimezone=UTC"), c.url);
  assert.equal(r.candles[0].time % 86400, 0);
});

test("an OANDA token goes first for forex and metals; gold isn't called a token chart", async () => {
  writeFeeds({ oanda: { token: KEYS.token } });
  calls.length = 0;
  const fx = await P.getCandles("EURUSD", "15m", 10);
  assert.equal(fx.provider, "OANDA");
  assert.ok(calls.some((x) => x.url.includes("/v3/instruments/EUR_USD/candles?")));
  const gold = await P.getCandles("XAUUSD", "15m", 10);
  assert.equal(gold.provider, "OANDA");
  assert.ok(!gold.notes.some((n) => /backed by real gold/.test(n)), gold.notes.join(" | "));
});

test("a refused OANDA token falls back to the public sources for forex and says why", async () => {
  writeFeeds({ oanda: { token: KEYS.token } });
  oandaStatus = 401;
  const r = await P.getCandles("GBPUSD", "1h", 10);
  assert.notEqual(r.provider, "OANDA");
  assert.ok(r.notes.some((n) => n.startsWith("OANDA refused your key")), r.notes.join(" | "));
  oandaStatus = 200;
});

test("OANDA: symbols without a token say what to do", async () => {
  writeFeeds(null);
  await assert.rejects(() => P.getCandles("OANDA:SPX500_USD", "1h", 10), { code: "OANDA_TOKEN_REQUIRED" });
  F.saveRouting({ spotMetals: "oanda" });
  const gold = await P.getCandles("XAUUSD", "1h", 10, { history: true, retry: true });
  assert.equal(gold.issue, "OANDA_TOKEN_REQUIRED");
  assert.deepEqual(gold.candles, []);
  assert.deepEqual(gold.proxies.map((p) => p.symbol), ["YAHOO:GC=F", "BINANCE:PAXGUSDT"]);
});

test("automatic spot metals work without keys and keep their instrument and feed identity", async () => {
  writeFeeds(null);
  const sent = [];
  const original = globalThis.WebSocket;
  globalThis.WebSocket = class {
    constructor() { queueMicrotask(() => this.onopen?.()); }
    send(raw) {
      const msg = JSON.parse(raw);
      sent.push(msg);
      const rows = Array.from({ length: msg.count }, (_, i) => ({
        epoch: DAY + i * msg.granularity, open: 3650, high: 3660, low: 3640, close: 3655,
      }));
      queueMicrotask(() => this.onmessage({ data: JSON.stringify({ candles: rows }) }));
    }
    close() {}
  };
  try {
    for (const [symbol, instrument] of [["XAUUSD", "frxXAUUSD"], ["XAGUSD", "frxXAGUSD"]]) {
      const r = await P.getCandles(symbol, "4h", 12, { retry: true, history: true });
      assert.equal(r.symbol, "FX:" + symbol);
      assert.equal(r.feed.instrument, "DERIV:" + instrument.toUpperCase());
      assert.equal(r.feed.type, "spot-metal");
      assert.equal(r.candles.length, 12);
      assert.equal(sent.at(-1).ticks_history, instrument);
      assert.ok(sent.at(-1).start < Date.now() / 1000 - 5 * 86400);
    }
    const check = await P.testDataSource("deriv");
    assert.equal(check.ok, true);
    F.saveOanda(KEYS.token, "practice");
    F.saveRouting({ spotMetals: "deriv" });
    const read = (provider) => P.getCandles("XAUUSD", "4h", 12, { provider, retry: true });
    assert.equal((await read()).feed.id, "deriv");
    assert.equal((await read("oanda")).feed.id, "oanda");
    assert.equal((await read("auto")).feed.id, "oanda");
    assert.equal(P.dataSources().routing.spotMetals, "deriv");
    oandaStatus = 503;
    const fallback = await read("auto");
    assert.equal(fallback.feed.id, "deriv");
    const pinned = await P.getCandles("XAUUSD", "4h", 12, { provider: "oanda", retry: true, history: true });
    assert.equal(pinned.failed, true);
    assert.equal(pinned.feed.id, "oanda");
  } finally {
    oandaStatus = 200;
    writeFeeds(null);
    globalThis.WebSocket = original;
  }
});

test("Nasdaq intraday preview leaves saved stock candles intact across fresh chart requests", async () => {
  writeFeeds(null);
  const opts = { history: true, retry: true };
  const saved = await P.getCandles("US:NVDA", "5m", 100, opts);
  assert.ok(saved.candles.length > 1);
  assert.equal(saved.provider, "Yahoo");
  try {
    yahooStatus = 503;
    const preview = await P.getCandles("US:NVDA", "5m", 100, { retry: true });
    assert.equal(preview.provider, "Nasdaq");
    // Reproduce a previous version having indexed the partial feed as the most recent dataset.
    retainHistory(JSON.stringify(["US:NVDA", "5m", "auto", null]), preview, 100);
    for (let i = 0; i < 2; i++) {
      const held = await P.getCandles("US:NVDA", "5m", 100, opts);
      assert.equal(held.failed, true);
      assert.equal(held.provider, "Yahoo");
      assert.deepEqual(held.candles, saved.candles);
      assert.equal(held.pricePreview.price, 291);
    }
    const fresh = await P.getCandles("US:MSFT", "5m", 100, opts);
    assert.equal(fresh.provider, "Nasdaq");
    assert.equal(fresh.failed, undefined);
  } finally { yahooStatus = 200; }
  const recovered = await P.getCandles("US:NVDA", "5m", 100, opts);
  assert.equal(recovered.failed, undefined);
  assert.equal(recovered.pricePreview, undefined);
  assert.equal(recovered.provider, "Yahoo");
});

test("pinned OANDA retains its own forex and gold history through an outage", async () => {
  F.saveOanda(KEYS.token, "practice");
  F.saveRouting({ forex: "oanda", spotMetals: "oanda" });
  const result = await P.testDataSource("oanda");
  assert.equal(result.ok, true);
  assert.ok(result.verifiedAt);
  assert.equal(P.dataSources().providers.find((p) => p.id === "oanda").configuration, "Configured");
  assert.ok(!JSON.stringify(P.dataSources()).includes(KEYS.token));
  const symbols = ["EURUSD", "XAUUSD"];
  const readChart = (s) => P.getCandles(s, "15m", 40, { history: true, retry: true });
  const before = await Promise.all(symbols.map(readChart));
  assert.deepEqual(before.map((r) => r.feed.instrument), ["OANDA:EUR_USD", "OANDA:XAU_USD"]);
  assert.deepEqual(before.map((r) => r.feed.type), ["forex", "spot-metal"]);
  oandaStatus = 503;
  calls.length = 0;
  const failed = await Promise.all(symbols.map(readChart));
  assert.ok(failed.every((r) => r.failed && r.pinned));
  assert.deepEqual(failed.map((r) => r.candles), before.map((r) => r.candles));
  assert.ok(calls.every((c) => c.host.includes("oanda")));
  oandaStatus = 200;
  const recovered = await Promise.all(symbols.map(readChart));
  assert.ok(recovered.every((r) => !r.failed && r.provider === "OANDA"));
  assert.deepEqual(recovered.map((r) => r.feed), before.map((r) => r.feed));
  oandaStatus = 401;
  const invalid = await P.testDataSource("oanda");
  assert.ok(invalid.results.every((m) => m.code === "credentials"));
  assert.equal(invalid.verifiedAt, result.verifiedAt);
  assert.ok(!JSON.stringify(invalid).includes(KEYS.token));
  oandaStatus = 200;
  F.saveOanda(KEYS.token, "practice");
});
