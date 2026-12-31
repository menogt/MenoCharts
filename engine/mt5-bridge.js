// Local MetaTrader 5 (MT5) zero-cost push bridge & process controller for Meno Engine.
// Accepts historical OHLC bars and live ticks from either MenoChartsBridge.mq5 (zero-Python EA)
// or `examples/mt5/meno_mt5_bridge.py`, stores them under `MT5:<SYMBOL>` in `meno-market.db`,
// and broadcasts live forming bars over `/api/v1/ws`.

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { parseTf, bucketStart } from "../public/lib/series.js";
import { instrumentType } from "../public/lib/feed-identity.js";
import { datasetHash } from "./db.js";
import { isLimitedTest, isWebMode } from "./web-security.js";
import { getClock, markRefill, moveDrawings, moveTimes, observeTick, publicFeed, refineClock, reportedByBars, reportedByTick, toUtc } from "./mt5-clock.js";

const bad = (message, status = 400) => Object.assign(new Error(message), { status });

export function cleanMt5Symbol(raw) {
  const s = String(raw || "").trim().toUpperCase().replace(/^MT5:/, "");
  if (!/^[A-Z0-9][A-Z0-9._-]{0,19}$/.test(s)) {
    throw bad("MT5 symbol must be 1-20 letters, digits, dots, hyphens, or underscores.");
  }
  return s;
}

function resolveBrokerVenue(db, clean, tf, broker) {
  const trimmed = String(broker || "").trim();
  if (trimmed && trimmed !== "MT5 Local") return trimmed.slice(0, 48);
  const full = `MT5:${clean}`;
  const stored = db?.listSymbolFeeds?.(full, "mt5-bridge") || [];
  const exact = stored.find((r) => r.tf === tf) || stored[0];
  return (exact?.venue || trimmed || "MT5 Local").slice(0, 48);
}

export function mt5Feed(symbol, tf, broker = "MT5 Local") {
  const clean = cleanMt5Symbol(symbol);
  const full = `MT5:${clean}`;
  return {
    id: "mt5-bridge",
    requested: full,
    instrument: full,
    venue: String(broker || "MT5 Local").slice(0, 48),
    type: instrumentType(full),
    tf,
    delaySeconds: 0,
  };
}

export function mt5RouteKey(symbol, tf) {
  const full = `MT5:${cleanMt5Symbol(symbol)}`;
  return JSON.stringify([full, tf, "auto", null]);
}

// More bars than the bridge's regular top-up of just-closed ones: history sent at the start or after a gap.
const REFILL_BARS = 10;

// Drawings and line alerts on MT5 charts hold times, which belong to the candles as they were shown then.
// So each symbol remembers which clock its saved times are for, and they move when that clock is learned or
// corrected. The note lives with the drawings: clearing the candle store never moves them twice.
// `user` is { stateDb, alerts, changed }: where they are kept, and whom to tell that they moved.
const settled = new WeakMap(); // stateDb -> Map(symbol -> the note it has)
function settleTimes(db, user, venue, symbol, { clock, changed, first }) {
  if (!user?.stateDb || !clock) return;
  const { stateDb } = user, note = JSON.stringify({ venue, base: clock.base, dst: clock.dst });
  if (!settled.has(stateDb)) settled.set(stateDb, new Map());
  const done = settled.get(stateDb);
  const others = changed ? db.listFeedsById("mt5-bridge").filter((r) => r.venue === venue).map((r) => r.symbol) : [];
  let moved = false;
  for (const s of new Set([`MT5:${symbol}`, ...others])) {
    if (done.get(s) === note) continue;
    const before = stateDb.drawingClock(s);
    // Without a note, its candles were shown in broker time until now if the clock is new, and in UTC if a
    // clock was already known. With another broker's note, the times are in UTC and right.
    const from = before ? (before.venue === venue ? before : clock) : first ? null : clock;
    const same = from && from.base === clock.base && from.dst === clock.dst;
    if (stateDb.moveDrawings(s, same ? null : (list) => moveDrawings(list, from, clock), note)) moved = true;
    if (!same && user.alerts?.moveLines(s, (times) => moveTimes(times, from, clock))) moved = true;
    done.set(s, note);
  }
  if (moved) user.changed?.();
}

// Bar and tick times are the broker server's, as MetaTrader reports them. `utcOffset` is how many seconds
// that clock is ahead of UTC right now; without it, the offset is worked out from live ticks.
export function ingestBridgeBars(db, { symbol, tf = "1h", bars, broker = "MT5 Local", utcOffset } = {}, streamHub = null, user = null) {
  const clean = cleanMt5Symbol(symbol);
  try { parseTf(tf); } catch (e) { throw bad(e.message); }
  if (!Array.isArray(bars) || !bars.length) {
    throw bad("Send a non-empty `bars` array with { time, open, high, low, close, volume }.");
  }
  const normalized = [];
  for (const b of bars.slice(0, 50_000)) {
    const t = typeof b?.time === "string" ? Math.floor(Date.parse(b.time) / 1000) : Math.floor(Number(b?.time));
    const open = Number(b?.open), high = Number(b?.high), low = Number(b?.low), close = Number(b?.close);
    if (!Number.isFinite(t) || ![open, high, low, close].every(Number.isFinite)) continue;
    normalized.push({ time: t, open, high, low, close, volume: Number(b?.volume) || 0 });
  }
  if (!normalized.length) throw bad("No valid OHLC bars in payload.");
  normalized.sort((a, b) => a.time - b.time);

  const venue = resolveBrokerVenue(db, clean, tf, broker);
  const feed = mt5Feed(clean, tf, venue);
  const routeKey = mt5RouteKey(clean, tf);
  const verifiedAt = new Date().toISOString();
  const refill = normalized.length > REFILL_BARS, hash = datasetHash(feed);
  // The regular top-up of a few bars doesn't need the whole history read back.
  if (!refill && db.hasFeed(hash)) {
    for (const b of normalized) db.upsertBar(feed, b, verifiedAt);
    db.ensureRoute(routeKey, hash);
  } else db.retainHistory(
    routeKey,
    {
      symbol: feed.requested,
      tf,
      provider: feed.venue,
      feed,
      candles: normalized,
      notes: [`Local MetaTrader 5 bridge feed (${feed.venue}).`],
      verifiedAt,
    },
    1,
  );
  if (refill) markRefill(db, feed.requested);
  const known = Number.isFinite(utcOffset) ? reportedByBars(db, venue, utcOffset, normalized.at(-1).time, tf) : null;
  const refined = tf === "1h" && refill ? refineClock(db, venue, hash) : null;
  settleTimes(db, user, venue, clean, { clock: getClock(db, venue), changed: known?.changed || refined?.changed, first: known?.first });
  const latest = db.readCandles(hash, { limit: 1 }).at(-1);
  if (latest) {
    streamHub?.publishBridgeBar?.(clean, tf, feed, latest, { history: true, reload: refill });
  }
  return {
    ok: true,
    symbol: feed.requested,
    tf,
    venue: feed.venue,
    ingested: normalized.length,
    stored: db.countCandles(hash),
    latestTime: latest?.time ?? null,
  };
}

export function ingestBridgeTick(db, wsServer, { symbol, tf = "1m", bid, ask, mid, time, broker = "MT5 Local", utcOffset } = {}, streamHub = null, user = null) {
  const clean = cleanMt5Symbol(symbol);
  try { parseTf(tf); } catch (e) { throw bad(e.message); }
  const b = Number(bid), a = Number(ask);
  const price = Number.isFinite(Number(mid))
    ? Number(mid)
    : Number.isFinite(b) && Number.isFinite(a)
      ? (b + a) / 2
      : Number.isFinite(b)
        ? b
        : a;
  if (!Number.isFinite(price) || price <= 0) throw bad("Tick requires finite `bid`, `ask`, or `mid` price.");
  const ts = Number.isFinite(Number(time)) ? Math.floor(Number(time)) : Math.floor(Date.now() / 1000);
  const bucket = bucketStart(ts, tf);

  const venue = resolveBrokerVenue(db, clean, tf, broker);
  const feed = mt5Feed(clean, tf, venue);
  const hash = datasetHash(feed);
  // The bar this tick belongs to, which is not always the last one stored: a late tick must not flatten an
  // earlier bar to a single price.
  const prev = db.readCandles(hash, { after: bucket, before: bucket, limit: 1 }).at(-1);
  const bar =
    prev
      ? {
          time: bucket,
          open: prev.open,
          high: Math.max(prev.high, price),
          low: Math.min(prev.low, price),
          close: price,
          volume: (prev.volume || 0) + 1,
        }
      : { time: bucket, open: price, high: price, low: price, close: price, volume: 1 };

  db.upsertBar(feed, bar);
  db.ensureRoute?.(mt5RouteKey(clean, tf), hash);
  const zone = (Number.isFinite(utcOffset) && reportedByTick(db, venue, utcOffset, ts)) || observeTick(db, venue, clean, ts);
  settleTimes(db, user, venue, clean, zone);
  streamHub?.publishBridgeBar?.(clean, tf, feed, bar, {
    ...(Number.isFinite(b) ? { bid: b } : {}),
    ...(Number.isFinite(a) ? { ask: a } : {}),
  });
  wsServer?.broadcastJson({
    type: "bridge-tick",
    symbol: feed.requested,
    tf,
    feed: publicFeed(feed, zone.clock),
    bar: { ...bar, time: toUtc(bar.time, tf, zone.clock) },
    ...(Number.isFinite(b) ? { bid: b } : {}),
    ...(Number.isFinite(a) ? { ask: a } : {}),
    serverTime: Math.floor(Date.now() / 1000),
  });
  return { ok: true, symbol: feed.requested, tf, bar };
}

export function listBridgeSymbols(db) {
  const rows = db.db
    .prepare("SELECT symbol, tf, venue, verified_at, COUNT(*) AS datasets FROM feeds WHERE feed_id = 'mt5-bridge' GROUP BY symbol, tf ORDER BY symbol ASC")
    .all();
  return rows.map((r) => ({ symbol: r.symbol, tf: r.tf, venue: r.venue, verifiedAt: r.verified_at }));
}

export function createBridgeController({ rootDir, portFn = () => 3777 } = {}) {
  let child = null;
  let startedAt = null;
  let lastError = null;
  let pythonCmd = null;
  let activeSymbols = [];
  const logs = [];

  const pushLog = (line) => {
    const clean = String(line || "").trim();
    if (!clean) return;
    logs.push(`${new Date().toISOString().slice(11, 19)} ${clean}`);
    if (logs.length > 40) logs.shift();
  };

  function resolveBridgeFile(fileName) {
    if (!rootDir) return null;
    const candidates = [
      path.join(rootDir, "examples", "mt5", fileName),
      path.join(rootDir, "..", "mt5-bridge", fileName),
    ];
    return candidates.find((p) => fs.existsSync(p)) || null;
  }

  function readEaSource() {
    const file = resolveBridgeFile("MenoChartsBridge.mq5");
    if (!file) return null;
    const raw = fs.readFileSync(file, "utf8");
    const port = Number(portFn?.()) || 3777;
    return port === 3777 ? raw : raw.replace(/http:\/\/127\.0\.0\.1:3777/g, `http://127.0.0.1:${port}`);
  }

  function status() {
    const running = Boolean(child && child.exitCode === null && !child.killed);
    return {
      running,
      pid: running ? child.pid : null,
      symbols: activeSymbols,
      startedAt,
      lastError,
      pythonCmd,
      scriptFound: Boolean(resolveBridgeFile("meno_mt5_bridge.py")),
      eaFound: Boolean(resolveBridgeFile("MenoChartsBridge.mq5")),
      logs: logs.slice(-25),
    };
  }

  function stop() {
    if (!child) return { ok: true, stopped: false, status: status() };
    const proc = child;
    child = null;
    try { proc.kill(); } catch { /* ignore */ }
    pushLog("MT5 bridge stopped.");
    return { ok: true, stopped: true, status: status() };
  }

  function start(opts = {}) {
    if (isWebMode() || isLimitedTest()) {
      throw bad("Local MT5 bridge process launch is only available in Meno Charts Desktop.", 403);
    }
    const rawSyms = Array.isArray(opts.symbols)
      ? opts.symbols
      : String(opts.symbols || "XAUUSD,EURUSD,GBPUSD").split(",");
    const syms = [...new Set(rawSyms.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 20).map(cleanMt5Symbol))];
    if (!syms.length) throw bad("Provide at least one MT5 symbol (e.g., XAUUSD).");

    const rawTfs = Array.isArray(opts.tfs)
      ? opts.tfs
      : String(opts.tfs || "1m,5m,15m,1h,4h,1D").split(",");
    const tfs = [...new Set(rawTfs.map((t) => String(t || "").trim()).filter(Boolean).slice(0, 10))];
    for (const tf of tfs) {
      try { parseTf(tf); } catch (e) { throw bad(e.message); }
    }
    const interval = Math.max(0.25, Math.min(60, Number(opts.interval) || 1));
    const bars = Math.max(50, Math.min(20000, Math.floor(Number(opts.bars) || 1500)));

    const scriptPath = resolveBridgeFile("meno_mt5_bridge.py");
    if (!scriptPath) throw bad("MT5 bridge script (meno_mt5_bridge.py) not found in this installation.", 404);

    if (child) stop();
    logs.length = 0;
    lastError = null;
    activeSymbols = syms;
    startedAt = new Date().toISOString();

    const baseUrl = `http://127.0.0.1:${Number(portFn?.()) || 3777}`;
    const args = [
      scriptPath,
      "--url", baseUrl,
      "--symbols", syms.join(","),
      "--tfs", tfs.join(","),
      "--interval", String(interval),
      "--bars", String(bars),
    ];
    if (process.env.MENO_BRIDGE_TOKEN) {
      args.push("--token", process.env.MENO_BRIDGE_TOKEN);
    }

    const launch = (cmd, allowFallback) => {
      pythonCmd = cmd;
      const proc = spawn(cmd, args, {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      child = proc;

      const onData = (buf) => {
        for (const line of String(buf).split(/\r?\n/)) pushLog(line);
      };
      proc.stdout?.on("data", onData);
      proc.stderr?.on("data", (buf) => {
        const s = String(buf).trim();
        if (s) {
          lastError = s.slice(0, 300);
          pushLog(`[err] ${s}`);
        }
      });
      proc.on("error", (err) => {
        if (child === proc) child = null;
        if (allowFallback && err?.code === "ENOENT" && process.platform === "win32") {
          pushLog("`python` not found in PATH; retrying with `py` launcher...");
          launch("py", false);
          return;
        }
        lastError = err?.code === "ENOENT"
          ? "Python not found. Install Python 3 + `pip install MetaTrader5`, or use the zero-Python MenoChartsBridge.mq5 EA instead."
          : (err?.message || "Failed to start MT5 bridge.");
        pushLog(lastError);
      });
      proc.on("exit", (code) => {
        if (child === proc) child = null;
        if (code && code !== 0 && !lastError) lastError = `Bridge exited with code ${code}`;
        pushLog(`Bridge exited (code ${code ?? 0}).`);
      });
    };

    launch(process.platform === "win32" ? "python" : "python3", process.platform === "win32");
    return { ok: true, status: status() };
  }

  return { status, start, stop, readEaSource, resolveBridgeFile };
}
