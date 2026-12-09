// Position sizing, pip/point conversion, locked R:R, and R-multiple math
// tailored for XAU/USD (spot gold), Forex pairs, crypto, and equities.

const FX_CCY = new Set(["USD", "EUR", "GBP", "JPY", "AUD", "NZD", "CAD", "CHF"]);

function bareSymbol(symbol) {
  return String(symbol || "")
    .toUpperCase()
    .replace(/^[^:]+:/, "")
    .replace(/[^A-Z0-9]/g, "");
}

export function inferInstrumentSpec(symbol, price = 1) {
  const bare = bareSymbol(symbol);
  if (bare.startsWith("XAU") || bare === "GOLD" || bare === "GCF") {
    return {
      assetClass: "metal",
      contractSize: 100, // 1 standard lot = 100 troy oz
      pipSize: 0.1,      // 1 gold pip = $0.10 ($10/lot)
      pipLabel: "pips",
      unitLabel: "lots",
      lotDecimals: 2,
      quoteToUsd: 1,
    };
  }
  if (bare.startsWith("XAG") || bare === "SILVER") {
    return {
      assetClass: "metal",
      contractSize: 5000,
      pipSize: 0.01,
      pipLabel: "pips",
      unitLabel: "lots",
      lotDecimals: 2,
      quoteToUsd: 1,
    };
  }
  if (bare.length === 6 && FX_CCY.has(bare.slice(0, 3)) && FX_CCY.has(bare.slice(3))) {
    const base = bare.slice(0, 3);
    const quote = bare.slice(3);
    const isJpy = quote === "JPY";
    const pipSize = isJpy ? 0.01 : 0.0001;
    // Approximate USD value per 1 unit of quote currency:
    // - XXXUSD: 1 quote unit = $1
    // - USDXXX: 1 quote unit = 1 / price USD
    // - Crosses: approximate via price if JPY (~1/150) else ~1
    let quoteToUsd = 1;
    if (quote === "USD") quoteToUsd = 1;
    else if (base === "USD" && price > 0) quoteToUsd = 1 / price;
    else if (isJpy) quoteToUsd = 1 / 150;
    return {
      assetClass: "forex",
      contractSize: 100000,
      pipSize,
      pipLabel: "pips",
      unitLabel: "lots",
      lotDecimals: 2,
      quoteToUsd,
    };
  }
  const p = Math.abs(Number(price) || 1);
  const pipSize = p >= 100 ? 1 : p >= 1 ? 0.01 : 0.0001;
  return {
    assetClass: "unit",
    contractSize: 1,
    pipSize,
    pipLabel: "pts",
    unitLabel: "units",
    lotDecimals: p >= 100 ? 4 : 2,
    quoteToUsd: 1,
  };
}

export function enforceLockedRr({ side = "long", entry, stop, rr = 2 }) {
  const dir = side === "short" ? -1 : 1;
  const dist = Math.abs(entry - stop);
  const safeRr = Math.max(0.1, Number(rr) || 2);
  return entry + dir * dist * safeRr;
}

export function computePositionMetrics({
  symbol = "",
  side = "long",
  entry,
  stop,
  target,
  accountBalance = 10000,
  riskPct = 1,
  spreadPips = 0,
}) {
  const dir = side === "short" ? -1 : 1;
  const spec = inferInstrumentSpec(symbol, entry);
  const stopDist = Math.abs(entry - stop);
  const targetDist = Math.abs(target - entry);
  const spreadPrice = Math.max(0, Number(spreadPips) || 0) * spec.pipSize;
  const effectiveStop = Math.max(stopDist + spreadPrice, 1e-12);
  const effectiveReward = Math.max(0, targetDist - spreadPrice);
  const rr = stopDist > 0 ? effectiveReward / effectiveStop : 0;
  const rawRr = stopDist > 0 ? targetDist / stopDist : 0;

  const balance = Math.max(0, Number(accountBalance) || 0);
  const pct = Math.max(0, Number(riskPct) || 0);
  const riskAmount = balance * (pct / 100);
  const valuePerUnitMove = spec.contractSize * spec.quoteToUsd;
  const size = riskAmount > 0 && effectiveStop > 0 && valuePerUnitMove > 0
    ? riskAmount / (effectiveStop * valuePerUnitMove)
    : 0;
  const rewardAmount = size * effectiveReward * valuePerUnitMove;

  const stopPips = stopDist / spec.pipSize;
  const targetPips = targetDist / spec.pipSize;
  const stopPct = entry ? (stopDist / entry) * 100 : 0;
  const targetPct = entry ? (targetDist / entry) * 100 : 0;

  const rLevels = [];
  if (stopDist > 0) {
    const maxR = Math.min(10, Math.floor(rawRr + 1e-9));
    for (let r = 1; r <= maxR; r++) {
      rLevels.push({ r, price: entry + dir * stopDist * r });
    }
  }

  return {
    spec,
    side,
    entry,
    stop,
    target,
    stopDist,
    targetDist,
    spreadPrice,
    rr,
    rawRr,
    stopPips,
    targetPips,
    stopPct,
    targetPct,
    riskAmount,
    rewardAmount,
    size,
    rLevels,
  };
}

export function formatPositionSize(metrics) {
  if (!metrics || !Number.isFinite(metrics.size) || metrics.size <= 0) return "";
  const { size, spec } = metrics;
  const rounded = spec.unitLabel === "lots"
    ? size.toFixed(2)
    : size >= 100 ? size.toFixed(1) : size.toFixed(spec.lotDecimals);
  return `${rounded} ${spec.unitLabel}`;
}
