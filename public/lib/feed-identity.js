import { isIntraday } from "./series.js";
import { marketSession, sessionTypeForSymbol } from "./sessions.js";

export { marketSession, sessionTypeForSymbol };

export const ROUTES = {
  forex: ["auto", "oanda", "yahoo", "kraken"],
  spotMetals: ["auto", "deriv", "biquote", "oanda"],
  usStocks: ["auto", "alpaca", "polygon", "yahoo", "nasdaq"],
  crypto: ["auto", "binance", "binance-us", "coinbase", "kraken"],
  perpetual: ["auto", "binance-futures", "bybit", "blofin"],
};

export const GOLD_PROXIES = [
  { symbol: "YAHOO:GC=F", label: "GC=F · Gold futures" },
  { symbol: "BINANCE:PAXGUSDT", label: "PAXG · Tokenized gold" },
];

export const canChooseSpotMetalFeed = (symbol) => /^(?:FX:XA[UG]USD|XA[UG]\/?USD)$/i.test(symbol);

export function instrumentType(symbol) {
  const [exchange, name = ""] = symbol.split(":");
  if (name.endsWith(".P")) return "perpetual";
  if (/^(PAXG|XAUT)(?:[-/])?(USD|USDT|USDC|EUR)?$/.test(name)) return "tokenized-gold";
  if (((exchange === "FX" || exchange === "OANDA") && /^XA[UG]_?/.test(name)) ||
      (exchange === "DERIV" && /^FRXXA[UG]USD$/.test(name)) ||
      ((exchange === "BIQUOTE" || exchange === "MT5") && /^XA[UG]USD$/.test(name))) return "spot-metal";
  if (exchange === "FX" || (exchange === "OANDA" && /^[A-Z]{3}_[A-Z]{3}$/.test(name)) || (exchange === "MT5" && /^[A-Z]{6}$/.test(name)) || name.endsWith("=X")) return "forex";
  if (exchange === "CME" || name.endsWith("=F")) return "futures";
  if (["BINANCE", "COINBASE", "KRAKEN", "BYBIT", "BLOFIN"].includes(exchange)) return "crypto-spot";
  if (exchange === "CSV") return "import";
  return "other";
}

export const instrumentLabels = {
  perpetual: "Perpetual futures", "tokenized-gold": "Tokenized gold",
  "spot-metal": "Spot metal", forex: "Forex", futures: "Futures",
  "crypto-spot": "Crypto spot", import: "Imported bars", other: "Market data",
};

export function datasetKey(feed) {
  const parts = [feed.type, feed.instrument, feed.venue, feed.id, feed.tf, feed.components ?? null];
  if (feed.extended) parts.push("eth");
  if (feed.clock) parts.push(feed.clock); // MT5: how broker time was converted to UTC
  return JSON.stringify(parts);
}

export function isStockPricePreview(feed) {
  return feed?.id === "nasdaq" && feed.requested?.startsWith("US:") && !!feed.tf && isIntraday(feed.tf);
}

// A partial quote series can remain available without taking over a complete chart.
export function keepFullStockChart(prior, preview) {
  if (!isStockPricePreview(preview.feed) || !prior?.feed || !prior.candles.length ||
      prior.symbol !== preview.symbol || prior.tf !== preview.tf || isStockPricePreview(prior.feed)) return null;
  const latest = preview.candles.at(-1);
  return {
    ...prior, failed: true,
    notes: ["Showing saved candles. Nasdaq is available as a price preview for the latest session."],
    pricePreview: latest && { venue: preview.feed.venue, price: latest.close, time: latest.time },
  };
}

export function mergeCandles(before, incoming, limit = Infinity) {
  const byTime = new Map(before.map((bar) => [bar.time, bar]));
  for (const bar of incoming)
    if (["time", "open", "high", "low", "close"].every((field) => Number.isFinite(bar?.[field])))
      byTime.set(bar.time, bar);
  return [...byTime.values()].sort((a, b) => a.time - b.time).slice(-limit);
}

// Return a complete replacement on a feed transition. Late or failed snapshots
// may report health, but cannot overwrite candles from a newer successful one.
export function reconcileFeed(current, response, limit) {
  const incoming = response.feed;
  if (!incoming || incoming.tf !== response.tf || incoming.requested !== response.symbol) return current;
  const saved = keepFullStockChart(current, response);
  if (saved) return saved;
  if (response.failed && current?.feed && current.candles.length &&
      !(isStockPricePreview(current.feed) && !isStockPricePreview(incoming) && response.candles.length))
    return { ...current, failed: true, notes: response.notes, issue: response.issue, proxies: response.proxies ?? current.proxies,
      pricePreview: response.pricePreview };
  if (isStockPricePreview(incoming)) return { ...response, candles: mergeCandles([], response.candles, limit) };
  const same = current?.feed && datasetKey(current.feed) === datasetKey(incoming);
  if (same && current.verifiedAt > response.verifiedAt) return current;
  return { ...response, candles: mergeCandles(same ? current.candles : [], response.candles, limit) };
}

export function marketClosed(type, now, id = "") {
  if (!["forex", "spot-metal", "futures", "stock"].includes(type)) return false;
  return !marketSession(type, now, id).open;
}

export function feedStatus(feed, last, seconds, { now = Date.now() / 1000, recovering = false, failed = false } = {}) {
  const sessionType = sessionTypeForSymbol(feed.requested || feed.instrument, feed.type);
  const closed = marketClosed(sessionType, now, feed.id);
  if (closed && (!last || now - last <= Math.max(4 * 86400, seconds * 2)))
    return "Market Closed";
  if (failed || (last && now - last > Math.max(seconds * 2, 120) + (feed.delaySeconds || 0))) return "Stale";
  if (recovering || !last) return "Reconnecting";
  return feed.delaySeconds ? "Delayed" : "Live";
}

const formatters = new Map();
export function formatCandleTime(time, zone) {
  if (!time) return "No candles";
  if (!formatters.has(zone))
    formatters.set(zone, new Intl.DateTimeFormat(undefined, {
      timeZone: zone === "local" ? undefined : zone, dateStyle: "medium", timeStyle: "short",
    }));
  return formatters.get(zone).format(new Date(time * 1000));
}
