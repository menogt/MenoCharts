// Compatibility facade over Meno Engine's SQLite time-series store (`engine/db.js`).
// Keeps existing `lib/providers.js` and test imports working seamlessly while storing
// all candle history in WAL-mode `meno-market.db` with strict feed-identity isolation.

import { DATA_DIR } from "./store.js";
import { getMarketDb } from "../engine/db.js";

export function retainHistory(request, response, limit) {
  return getMarketDb(DATA_DIR).retainHistory(request, response, limit);
}

export function savedHistory(request, limit, range) {
  return getMarketDb(DATA_DIR).savedHistory(request, limit, range);
}

export function savedFullStockHistory(request, limit, range) {
  return getMarketDb(DATA_DIR).savedFullStockHistory(request, limit, range);
}

export function listSymbolFeeds(symbol, feedId = null) {
  return getMarketDb(DATA_DIR).listSymbolFeeds(symbol, feedId);
}

export function readDatasetCandles(hash, opts) {
  return getMarketDb(DATA_DIR).readCandles(hash, opts);
}
