// Zero-dependency L2 Orderbook / DOM fetcher for free public crypto feeds
// (Binance spot/futures, Bybit linear perpetuals, Coinbase Exchange).

import * as providers from "../lib/providers.js";

export function normalizeOrderbook(symbol, exchange, rawBids, rawAsks, depth = 15) {
  const cap = Math.max(5, Math.min(Number(depth) || 15, 50));
  const parse = (rows, desc) => {
    const clean = (rows || [])
      .map((r) => [Number(r[0]), Number(r[1])])
      .filter(([p, s]) => Number.isFinite(p) && p > 0 && Number.isFinite(s) && s > 0)
      .sort((a, b) => (desc ? b[0] - a[0] : a[0] - b[0]))
      .slice(0, cap);
    let cum = 0;
    return clean.map(([price, size]) => {
      cum += size;
      return { price, size, total: cum };
    });
  };

  const bids = parse(rawBids, true);
  const asks = parse(rawAsks, false);
  const bestBid = bids[0]?.price ?? null;
  const bestAsk = asks[0]?.price ?? null;
  const mid = bestBid != null && bestAsk != null ? (bestBid + bestAsk) / 2 : null;
  const spread = bestBid != null && bestAsk != null ? Math.max(0, bestAsk - bestBid) : null;
  const spreadBps = spread != null && mid ? (spread / mid) * 10000 : null;
  const bidTotal = bids.at(-1)?.total || 0;
  const askTotal = asks.at(-1)?.total || 0;
  const imbalancePct = bidTotal + askTotal > 0 ? ((bidTotal - askTotal) / (bidTotal + askTotal)) * 100 : 0;

  return {
    supported: true,
    symbol,
    exchange,
    bids,
    asks,
    bestBid,
    bestAsk,
    mid,
    spread,
    spreadBps,
    bidTotal,
    askTotal,
    imbalancePct,
    updatedAt: new Date().toISOString(),
  };
}

export async function getOrderbook(rawSymbol, depth = 15) {
  const sym = await providers.resolve(rawSymbol);
  const cap = Math.max(5, Math.min(Number(depth) || 15, 50));

  if (process.env.QT_OFFLINE === "1") {
    if (["BINANCE", "BYBIT", "COINBASE"].includes(sym.exchange)) {
      const bids = Array.from({ length: cap }, (_, i) => [60000 - i * 5, 1.5 + i * 0.25]);
      const asks = Array.from({ length: cap }, (_, i) => [60005 + i * 5, 1.2 + i * 0.2]);
      return normalizeOrderbook(sym.id, sym.exchange, bids, asks, cap);
    }
    return {
      supported: false,
      symbol: sym.id,
      reason: "Public L2 orderbooks are available for crypto exchanges (Binance, Bybit, Coinbase).",
    };
  }

  const t = sym.ticker;
  if (sym.exchange === "BINANCE" && t.endsWith(".P")) {
    const pair = t.slice(0, -2);
    const j = await providers.getJson(
      `https://fapi.binance.com/fapi/v1/depth?symbol=${encodeURIComponent(pair)}&limit=20`,
    );
    return normalizeOrderbook(sym.id, "Binance futures", j.bids, j.asks, cap);
  }
  if (sym.exchange === "BINANCE") {
    let j;
    try {
      j = await providers.getJson(
        `https://data-api.binance.vision/api/v3/depth?symbol=${encodeURIComponent(t)}&limit=20`,
      );
    } catch {
      j = await providers.getJson(
        `https://api.binance.com/api/v3/depth?symbol=${encodeURIComponent(t)}&limit=20`,
      );
    }
    return normalizeOrderbook(sym.id, "Binance", j.bids, j.asks, cap);
  }
  if (sym.exchange === "BYBIT" && t.endsWith(".P")) {
    const pair = t.slice(0, -2);
    const j = await providers.getJson(
      `https://api.bybit.com/v5/market/orderbook?category=linear&symbol=${encodeURIComponent(pair)}&limit=25`,
    );
    return normalizeOrderbook(sym.id, "Bybit", j?.result?.b, j?.result?.a, cap);
  }
  if (sym.exchange === "COINBASE") {
    const j = await providers.getJson(
      `https://api.exchange.coinbase.com/products/${encodeURIComponent(t)}/book?level=2`,
    );
    return normalizeOrderbook(sym.id, "Coinbase", j.bids, j.asks, cap);
  }

  return {
    supported: false,
    symbol: sym.id,
    reason: "Public L2 orderbooks are available for crypto exchanges (Binance, Bybit, Coinbase).",
  };
}
