// Versioned /api/v1/* HTTP router for Meno Engine.

import * as providers from "../lib/providers.js";
import * as feeds from "../lib/feeds.js";
import * as alerts from "../lib/alerts.js";
import { parseTf, isIntraday } from "../public/lib/series.js";
import {
  ROUTES,
  canChooseSpotMetalFeed,
  instrumentType,
  marketSession,
  sessionTypeForSymbol,
} from "../public/lib/feed-identity.js";
import * as registry from "./registry.js";
import { getOrderbook } from "./orderbook.js";
import { optimizeStrategy, portfolioBacktest } from "./quant-api.js";
import { ingestBridgeBars, ingestBridgeTick, listBridgeSymbols, mt5RouteKey } from "./mt5-bridge.js";
import { getClock, publicSnapshot, toBroker } from "./mt5-clock.js";
import { isPublicDemo } from "./demo-guard.js";
import { editionInfo, isLimitedTest, isLoopbackSocket, isWebMode, limitedLimits, sanitizeStateForEdition } from "./web-security.js";
import { timingSafeEqual } from "node:crypto";

const httpError = (status, message) => Object.assign(new Error(message), { status });

function routeKeyFor(sym, tf, providerOverride, extended = false) {
  if (sym.exchange === "MT5") return mt5RouteKey(sym.id, tf);
  let route = "auto";
  if (providerOverride !== undefined && providerOverride !== "") {
    if (!canChooseSpotMetalFeed(sym.id) || !ROUTES.spotMetals.includes(providerOverride)) {
      throw httpError(400, "Choose a spot metals provider for XAUUSD or XAGUSD.");
    }
    route = providerOverride;
  } else {
    const settings = feeds.routingSettings();
    if (sym.exchange === "FX") {
      route = /^(XAUUSD|XAGUSD)$/.test(sym.ticker) ? settings.spotMetals : settings.forex;
    } else if (sym.exchange === "US") {
      route = settings.usStocks;
    } else if (sym.exchange === "BINANCE") {
      route = sym.ticker.endsWith(".P") ? settings.perpetual : settings.crypto;
    }
  }
  const eth = Boolean(extended && sym.exchange === "US" && isIntraday(tf));
  return JSON.stringify([sym.id, tf, route, feeds.hasOanda() ? feeds.oandaVenue() : null, ...(eth ? ["eth"] : [])]);
}

function attachSession(result, nowSec = Date.now() / 1000) {
  const feed = result.feed || {};
  const baseType = feed.type || instrumentType(result.symbol || "");
  const sessionType = sessionTypeForSymbol(feed.requested || result.symbol, baseType);
  return {
    ...result,
    session: marketSession(sessionType, nowSec, feed.id || ""),
  };
}

export function createV1Handler({ db, stateDb, wsServer, streamHub, bridgeController, version, readBody, send, onStateMoved }) {
  // Drawings and line alerts on MT5 charts are kept by the server, and move with the broker's clock.
  const user = { stateDb, alerts, changed: onStateMoved };
  return async function handleV1(req, res, pathname, q) {
    if (!pathname.startsWith("/api/v1/")) return false;

    if (pathname === "/api/v1/edition" && req.method === "GET") {
      send(res, 200, { version, ...editionInfo() });
      return true;
    }

    if (pathname === "/api/v1/health" && req.method === "GET") {
      const demo = isPublicDemo();
      const limited = isLimitedTest();
      const ed = editionInfo();
      const mStats = db.stats();
      const sStats = stateDb.stats();
      const streamStats = wsServer.stats();
      const hubStats = streamHub.stats();
      send(res, 200, {
        ok: true,
        app: "meno-charts",
        engine: "meno-engine",
        apiVersion: "v1",
        edition: ed.edition,
        editionLabel: ed.editionLabel,
        defaultFeedMode: ed.defaultFeedMode,
        demoMode: demo,
        ...(limited ? { limitedTest: true, limits: limitedLimits() } : {}),
        version,
        ...(demo ? {} : { node: process.version, platform: process.platform }),
        storage: demo ? { datasets: mStats.datasets, candles: mStats.candles } : mStats,
        stateStorage: demo ? { stateKeys: 0, templates: 0, alerts: 0 } : sStats,
        stream: demo
          ? { clients: streamStats.clients, activeUpstreams: hubStats.activeUpstreams, subscriptions: hubStats.subscriptions }
          : { ...streamStats, ...hubStats },
        providers: providers.health,
        feeds: demo ? [] : feeds.configured(),
        yahoo: providers.yahooAvailable() ? "available" : "rate limited",
      });
      return true;
    }

    if (pathname === "/api/v1/state") {
      if (req.method === "GET") {
        send(res, 200, isPublicDemo() ? {} : sanitizeStateForEdition(stateDb.getState()));
        return true;
      }
      if (req.method === "PUT") {
        const patch = sanitizeStateForEdition(await readBody(req, 20e6));
        send(res, 200, sanitizeStateForEdition(stateDb.patchState(patch)));
        return true;
      }
      if (req.method === "PATCH") {
        const { ops, workspace } = await readBody(req, 20e6);
        try {
          send(res, 200, stateDb.applyStateOps(ops, { workspace, sanitize: sanitizeStateForEdition }));
        } catch (e) {
          if (e.status !== 409) throw e;
          send(res, 409, { error: e.message, workspace: e.workspace });
        }
        return true;
      }
    }

    if (pathname === "/api/v1/templates") {
      if (req.method === "GET") {
        send(res, 200, isPublicDemo() ? [] : stateDb.listTemplates());
        return true;
      }
      if (req.method === "POST") {
        const body = await readBody(req, 256e3);
        send(res, 201, stateDb.saveTemplate(body));
        return true;
      }
    }

    const tplMatch = /^\/api\/v1\/templates\/([a-z0-9_-]{4,40})$/i.exec(pathname);
    if (tplMatch && req.method === "DELETE") {
      send(res, 200, stateDb.deleteTemplate(tplMatch[1]));
      return true;
    }

    if (pathname === "/api/v1/drawing-presets") {
      if (req.method === "GET") {
        send(res, 200, isPublicDemo() ? [] : stateDb.listDrawingPresets());
        return true;
      }
      if (req.method === "POST") {
        send(res, 201, stateDb.saveDrawingPreset(await readBody(req, 32e3)));
        return true;
      }
    }

    const presetMatch = /^\/api\/v1\/drawing-presets\/([a-z0-9_-]{4,40})$/i.exec(pathname);
    if (presetMatch && req.method === "DELETE") {
      send(res, 200, stateDb.deleteDrawingPreset(presetMatch[1]));
      return true;
    }

    if (pathname === "/api/v1/sessions" && req.method === "GET") {
      const at = q.at !== undefined ? Number(q.at) : Date.now() / 1000;
      if (!Number.isFinite(at)) throw httpError(400, "Query param `at` must be Unix seconds.");
      let sym = null;
      let type = q.type || "other";
      if (q.symbol) {
        sym = await providers.resolve(q.symbol);
        type = sessionTypeForSymbol(sym.id, instrumentType(sym.id));
      }
      const session = marketSession(type, at, q.provider || "");
      send(res, 200, {
        symbol: sym?.id || null,
        type,
        at: Math.floor(at),
        session,
      });
      return true;
    }

    if (pathname === "/api/v1/backtest/optimize" && req.method === "POST") {
      const body = await readBody(req, 512e3);
      if (!body.symbol || !body.strategy || !Array.isArray(body.grid)) {
        throw httpError(400, "Send { symbol, tf, strategy, grid: [{ indicator, param, values }] }.");
      }
      const tf = body.tf || "1D";
      const { symbol, provider, candles } = await providers.getCandles(body.symbol, tf, body.limit || 1500);
      const out = optimizeStrategy(candles, body.strategy, body.grid, {
        sortBy: body.sortBy || "sharpe",
        maxRuns: body.maxRuns || 64,
      });
      send(res, 200, { symbol, tf, provider, bars: candles.length, ...out });
      return true;
    }

    if (pathname === "/api/v1/backtest/portfolio" && req.method === "POST") {
      const body = await readBody(req, 512e3);
      if (!Array.isArray(body.symbols) || !body.symbols.length || !body.strategy) {
        throw httpError(400, "Send { symbols: [...], tf, strategy }.");
      }
      const tf = body.tf || "1D";
      const limit = body.limit || 1500;
      const list = body.symbols.slice(0, 25);
      const seriesList = await Promise.all(
        list.map(async (s) => {
          const r = await providers.getCandles(s, tf, limit);
          return { symbol: r.symbol, bars: r.candles };
        }),
      );
      const out = portfolioBacktest(seriesList, body.strategy);
      send(res, 200, { tf, ...out });
      return true;
    }

    const checkBridgeAuth = ({ requireLoopback = false } = {}) => {
      const loopback = isLoopbackSocket(req);
      if (requireLoopback && !loopback) {
        throw httpError(403, "Local MT5 bridge control is restricted to loopback connections.");
      }
      const token = process.env.MENO_BRIDGE_TOKEN;
      if (!token) {
        if (!loopback) {
          throw httpError(403, "Set MENO_BRIDGE_TOKEN to allow non-loopback MT5 bridge ingestion.");
        }
        return;
      }
      const got = String(req.headers["x-meno-bridge-token"] || "");
      const a = Buffer.from(token);
      const b = Buffer.from(got);
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        throw httpError(401, "Invalid bridge token.");
      }
    };

    if (pathname === "/api/v1/bridge/symbols" && req.method === "GET") {
      send(res, 200, listBridgeSymbols(db));
      return true;
    }

    if (pathname === "/api/v1/bridge/status" && req.method === "GET") {
      const ed = editionInfo();
      const web = isWebMode();
      send(res, 200, {
        defaultFeedMode: ed.defaultFeedMode,
        editionLabel: ed.editionLabel,
        webMode: web,
        limitedTest: isLimitedTest(),
        symbols: web ? [] : listBridgeSymbols(db),
        process: web ? { running: false, logs: [] } : (bridgeController?.status() || { running: false, logs: [] }),
      });
      return true;
    }

    if (pathname === "/api/v1/bridge/start" && req.method === "POST") {
      checkBridgeAuth({ requireLoopback: true });
      if (!bridgeController) throw httpError(500, "MT5 bridge controller unavailable.");
      send(res, 200, bridgeController.start(await readBody(req, 16e3)));
      return true;
    }

    if (pathname === "/api/v1/bridge/stop" && req.method === "POST") {
      checkBridgeAuth({ requireLoopback: true });
      if (!bridgeController) throw httpError(500, "MT5 bridge controller unavailable.");
      send(res, 200, bridgeController.stop());
      return true;
    }

    if (pathname === "/api/v1/bridge/ea" && req.method === "GET") {
      const src = bridgeController?.readEaSource?.();
      if (!src) throw httpError(404, "MenoChartsBridge.mq5 not found.");
      res.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": 'attachment; filename="MenoChartsBridge.mq5"',
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(src);
      return true;
    }

    // Take in what a refused bridge is sending before answering: closing the connection halfway looks to it
    // as if nobody was there, and it would keep trying instead of showing the reason.
    const readBridgeBody = async (limit) => {
      try { checkBridgeAuth(); } catch (error) {
        let size = 0;
        for await (const part of req) if ((size += part.length) > limit) break;
        throw error;
      }
      return readBody(req, limit);
    };

    if (pathname === "/api/v1/bridge/bars" && req.method === "POST") {
      send(res, 201, ingestBridgeBars(db, await readBridgeBody(25e6), streamHub, user));
      return true;
    }

    if (pathname === "/api/v1/bridge/tick" && req.method === "POST") {
      send(res, 200, ingestBridgeTick(db, wsServer, await readBridgeBody(32e3), streamHub, user));
      return true;
    }

    if (pathname === "/api/v1/orderbook" && req.method === "GET") {
      if (!q.symbol) throw httpError(400, "Query param `symbol` is required.");
      send(res, 200, await getOrderbook(q.symbol, Number(q.depth) || 15));
      return true;
    }

    if (pathname === "/api/v1/alerts") {
      if (req.method === "GET") {
        send(res, 200, alerts.publicList());
        return true;
      }
      if (req.method === "POST") {
        send(res, 201, await alerts.add(await readBody(req)));
        return true;
      }
    }

    if (pathname === "/api/v1/alerts/log" && req.method === "GET") {
      send(res, 200, alerts.history());
      return true;
    }

    if (pathname === "/api/v1/alerts/check" && req.method === "POST") {
      await alerts.evaluate();
      send(res, 200, { ok: true });
      return true;
    }

    const alertMatch = /^\/api\/v1\/alerts\/([^/]+)$/.exec(pathname);
    if (alertMatch) {
      const id = alertMatch[1];
      if (req.method === "DELETE") {
        alerts.remove(id);
        send(res, 200, { ok: true });
        return true;
      }
      if (req.method === "PATCH") {
        send(res, 200, await alerts.update(id, await readBody(req)));
        return true;
      }
    }

    if (pathname === "/api/v1/candles" && req.method === "GET") {
      const tf = q.tf || "1D";
      try { parseTf(tf); } catch (e) { throw httpError(400, e.message); }
      const maxLimit = isLimitedTest() ? 1500 : isPublicDemo() ? 5000 : 50_000;
      const limit = Math.max(10, Math.min(Number(q.limit) || 1500, maxLimit));
      const before = q.before !== undefined && q.before !== "" ? Number(q.before) : null;
      const after = q.after !== undefined && q.after !== "" ? Number(q.after) : null;
      const extended = q.extended === "1";
      const fetchOlder = q.fetch === "1";
      if ((before !== null && !Number.isFinite(before)) || (after !== null && !Number.isFinite(after))) {
        throw httpError(400, "`before` and `after` must be Unix timestamps in seconds.");
      }
      if (isLimitedTest() && before !== null) {
        throw httpError(403, "Historical scroll-back beyond 1,500 bars is disabled in Demo Edition.");
      }

      // Range / scroll-back reads serve from local SQLite first; when `fetch=1` and local
      // bars run out, backfill strictly from the same upstream feed without cross-feed stitching.
      if (before !== null || after !== null) {
        const sym = await providers.resolve(q.symbol);
        const routeKey = routeKeyFor(sym, tf, q.provider, extended);
        // MT5 bars are stored in broker time, while the request is in UTC like everything else.
        const clock = sym.exchange === "MT5" ? getClock(db, db.savedHistory(routeKey, 1)?.feed.venue) : null;
        const stored = (utc) => (utc === null ? null : toBroker(utc, tf, clock));
        let saved = publicSnapshot(db, db.savedHistory(routeKey, limit, { before: stored(before), after: stored(after) }));
        let fetchedUpstream = false;
        if (fetchOlder && before !== null && after === null && saved && saved.candles.length < limit && sym.exchange !== "MT5") {
          const oldest = saved.candles.length ? saved.candles[0].time : before;
          const needed = limit - saved.candles.length;
          try {
            const older = await providers.fetchOlderCandles(saved.feed, oldest, needed);
            if (older.length) {
              db.upsertCandles(saved.feed, older);
              fetchedUpstream = true;
              saved = db.savedHistory(routeKey, limit, { before });
            }
          } catch { /* return whatever local SQLite holds */ }
        }
        if (saved) {
          send(res, 200, attachSession({
            ...saved,
            fromStorage: !fetchedUpstream,
            hasMore: saved.candles.length > 0,
            range: { before, after },
          }));
          return true;
        }
        send(res, 200, attachSession({
          symbol: sym.id,
          tf,
          provider: null,
          feed: {
            id: q.provider || "unavailable",
            requested: sym.id,
            instrument: sym.id,
            venue: "Local archive",
            type: instrumentType(sym.id),
            tf,
            delaySeconds: 0,
          },
          candles: [],
          notes: [],
          fromStorage: true,
          hasMore: false,
          range: { before, after },
        }));
        return true;
      }

      const result = await providers.getCandles(q.symbol, tf, limit, {
        history: q.chart === "1",
        retry: q.retry === "1",
        provider: q.provider,
        extended,
      });
      send(res, 200, attachSession(result));
      return true;
    }

    if (pathname === "/api/v1/providers" && req.method === "GET") {
      send(res, 200, registry.listProviders());
      return true;
    }

    if ((pathname === "/api/v1/providers" || pathname === "/api/v1/providers/routing") && req.method === "PUT") {
      const body = await readBody(req, 8192);
      send(res, 200, registry.updateRouting(body));
      return true;
    }

    const testMatch = /^\/api\/v1\/providers\/([a-z0-9-]+)\/test$/.exec(pathname);
    if (testMatch && req.method === "POST") {
      send(res, 200, await registry.testProvider(testMatch[1]));
      return true;
    }

    send(res, 404, { error: "Unknown v1 endpoint" });
    return true;
  };
}
