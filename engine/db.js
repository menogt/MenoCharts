// Meno Engine local SQLite time-series candle store.
// Uses Node.js built-in `node:sqlite` (zero external dependencies).
// Enforces feed-identity isolation at the schema level: PRIMARY KEY (dataset_hash, time).

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DATA_DIR } from "../lib/store.js";
import { datasetKey, isStockPricePreview } from "../public/lib/feed-identity.js";

export const DEFAULT_MAX_BARS_PER_DATASET = 100_000;
export const datasetHash = (feed) =>
  createHash("sha256").update(datasetKey(feed)).digest("hex");

function isValidBar(b) {
  return (
    b &&
    Number.isFinite(b.time) &&
    Number.isFinite(b.open) &&
    Number.isFinite(b.high) &&
    Number.isFinite(b.low) &&
    Number.isFinite(b.close)
  );
}

export class MarketDb {
  constructor({ dataDir = DATA_DIR, dbPath = null, maxBarsPerDataset = DEFAULT_MAX_BARS_PER_DATASET } = {}) {
    this.dataDir = dataDir;
    this.maxBarsPerDataset = maxBarsPerDataset;
    if (dbPath === ":memory:") {
      this.dbPath = ":memory:";
    } else {
      fs.mkdirSync(dataDir, { recursive: true });
      this.dbPath = dbPath || path.join(dataDir, "meno-market.db");
    }
    this.db = new DatabaseSync(this.dbPath);
    this.closed = false;
    this._counts = new Map(); // dataset hash -> stored bars, so live ticks don't count them all again
    this._init();
  }

  _init() {
    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec("PRAGMA synchronous = NORMAL;");
      this.db.exec("PRAGMA busy_timeout = 5000;");
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS engine_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS feeds (
        dataset_hash  TEXT PRIMARY KEY,
        dataset_key   TEXT NOT NULL,
        symbol        TEXT NOT NULL,
        provider      TEXT,
        feed_id       TEXT NOT NULL,
        venue         TEXT NOT NULL,
        requested     TEXT NOT NULL,
        instrument    TEXT NOT NULL,
        type          TEXT NOT NULL,
        tf            TEXT NOT NULL,
        delay_seconds INTEGER NOT NULL DEFAULT 0,
        components    TEXT,
        verified_at   TEXT NOT NULL,
        notes_json    TEXT NOT NULL DEFAULT '[]',
        proxies_json  TEXT NOT NULL DEFAULT '[]',
        updated_at    INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS candles (
        dataset_hash  TEXT NOT NULL,
        time          INTEGER NOT NULL,
        open          REAL NOT NULL,
        high          REAL NOT NULL,
        low           REAL NOT NULL,
        close         REAL NOT NULL,
        volume        REAL NOT NULL DEFAULT 0,
        PRIMARY KEY (dataset_hash, time)
      ) WITHOUT ROWID;

      CREATE TABLE IF NOT EXISTS route_latest (
        route_key     TEXT PRIMARY KEY,
        dataset_hash  TEXT NOT NULL,
        seen_ms       INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_feeds_symbol_tf ON feeds(symbol, tf);
    `);

    this._stmts = {
      getMeta: this.db.prepare("SELECT value FROM engine_meta WHERE key = ?"),
      setMeta: this.db.prepare("INSERT OR REPLACE INTO engine_meta (key, value) VALUES (?, ?)"),
      getFeed: this.db.prepare("SELECT * FROM feeds WHERE dataset_hash = ?"),
      upsertFeed: this.db.prepare(`
        INSERT INTO feeds (
          dataset_hash, dataset_key, symbol, provider, feed_id, venue, requested,
          instrument, type, tf, delay_seconds, components, verified_at, notes_json, proxies_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(dataset_hash) DO UPDATE SET
          provider = excluded.provider,
          venue = excluded.venue,
          delay_seconds = excluded.delay_seconds,
          verified_at = excluded.verified_at,
          notes_json = excluded.notes_json,
          proxies_json = excluded.proxies_json,
          updated_at = excluded.updated_at
      `),
      upsertCandle: this.db.prepare(`
        INSERT INTO candles (dataset_hash, time, open, high, low, close, volume)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(dataset_hash, time) DO UPDATE SET
          open = excluded.open,
          high = excluded.high,
          low = excluded.low,
          close = excluded.close,
          volume = excluded.volume
      `),
      hasCandle: this.db.prepare("SELECT 1 FROM candles WHERE dataset_hash = ? AND time = ?"),
      countCandlesForDataset: this.db.prepare("SELECT COUNT(*) AS n FROM candles WHERE dataset_hash = ?"),
      barsAfterGap: this.db.prepare(`SELECT time FROM (
        SELECT time, time - LAG(time) OVER (ORDER BY time) AS gap FROM candles WHERE dataset_hash = ? AND time > ?
      ) WHERE gap BETWEEN ? AND ? ORDER BY time`),
      pruneOldCandles: this.db.prepare(`
        DELETE FROM candles
        WHERE dataset_hash = ?
          AND time IN (
            SELECT time FROM candles WHERE dataset_hash = ? ORDER BY time ASC LIMIT ?
          )
      `),
      readTail: this.db.prepare(`
        SELECT time, open, high, low, close, volume
        FROM (
          SELECT time, open, high, low, close, volume
          FROM candles
          WHERE dataset_hash = ?
          ORDER BY time DESC
          LIMIT ?
        )
        ORDER BY time ASC
      `),
      readBefore: this.db.prepare(`
        SELECT time, open, high, low, close, volume
        FROM (
          SELECT time, open, high, low, close, volume
          FROM candles
          WHERE dataset_hash = ? AND time < ?
          ORDER BY time DESC
          LIMIT ?
        )
        ORDER BY time ASC
      `),
      readRange: this.db.prepare(`
        SELECT time, open, high, low, close, volume
        FROM candles
        WHERE dataset_hash = ? AND time >= ? AND time <= ?
        ORDER BY time ASC
        LIMIT ?
      `),
      readAfter: this.db.prepare(`
        SELECT time, open, high, low, close, volume
        FROM candles
        WHERE dataset_hash = ? AND time >= ?
        ORDER BY time ASC
        LIMIT ?
      `),
      getRoute: this.db.prepare("SELECT dataset_hash, seen_ms FROM route_latest WHERE route_key = ?"),
      upsertRoute: this.db.prepare(`
        INSERT INTO route_latest (route_key, dataset_hash, seen_ms)
        VALUES (?, ?, ?)
        ON CONFLICT(route_key) DO UPDATE SET
          dataset_hash = excluded.dataset_hash,
          seen_ms = excluded.seen_ms
      `),
      feedsForSymbolTf: this.db.prepare("SELECT * FROM feeds WHERE symbol = ? AND tf = ? ORDER BY verified_at DESC"),
      feedsForSymbol: this.db.prepare("SELECT * FROM feeds WHERE symbol = ? ORDER BY updated_at DESC"),
      feedsForSymbolById: this.db.prepare("SELECT * FROM feeds WHERE symbol = ? AND feed_id = ? ORDER BY updated_at DESC"),
      feedsById: this.db.prepare("SELECT * FROM feeds WHERE feed_id = ? ORDER BY symbol ASC, tf ASC"),
      statFeeds: this.db.prepare("SELECT COUNT(*) AS n FROM feeds"),
      statCandles: this.db.prepare("SELECT COUNT(*) AS n FROM candles"),
    };

    if (this.dbPath !== ":memory:") this.migrateLegacyJsonHistory();
  }

  _rowToSnapshot(row, candles) {
    if (!row) return null;
    const feed = {
      id: row.feed_id,
      requested: row.requested,
      instrument: row.instrument,
      venue: row.venue,
      type: row.type,
      tf: row.tf,
      delaySeconds: row.delay_seconds || 0,
      ...(row.components ? { components: JSON.parse(row.components) } : {}),
    };
    return {
      symbol: row.symbol,
      tf: row.tf,
      provider: row.provider,
      feed,
      verifiedAt: row.verified_at,
      notes: JSON.parse(row.notes_json || "[]"),
      proxies: JSON.parse(row.proxies_json || "[]"),
      candles,
    };
  }

  _inTransaction(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      try { this.db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw e;
    }
  }

  _pruneIfNeeded(hash) {
    if (!Number.isFinite(this.maxBarsPerDataset) || this.maxBarsPerDataset <= 0) return;
    let total = Number(this._stmts.countCandlesForDataset.get(hash)?.n || 0);
    if (total > this.maxBarsPerDataset) {
      this._stmts.pruneOldCandles.run(hash, hash, total - this.maxBarsPerDataset);
      total = this.maxBarsPerDataset;
    }
    this._counts.set(hash, total);
  }

  // After a single new bar: the stored count only has to be checked when the limit is near. Pruning a
  // little more than needed then leaves room for the next bars.
  _pruneAfterInsert(hash) {
    const max = this.maxBarsPerDataset;
    if (!Number.isFinite(max) || max <= 0) return;
    if (!this._counts.has(hash)) return this._pruneIfNeeded(hash);
    const total = this._counts.get(hash) + 1;
    this._counts.set(hash, total);
    if (total <= max) return;
    const actual = Number(this._stmts.countCandlesForDataset.get(hash)?.n || 0);
    const keep = max - Math.min(500, Math.floor(max / 100));
    if (actual > max) this._stmts.pruneOldCandles.run(hash, hash, actual - keep);
    this._counts.set(hash, actual > max ? keep : actual);
  }

  // The times of bars that come after a pause of `min` to `max` seconds, such as a weekend.
  barsAfterGap(hash, { after, min, max }) {
    return this._stmts.barsAfterGap.all(hash, after, min, max).map((r) => r.time);
  }

  hasFeed(hash) {
    return Boolean(this._stmts.getFeed.get(hash));
  }

  countCandles(hash) {
    if (!this._counts.has(hash)) this._counts.set(hash, Number(this._stmts.countCandlesForDataset.get(hash)?.n || 0));
    return this._counts.get(hash);
  }

  getMeta(key) {
    return this._stmts.getMeta.get(key)?.value ?? null;
  }

  setMeta(key, value) {
    this._stmts.setMeta.run(key, String(value));
  }

  /**
   * Persist a full or incremental provider response for its exact dataset_hash.
   * Never stitches candles across different feeds.
   */
  retainHistory(routeKey, response, limit = 1500) {
    const feed = response.feed;
    const hash = datasetHash(feed);
    const prev = this._stmts.getFeed.get(hash);
    const incomingAt = response.verifiedAt || new Date().toISOString();
    const usePrevious = Boolean(prev?.verified_at && incomingAt && prev.verified_at > incomingAt);

    if (!usePrevious) {
      const nowMs = Date.now();
      const bars = (response.candles || []).filter(isValidBar);
      this._inTransaction(() => {
        this._stmts.upsertFeed.run(
          hash,
          datasetKey(feed),
          response.symbol || feed.requested,
          response.provider ?? null,
          feed.id,
          feed.venue,
          feed.requested,
          feed.instrument,
          feed.type,
          feed.tf,
          feed.delaySeconds || 0,
          feed.components ? JSON.stringify(feed.components) : null,
          incomingAt,
          JSON.stringify(response.notes || []),
          JSON.stringify(response.proxies || []),
          nowMs,
        );
        for (const b of bars) {
          this._stmts.upsertCandle.run(hash, b.time, b.open, b.high, b.low, b.close, Number(b.volume) || 0);
        }
        this._pruneIfNeeded(hash);
        const seenMs = Date.parse(incomingAt) || nowMs;
        const curRoute = this._stmts.getRoute.get(routeKey);
        if (!curRoute || curRoute.seen_ms <= seenMs) {
          this._stmts.upsertRoute.run(routeKey, hash, seenMs);
        }
      });
    }

    const savedFeed = this._stmts.getFeed.get(hash);
    const candles = this.readCandles(hash, { limit });
    const snapshot = this._rowToSnapshot(savedFeed, candles);
    return {
      ...response,
      ...snapshot,
      candles,
    };
  }

  /**
   * Backfill older historical bars for an existing feed without changing verified_at.
   */
  upsertCandles(feed, bars) {
    if (!feed || !Array.isArray(bars) || !bars.length) return 0;
    const valid = bars.filter(isValidBar);
    if (!valid.length) return 0;
    const hash = datasetHash(feed);
    this._inTransaction(() => {
      for (const b of valid) {
        this._stmts.upsertCandle.run(hash, b.time, b.open, b.high, b.low, b.close, Number(b.volume) || 0);
      }
      this._pruneIfNeeded(hash);
    });
    return valid.length;
  }

  /**
   * Fast single-bar upsert used by real-time WebSocket collectors.
   * Only writes if the feed already exists or registers the feed row cleanly.
   */
  upsertBar(feed, bar, verifiedAt = new Date().toISOString()) {
    if (!feed || !isValidBar(bar)) return false;
    const hash = datasetHash(feed);
    const nowMs = Date.now();
    this._inTransaction(() => {
      const existing = this._stmts.getFeed.get(hash);
      if (!existing) {
        this._stmts.upsertFeed.run(
          hash,
          datasetKey(feed),
          feed.requested,
          feed.venue,
          feed.id,
          feed.venue,
          feed.requested,
          feed.instrument,
          feed.type,
          feed.tf,
          feed.delaySeconds || 0,
          feed.components ? JSON.stringify(feed.components) : null,
          verifiedAt,
          "[]",
          "[]",
          nowMs,
        );
      } else {
        this._stmts.upsertFeed.run(
          hash,
          existing.dataset_key,
          existing.symbol,
          existing.provider,
          existing.feed_id,
          existing.venue,
          existing.requested,
          existing.instrument,
          existing.type,
          existing.tf,
          existing.delay_seconds,
          existing.components,
          verifiedAt,
          existing.notes_json,
          existing.proxies_json,
          nowMs,
        );
      }
      const isNew = !this._stmts.hasCandle.get(hash, bar.time);
      this._stmts.upsertCandle.run(hash, bar.time, bar.open, bar.high, bar.low, bar.close, Number(bar.volume) || 0);
      if (isNew) this._pruneAfterInsert(hash);
    });
    return true;
  }

  /**
   * Read ascending candles for a dataset with optional `before` / `after` range pagination.
   */
  readCandles(hash, { limit = 1500, before = null, after = null } = {}) {
    const cap = Math.max(1, Math.min(Number(limit) || 1500, 50_000));
    let rows;
    if (Number.isFinite(before) && Number.isFinite(after)) {
      rows = this._stmts.readRange.all(hash, after, before, cap);
    } else if (Number.isFinite(before)) {
      rows = this._stmts.readBefore.all(hash, before, cap);
    } else if (Number.isFinite(after)) {
      rows = this._stmts.readAfter.all(hash, after, cap);
    } else {
      rows = this._stmts.readTail.all(hash, cap);
    }
    return rows.map((r) => ({
      time: r.time,
      open: r.open,
      high: r.high,
      low: r.low,
      close: r.close,
      volume: r.volume,
    }));
  }

  ensureRoute(routeKey, hash, seenMs = Date.now()) {
    const cur = this._stmts.getRoute.get(routeKey);
    if (!cur || cur.seen_ms <= seenMs) {
      this._stmts.upsertRoute.run(routeKey, hash, seenMs);
    }
  }

  listFeedsById(feedId) {
    return this._stmts.feedsById.all(feedId).map((row) => ({ datasetHash: row.dataset_hash, symbol: row.symbol, tf: row.tf, venue: row.venue }));
  }

  listSymbolFeeds(symbol, feedId = null) {
    const rows = feedId
      ? this._stmts.feedsForSymbolById.all(symbol, feedId)
      : this._stmts.feedsForSymbol.all(symbol);
    return rows.map((row) => ({
      datasetHash: row.dataset_hash,
      tf: row.tf,
      venue: row.venue,
      verifiedAt: row.verified_at,
      snapshot: this._rowToSnapshot(row, []),
    }));
  }

  savedHistory(routeKey, limit = 1500, range = {}) {
    const route = this._stmts.getRoute.get(routeKey);
    if (!route) return null;
    const feedRow = this._stmts.getFeed.get(route.dataset_hash);
    if (!feedRow) return null;
    const candles = this.readCandles(route.dataset_hash, { limit, ...range });
    return this._rowToSnapshot(feedRow, candles);
  }

  savedFullStockHistory(routeKey, limit = 1500, range = {}) {
    const recent = this.savedHistory(routeKey, limit, range);
    if (!recent || !isStockPricePreview(recent.feed)) return recent;
    let symbol, tf;
    try {
      [symbol, tf] = JSON.parse(routeKey);
    } catch {
      return null;
    }
    const candidates = this._stmts.feedsForSymbolTf.all(symbol, tf);
    for (const row of candidates) {
      const candidateFeed = {
        id: row.feed_id,
        requested: row.requested,
        instrument: row.instrument,
        venue: row.venue,
        type: row.type,
        tf: row.tf,
      };
      if (isStockPricePreview(candidateFeed)) continue;
      const candles = this.readCandles(row.dataset_hash, { limit, ...range });
      if (candles.length) return this._rowToSnapshot(row, candles);
    }
    return null;
  }

  /**
   * One-time idempotent migration from legacy `feed-history-*.json` files into SQLite.
   */
  migrateLegacyJsonHistory() {
    if (this._stmts.getMeta.get("legacy_json_migrated")?.value === "1") return 0;
    const indexPath = path.join(this.dataDir, "feed-history-index.json");
    let migrated = 0;
    if (fs.existsSync(indexPath)) {
      try {
        const index = JSON.parse(fs.readFileSync(indexPath, "utf8")) || {};
        const routeByHash = new Map();
        for (const [routeKey, entry] of Object.entries(index.routes || {})) {
          if (entry?.id) {
            if (!routeByHash.has(entry.id)) routeByHash.set(entry.id, []);
            routeByHash.get(entry.id).push({ routeKey, seen: entry.seen || Date.now() });
          }
        }
        for (const id of Object.keys(index.datasets || {})) {
          if (!/^[a-f0-9]{64}$/.test(id)) continue;
          const filePath = path.join(this.dataDir, `feed-history-${id}.json`);
          if (!fs.existsSync(filePath)) continue;
          try {
            const snap = JSON.parse(fs.readFileSync(filePath, "utf8"));
            if (!snap?.feed || !Array.isArray(snap.candles)) continue;
            const routes = routeByHash.get(id) || [{ routeKey: JSON.stringify([snap.symbol, snap.tf, "auto", null]), seen: Date.now() }];
            for (const r of routes) {
              this.retainHistory(r.routeKey, snap, Math.max(snap.candles.length, 1500));
            }
            migrated++;
          } catch { /* skip corrupt legacy cache file */ }
        }
      } catch { /* ignore unreadable index */ }
    }
    this._stmts.setMeta.run("legacy_json_migrated", "1");
    return migrated;
  }

  stats() {
    let dbBytes = 0;
    if (this.dbPath !== ":memory:") {
      try { dbBytes = fs.statSync(this.dbPath).size; } catch { /* ignore */ }
    }
    return {
      path: this.dbPath,
      datasets: Number(this._stmts.statFeeds.get()?.n || 0),
      candles: Number(this._stmts.statCandles.get()?.n || 0),
      dbBytes,
    };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.dbPath !== ":memory:") {
      try { this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);"); } catch { /* ignore */ }
    }
    try { this.db.close(); } catch { /* ignore */ }
  }
}

const byDir = new Map();

export function getMarketDb(dataDir = DATA_DIR) {
  const key = path.resolve(dataDir);
  if (!byDir.has(key) || byDir.get(key).closed) {
    byDir.set(key, new MarketDb({ dataDir: key }));
  }
  return byDir.get(key);
}

export function closeAllMarketDbs() {
  for (const db of byDir.values()) db.close();
  byDir.clear();
}
