// Meno Engine provider registry: wraps market-data adapters with explicit
// capability and limit metadata for /api/v1/providers and stream negotiation.

import * as providers from "../lib/providers.js";
import * as feeds from "../lib/feeds.js";

const CAPABILITIES = {
  binance: { stream: true, volume: "exchange", historyWindow: "deep (paginated)" },
  "binance-us": { stream: false, volume: "exchange", historyWindow: "deep (paginated)" },
  coinbase: { stream: false, volume: "exchange", historyWindow: "deep (paginated)" },
  kraken: { stream: false, volume: "exchange", historyWindow: "last 720 bars" },
  "binance-futures": { stream: true, volume: "exchange", historyWindow: "deep (paginated)" },
  bybit: { stream: false, volume: "exchange", historyWindow: "deep (paginated)" },
  blofin: { stream: false, volume: "exchange", historyWindow: "deep (paginated)" },
  yahoo: { stream: false, volume: "exchange", historyWindow: "intraday 7d-730d, daily 20y" },
  nasdaq: { stream: false, volume: "exchange", historyWindow: "10y daily; intraday latest session preview" },
  oanda: { stream: false, volume: "tick", historyWindow: "up to 5,000 bars" },
  deriv: { stream: true, volume: "none", historyWindow: "deep intraday (~1y daily)" },
  biquote: { stream: true, volume: "tick", historyWindow: "rolling 169-500 bars + local SQLite archive" },
  alpaca: { stream: false, volume: "exchange", historyWindow: "since 2016 (IEX/SIP)" },
  polygon: { stream: false, volume: "exchange", historyWindow: "plan dependent" },
};

export function listProviders() {
  const base = providers.dataSources();
  return {
    ...base,
    providers: base.providers.map((p) => ({
      ...p,
      capabilities: CAPABILITIES[p.id] || { stream: false, volume: "unknown", historyWindow: "varies" },
    })),
  };
}

export function updateRouting({ routing, oanda } = {}) {
  if (routing && typeof routing === "object") feeds.saveRouting(routing);
  if (oanda && typeof oanda === "object") {
    feeds.saveOanda(oanda.token, oanda.account);
    providers.resetSourceCheck("oanda");
  }
  return listProviders();
}

export async function testProvider(id) {
  return providers.testDataSource(id);
}
