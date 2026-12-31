// Reference-counted upstream WebSocket collector hub for Meno Engine.
// Fans out real-time forming-bar updates from Binance, Deriv, and Biquote
// to subscribed browser panes while enforcing strict feed-identity isolation.

import * as providers from "../lib/providers.js";
import * as feeds from "../lib/feeds.js";
import { parseTf, bucketStart, nativeBase, resample } from "../public/lib/series.js";
import { getClock, publicFeed, refillMark, toUtc } from "./mt5-clock.js";
import { isLimitedTest } from "./web-security.js";
import { datasetHash } from "./db.js";
import {
  ROUTES,
  canChooseSpotMetalFeed,
  instrumentType,
  marketSession,
  sessionTypeForSymbol,
} from "../public/lib/feed-identity.js";

const BINANCE_WS_TF = {
  "1s": "1s", "1m": "1m", "3m": "3m", "5m": "5m", "15m": "15m", "30m": "30m",
  "1h": "1h", "2h": "2h", "4h": "4h", "6h": "6h", "8h": "8h", "12h": "12h",
  "1D": "1d", "3D": "3d", "1W": "1w", "1M": "1M",
};

const DERIV_GRANULARITIES = new Set([60, 120, 180, 300, 600, 900, 1800, 3600, 7200, 14400, 28800, 86400]);
const METALS = {
  XAUUSD: { deriv: "frxXAUUSD", derivId: "FRXXAUUSD", biquote: "XAUUSD" },
  XAGUSD: { deriv: "frxXAGUSD", derivId: "FRXXAGUSD", biquote: "XAGUSD" },
};
const SIGNALR_SEP = "\x1e";
const PERSIST_INTERVAL_MS = 5000;
const IDLE_CLOSE_MS = 10000;
const FAST_RETRIES = 6;
const SLOW_RETRY_MS = 60000; // keep trying after an outage, however long it lasts
const STALE_MS = 180000; // a socket can die silently (sleep, Wi-Fi change) and never report a close
const FOLD_SOURCE_MS = 10000;

export async function resolveStreamSpec(rawSymbol, tf, providerOverride) {
  const tfInfo = parseTf(tf);
  const sym = await providers.resolve(rawSymbol);
  const settings = feeds.routingSettings();

  let route = "auto";
  if (providerOverride !== undefined && providerOverride !== null && providerOverride !== "") {
    if (!canChooseSpotMetalFeed(sym.id) || !ROUTES.spotMetals.includes(providerOverride)) {
      return { streamable: false, symbol: sym.id, tf, reason: "Invalid provider override" };
    }
    route = providerOverride;
  } else if (sym.exchange === "FX") {
    route = METALS[sym.ticker] ? settings.spotMetals : settings.forex;
  } else if (sym.exchange === "BINANCE") {
    route = sym.ticker.endsWith(".P") ? settings.perpetual : settings.crypto;
  }

  const makeFeed = (id, venue, actual = sym.id) => ({
    id,
    requested: sym.id,
    instrument: actual,
    venue,
    type: instrumentType(actual),
    tf,
    delaySeconds: 0,
  });

  // 0. Local MetaTrader 5 push bridge (always streamable via local /api/v1/bridge/tick|bars)
  if (sym.exchange === "MT5") {
    return {
      streamable: true,
      kind: "mt5",
      channelKey: `mt5:${sym.ticker}:${tf}`,
      upstreamSymbol: sym.ticker,
      tf,
      feed: makeFeed("mt5-bridge", "MT5 Local", sym.id),
    };
  }

  // 1. Binance USD-M perpetual futures
  if (sym.exchange === "BINANCE" && sym.ticker.endsWith(".P")) {
    if (route === "auto" || route === "binance-futures") {
      const iv = BINANCE_WS_TF[tf];
      if (iv && tf !== "1s") {
        const pair = sym.ticker.slice(0, -2);
        return {
          streamable: true,
          kind: "binance-futures",
          channelKey: `binance-futures:${pair}:${iv}`,
          upstreamSymbol: pair,
          interval: iv,
          tf,
          feed: makeFeed("binance-futures", "Binance futures", sym.id),
        };
      }
    }
    return { streamable: false, symbol: sym.id, tf };
  }

  // 2. Binance Spot crypto
  if (sym.exchange === "BINANCE") {
    if (route === "auto" || route === "binance") {
      const iv = BINANCE_WS_TF[tf];
      if (iv) {
        return {
          streamable: true,
          kind: "binance",
          channelKey: `binance:${sym.ticker}:${iv}`,
          upstreamSymbol: sym.ticker,
          interval: iv,
          tf,
          feed: makeFeed("binance", "Binance", sym.id),
        };
      }
    }
    return { streamable: false, symbol: sym.id, tf };
  }

  // 3. Explicit DERIV symbols
  if (sym.exchange === "DERIV") {
    const gran = tfInfo.seconds;
    if (DERIV_GRANULARITIES.has(gran)) {
      const meta = METALS[sym.ticker.replace(/^FRX/, "")];
      const apiSym = meta ? meta.deriv : sym.ticker;
      return {
        streamable: true,
        kind: "deriv",
        channelKey: `deriv:${sym.ticker}:${gran}`,
        upstreamSymbol: apiSym,
        granularity: gran,
        tf,
        feed: makeFeed("deriv", "Deriv", sym.id),
      };
    }
    return { streamable: false, symbol: sym.id, tf };
  }

  // 4. Explicit BIQUOTE symbols
  if (sym.exchange === "BIQUOTE") {
    return {
      streamable: true,
      kind: "biquote",
      channelKey: `biquote:${sym.ticker}:${tf}`,
      upstreamSymbol: sym.ticker,
      tf,
      feed: makeFeed("biquote", "Biquote", sym.id),
    };
  }

  // 5. Spot metals (FX:XAUUSD, FX:XAGUSD)
  if (sym.exchange === "FX" && METALS[sym.ticker]) {
    const m = METALS[sym.ticker];
    // Auto prefers OANDA when configured (REST-only), otherwise Deriv (WS).
    const chosen =
      route === "auto"
        ? feeds.hasOanda()
          ? "oanda"
          : "deriv"
        : route;

    if (chosen === "deriv" && DERIV_GRANULARITIES.has(tfInfo.seconds)) {
      return {
        streamable: true,
        kind: "deriv",
        channelKey: `deriv:${m.derivId}:${tfInfo.seconds}`,
        upstreamSymbol: m.deriv,
        granularity: tfInfo.seconds,
        tf,
        feed: makeFeed("deriv", "Deriv", `DERIV:${m.derivId}`),
      };
    }
    if (chosen === "biquote") {
      return {
        streamable: true,
        kind: "biquote",
        channelKey: `biquote:${m.biquote}:${tf}`,
        upstreamSymbol: m.biquote,
        tf,
        feed: makeFeed("biquote", "Biquote", `BIQUOTE:${m.biquote}`),
      };
    }
  }

  return { streamable: false, symbol: sym.id, tf };
}

class UpstreamChannel {
  constructor(spec, { db, wsFactory, idleCloseMs = IDLE_CLOSE_MS, onEmpty }) {
    this.spec = spec;
    this.db = db;
    this.wsFactory = wsFactory;
    this.idleCloseMs = idleCloseMs;
    this.onEmpty = onEmpty;
    this.subscribers = new Set(); // { client, key, feed }
    this.ws = null;
    this.closed = false;
    this.reconnectAttempts = 0;
    this._reconnectTimer = null;
    this._pingTimer = null;
    this._idleTimer = null;
    this._staleTimer = null;
    this._lastMessageMs = 0;
    this.state = "connecting";
    this._lastPersistMs = 0;
    this._currentBar = null; // used by tick-aggregated streams (Biquote)
    this._currentFeed = null; // MT5 only: the feed that bar came with
    this._fold = null; // MT5 only: this bar's finished part, rebuilt from stored lower-timeframe bars
    this._connect();
  }

  add(sub) {
    clearTimeout(this._idleTimer);
    this._idleTimer = null;
    this.subscribers.add(sub);
    if (this.spec.kind !== "mt5") {
      // The upstream may be down. Say so, or the chart waits for ticks that aren't coming, and use the
      // new subscriber (a page reload, say) as a reason to try again right away.
      if (this.state === "reconnecting" || this.state === "polling-fallback") {
        sub.client.sendJson({ type: "status", key: sub.key, state: this.state });
      }
      if (!this.ws && (this.state === "polling-fallback" || !this._reconnectTimer)) this._connect();
    }
    if (this._currentBar) {
      sub.client.sendJson({
        type: "bar",
        key: sub.key,
        feed: this._currentFeed || sub.feed,
        bar: this._currentBar,
        serverTime: Math.floor(Date.now() / 1000),
      });
    }
  }

  remove(sub) {
    this.subscribers.delete(sub);
    if (!this.subscribers.size && !this.closed) {
      this._idleTimer = setTimeout(() => {
        if (!this.subscribers.size) {
          this.close();
          this.onEmpty?.(this.spec.channelKey);
        }
      }, this.idleCloseMs);
      this._idleTimer.unref?.();
    }
  }

  pushExternalBar(bar, extra = {}) {
    if (!bar || !Number.isFinite(bar.time) || !Number.isFinite(bar.close)) return;
    this._currentBar = bar;
    this._currentFeed = extra.feed || null;
    const serverTime = Math.floor(Date.now() / 1000);
    for (const sub of this.subscribers) {
      sub.client.sendJson({
        type: "bar",
        key: sub.key,
        feed: extra.feed || sub.feed,
        bar,
        ...(extra.bid != null ? { bid: extra.bid } : {}),
        ...(extra.ask != null ? { ask: extra.ask } : {}),
        closed: Boolean(extra.closed),
        ...(extra.reload ? { reload: true } : {}),
        serverTime,
      });
    }
  }

  _emitBar(bar, extra = {}) {
    if (!bar || !Number.isFinite(bar.time) || !Number.isFinite(bar.close)) return;
    this._currentBar = bar;
    const nowMs = Date.now();
    const shouldPersist = extra.closed || nowMs - this._lastPersistMs >= PERSIST_INTERVAL_MS;
    if (shouldPersist && this.db) {
      this._lastPersistMs = nowMs;
      const persisted = new Set();
      for (const sub of this.subscribers) {
        const id = sub.feed.requested + "|" + sub.feed.instrument + "|" + sub.feed.tf;
        if (persisted.has(id)) continue;
        persisted.add(id);
        try {
          this.db.upsertBar(sub.feed, bar);
        } catch { /* non-fatal persistence error */ }
      }
    }
    const serverTime = Math.floor(nowMs / 1000);
    for (const sub of this.subscribers) {
      sub.client.sendJson({
        type: "bar",
        key: sub.key,
        feed: sub.feed,
        bar,
        ...(extra.bid != null ? { bid: extra.bid } : {}),
        ...(extra.ask != null ? { ask: extra.ask } : {}),
        closed: Boolean(extra.closed),
        serverTime,
      });
    }
  }

  _emitStatus(state, reason = null) {
    this.state = state;
    for (const sub of this.subscribers) {
      sub.client.sendJson({ type: "status", key: sub.key, state, ...(reason ? { reason } : {}) });
    }
  }

  _connect() {
    if (this.closed) return;
    clearTimeout(this._reconnectTimer);
    this._reconnectTimer = null;
    this._dropSocket();
    if (this.spec.kind === "mt5") {
      this._emitStatus("live");
      return;
    }
    if (!this.wsFactory) {
      this._emitStatus("polling-fallback", "WebSocket runtime unavailable");
      return;
    }
    let url;
    if (this.spec.kind === "binance") {
      url = `wss://data-stream.binance.vision/ws/${this.spec.upstreamSymbol.toLowerCase()}@kline_${this.spec.interval}`;
    } else if (this.spec.kind === "binance-futures") {
      url = `wss://fstream.binance.com/ws/${this.spec.upstreamSymbol.toLowerCase()}@kline_${this.spec.interval}`;
    } else if (this.spec.kind === "deriv") {
      url = "wss://ws.derivws.com/websockets/v3?app_id=1089";
    } else if (this.spec.kind === "biquote") {
      url = "wss://biquote.io/hubs/tick";
    } else {
      this._emitStatus("polling-fallback");
      return;
    }

    let ws;
    try {
      ws = this.wsFactory(url);
    } catch {
      this._scheduleReconnect();
      return;
    }
    this.ws = ws;
    this._lastMessageMs = Date.now();
    this._staleTimer = setInterval(() => {
      if (this.ws !== ws || Date.now() - this._lastMessageMs < STALE_MS) return;
      this._dropSocket();
      this._scheduleReconnect();
    }, 30000);
    this._staleTimer.unref?.();

    ws.onopen = () => {
      if (this.closed || this.ws !== ws) return;
      this.reconnectAttempts = 0;
      if (this.spec.kind === "deriv") {
        ws.send(JSON.stringify({
          ticks_history: this.spec.upstreamSymbol,
          style: "candles",
          granularity: this.spec.granularity,
          count: 1,
          end: "latest",
          subscribe: 1,
        }));
        clearInterval(this._pingTimer);
        this._pingTimer = setInterval(() => {
          try { if (this.ws === ws) ws.send(JSON.stringify({ ping: 1 })); } catch { /* ignore */ }
        }, 30000);
        this._pingTimer.unref?.();
      } else if (this.spec.kind === "biquote") {
        // Seed current bar from SQLite if present so OHLC stays continuous on tick fold
        this._seedCurrentBarFromDb();
        ws.send(JSON.stringify({ protocol: "json", version: 1 }) + SIGNALR_SEP);
      }
      this._emitStatus("live");
    };

    ws.onmessage = (ev) => {
      if (this.closed || this.ws !== ws) return;
      this._lastMessageMs = Date.now();
      const raw = typeof ev.data === "string" ? ev.data : String(ev.data || "");
      this._handleUpstreamMessage(raw, ws);
    };

    ws.onerror = () => {
      // handled in onclose
    };

    ws.onclose = () => {
      if (this.closed || this.ws !== ws) return;
      this._dropSocket();
      this._scheduleReconnect();
    };
  }

  _dropSocket() {
    clearInterval(this._pingTimer);
    clearInterval(this._staleTimer);
    this._pingTimer = this._staleTimer = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) try { ws.close(); } catch { /* already gone */ }
  }

  _seedCurrentBarFromDb() {
    if (!this.db || !this.subscribers.size) return;
    const first = [...this.subscribers][0];
    if (!first) return;
    try {
      const routeKey = JSON.stringify([first.feed.requested, first.feed.tf, "biquote", null]);
      const snap = this.db.savedHistory(routeKey, 1);
      if (snap?.candles?.length) this._currentBar = { ...snap.candles.at(-1) };
    } catch { /* ignore */ }
  }

  _handleUpstreamMessage(raw, ws) {
    if (this.spec.kind === "biquote") {
      for (const frame of raw.split(SIGNALR_SEP)) {
        if (!frame) continue;
        let msg;
        try { msg = JSON.parse(frame); } catch { continue; }
        if (Object.keys(msg).length === 0) {
          // SignalR handshake acknowledged -> subscribe to symbol
          try {
            ws.send(JSON.stringify({
              type: 1,
              target: "Subscribe",
              arguments: [this.spec.upstreamSymbol],
            }) + SIGNALR_SEP);
          } catch { /* ignore */ }
          continue;
        }
        if (msg.type === 6) continue; // SignalR ping
        if (msg.type === 1 && Array.isArray(msg.arguments)) {
          for (const arg of msg.arguments) {
            if (!arg || typeof arg !== "object") continue;
            const sym = String(arg.symbol || arg.Symbol || "").toUpperCase();
            if (sym && sym !== this.spec.upstreamSymbol.toUpperCase()) continue;
            const bid = Number(arg.bid ?? arg.Bid);
            const ask = Number(arg.ask ?? arg.Ask);
            const mid = Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : Number(arg.mid ?? arg.Mid ?? arg.price);
            if (!Number.isFinite(mid) || mid <= 0) continue;
            const tsMs = Date.parse(arg.timestamp || arg.Timestamp) || Date.now();
            const bucket = bucketStart(Math.floor(tsMs / 1000), this.spec.tf);
            const prev = this._currentBar;
            let bar;
            if (prev && prev.time === bucket) {
              bar = {
                time: bucket,
                open: prev.open,
                high: Math.max(prev.high, mid),
                low: Math.min(prev.low, mid),
                close: mid,
                volume: (prev.volume || 0) + 1,
              };
            } else {
              bar = { time: bucket, open: mid, high: mid, low: mid, close: mid, volume: 1 };
            }
            this._emitBar(bar, {
              bid: Number.isFinite(bid) ? bid : undefined,
              ask: Number.isFinite(ask) ? ask : undefined,
              closed: Boolean(prev && prev.time < bucket),
            });
          }
        }
      }
      return;
    }

    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (this.spec.kind === "binance" || this.spec.kind === "binance-futures") {
      const k = msg?.k;
      if (!k) return;
      this._emitBar(
        {
          time: Math.floor(Number(k.t) / 1000),
          open: +k.o,
          high: +k.h,
          low: +k.l,
          close: +k.c,
          volume: +k.v || 0,
        },
        { closed: Boolean(k.x) },
      );
      return;
    }

    if (this.spec.kind === "deriv") {
      if (msg?.error) {
        // For example a closed market: poll meanwhile, and ask again later.
        this._dropSocket();
        this.reconnectAttempts = FAST_RETRIES;
        this._scheduleReconnect(msg.error.message || "Deriv stream unavailable");
        return;
      }
      const o = msg?.ohlc;
      if (!o) return;
      const time = Number(o.open_time);
      const prev = this._currentBar;
      this._emitBar(
        {
          time,
          open: +o.open,
          high: +o.high,
          low: +o.low,
          close: +o.close,
          volume: 0,
        },
        { closed: Boolean(prev && prev.time < time) },
      );
    }
  }

  _scheduleReconnect(reason = "Live stream unavailable; using HTTP polling") {
    if (this.closed) return;
    this.reconnectAttempts++;
    const slow = this.reconnectAttempts > FAST_RETRIES;
    if (slow) this._emitStatus("polling-fallback", reason);
    else this._emitStatus("reconnecting");
    const delay = slow ? SLOW_RETRY_MS : Math.min(30000, 1000 * 2 ** (this.reconnectAttempts - 1));
    clearTimeout(this._reconnectTimer);
    this._reconnectTimer = setTimeout(() => this._connect(), delay);
    this._reconnectTimer.unref?.();
  }

  close() {
    this.closed = true;
    clearTimeout(this._reconnectTimer);
    clearTimeout(this._idleTimer);
    this._reconnectTimer = this._idleTimer = null;
    this._dropSocket();
    this.subscribers.clear();
  }
}

export class StreamHub {
  constructor({
    db,
    wsFactory = (url) => (typeof WebSocket !== "undefined" ? new WebSocket(url) : null),
    offline = process.env.QT_OFFLINE === "1",
    idleCloseMs = IDLE_CLOSE_MS,
    maxSubsPerClient = 24,
    maxUpstreams = 64,
  } = {}) {
    this.db = db;
    this.wsFactory = wsFactory;
    this.offline = offline;
    this.idleCloseMs = idleCloseMs;
    this.maxSubsPerClient = maxSubsPerClient;
    this.maxUpstreams = maxUpstreams;
    this.channels = new Map(); // channelKey -> UpstreamChannel
    this.clientSubs = new Map(); // client -> Map<paneKey, { channelKey, sub }>
  }

  async handleMessage(client, msg) {
    if (msg.type === "unsubscribe") {
      this.unsubscribe(client, String(msg.key || ""));
      return;
    }
    if (msg.type === "subscribe") {
      const key = String(msg.key || "").slice(0, 80);
      if (!key || !msg.symbol || !msg.tf) {
        client.sendJson({ type: "error", key, error: "Subscribe requires key, symbol, and tf" });
        return;
      }
      this.unsubscribe(client, key);
      const existingCount = this.clientSubs.get(client)?.size || 0;
      const cap = isLimitedTest() ? Math.min(this.maxSubsPerClient, 4) : this.maxSubsPerClient;
      if (existingCount >= cap) {
        client.sendJson({ type: "error", key, error: "Too many subscriptions per connection" });
        return;
      }

      let spec;
      try {
        spec = await resolveStreamSpec(msg.symbol, msg.tf, msg.provider);
      } catch (e) {
        client.sendJson({ type: "error", key, error: e.message });
        return;
      }

      const feedType = spec.feed?.type || instrumentType(spec.symbol || msg.symbol);
      const sessionType = sessionTypeForSymbol(spec.feed?.requested || spec.symbol || msg.symbol, feedType);
      const session = marketSession(sessionType, Date.now() / 1000, spec.feed?.id || "");

      if (spec.kind === "mt5" && this.db) {
        const stored = this.db.listSymbolFeeds?.(spec.feed.requested, "mt5-bridge") || [];
        const match = stored.find((r) => r.tf === spec.tf) || stored[0];
        if (match?.venue) {
          spec = { ...spec, feed: { ...spec.feed, venue: match.venue } };
        }
      }

      if ((this.offline && spec.kind !== "mt5") || !spec.streamable) {
        client.sendJson({
          type: "subscribed",
          key,
          streamable: false,
          feed: spec.feed || null,
          session,
        });
        return;
      }

      let channel = this.channels.get(spec.channelKey);
      if (!channel || channel.closed) {
        if (this.channels.size >= this.maxUpstreams) {
          client.sendJson({ type: "error", key, error: "Server stream capacity reached" });
          return;
        }
        channel = new UpstreamChannel(spec, {
          db: this.db,
          wsFactory: this.wsFactory,
          idleCloseMs: this.idleCloseMs,
          onEmpty: (k) => {
            if (this.channels.get(k) === channel) this.channels.delete(k);
          },
        });
        this.channels.set(spec.channelKey, channel);
      }
      const sub = { client, key, feed: spec.feed };
      if (!this.clientSubs.has(client)) this.clientSubs.set(client, new Map());
      this.clientSubs.get(client).set(key, { channelKey: spec.channelKey, sub });

      client.sendJson({
        type: "subscribed",
        key,
        streamable: true,
        feed: spec.feed,
        session,
        ...(spec.kind === "mt5" && this.db ? { history: refillMark(this.db, spec.feed.requested) } : {}),
      });
      channel.add(sub);
      if (spec.kind === "mt5") {
        client.sendJson({ type: "status", key, state: "live" });
      }
    }
  }

  // `feed` and `bar` are in broker time, as stored. Candles are built in broker time, so 4h and daily bars
  // start when the broker's do, and converted to UTC as they go out.
  publishBridgeBar(cleanSymbol, tf, feed, bar, extra = {}) {
    if (!cleanSymbol || !bar || !Number.isFinite(bar.time) || !Number.isFinite(bar.close)) return;
    const clock = getClock(this.db, feed?.venue);
    const publish = (ch, chTf, chBar) => ch.pushExternalBar(
      { ...chBar, time: toUtc(chBar.time, chTf, clock) },
      { ...extra, feed: publicFeed({ ...feed, tf: chTf }, clock) },
    );
    const exactKey = `mt5:${cleanSymbol}:${tf}`;
    const exact = this.channels.get(exactKey);
    if (exact && !exact.closed) {
      publish(exact, tf, bar);
    }
    let srcSec = 0;
    try { srcSec = parseTf(tf).seconds; } catch { return; }
    const prefix = `mt5:${cleanSymbol}:`;
    for (const [ck, ch] of this.channels) {
      if (ck === exactKey || !ck.startsWith(prefix) || ch.closed) continue;
      const targetTf = ch.spec.tf;
      let targetSec = 0;
      try { targetSec = parseTf(targetTf).seconds; } catch { continue; }
      if (targetSec <= srcSec) continue;
      // Only fold into higher TF if that higher TF isn't directly stored as a separate native dataset
      const stored = this.db?.listSymbolFeeds?.(`MT5:${cleanSymbol}`, "mt5-bridge") || [];
      if (stored.some((r) => r.tf === targetTf)) continue;
      const folded = this._foldBridgeBar(ch, tf, srcSec, feed, bar, extra.history);
      if (folded) publish(ch, targetTf, folded);
    }
  }

  // The forming higher-timeframe bar: stored bars since it opened, plus the lower-timeframe bar that is
  // still forming. That one arrives again with every tick, so it must replace itself, not add up.
  _foldBridgeBar(ch, tf, srcSec, feed, bar, history = false) {
    const targetTf = ch.spec.tf;
    if (nativeBase(targetTf, [tf]) !== tf) return null; // 5m bars can't build a 7m bar
    // A bridge usually sends several timeframes per tick. Follow the largest, as /api/v1/candles does.
    const now = Date.now();
    const f = ch._fold;
    if (f && f.srcSec > srcSec && now - f.at < FOLD_SOURCE_MS) return null;
    const bucket = bucketStart(bar.time, targetTf);
    if (history || !f || f.srcSec !== srcSec || f.bucket !== bucket || f.barTime !== bar.time) {
      const stored = this.db ? this.db.readCandles(datasetHash(feed), { after: bucket, before: bar.time, limit: 50_000 }) : [];
      const done = resample(stored.filter((b) => b.time < bar.time), targetTf).at(-1) || null;
      ch._fold = { srcSec, bucket, barTime: bar.time, done };
    }
    ch._fold.at = now;
    const { done } = ch._fold;
    return {
      time: bucket,
      open: done ? done.open : bar.open,
      high: done ? Math.max(done.high, bar.high) : bar.high,
      low: done ? Math.min(done.low, bar.low) : bar.low,
      close: bar.close,
      volume: (done?.volume || 0) + (bar.volume || 0),
    };
  }

  unsubscribe(client, key) {
    const map = this.clientSubs.get(client);
    if (!map || !map.has(key)) return;
    const { channelKey, sub } = map.get(key);
    map.delete(key);
    const channel = this.channels.get(channelKey);
    channel?.remove(sub);
  }

  removeClient(client) {
    const map = this.clientSubs.get(client);
    if (!map) return;
    for (const key of [...map.keys()]) this.unsubscribe(client, key);
    this.clientSubs.delete(client);
  }

  stats() {
    let subscriptions = 0;
    for (const map of this.clientSubs.values()) subscriptions += map.size;
    return {
      activeUpstreams: this.channels.size,
      subscriptions,
      channels: [...this.channels.keys()],
    };
  }

  close() {
    for (const ch of this.channels.values()) ch.close();
    this.channels.clear();
    this.clientSubs.clear();
  }
}
