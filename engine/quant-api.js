// Quantitative strategy optimization (parameter grid sweep) and multi-symbol
// equal-weighted portfolio backtesting for Meno Engine (/api/v1/backtest/*).

import { backtest } from "../public/lib/backtest.js";

function expandAxis(axis) {
  if (!axis || typeof axis !== "object") throw new Error("Each grid axis must be an object.");
  const indicator = String(axis.indicator || "").trim();
  const param = String(axis.param || "").trim();
  if (!indicator || !param) throw new Error("Grid axis requires `indicator` and `param`.");
  let values;
  if (Array.isArray(axis.values) && axis.values.length) {
    values = axis.values.map(Number).filter(Number.isFinite);
  } else if (Number.isFinite(axis.start) && Number.isFinite(axis.end) && Number.isFinite(axis.step) && axis.step > 0) {
    values = [];
    for (let v = axis.start; v <= axis.end + 1e-9 && values.length < 50; v += axis.step) {
      values.push(Math.round(v * 1e6) / 1e6);
    }
  } else {
    throw new Error("Grid axis needs `values: [...]` or `{ start, end, step }`.");
  }
  if (!values.length) throw new Error(`Grid axis ${indicator}.${param} has no valid numeric values.`);
  return { indicator, param, values };
}

export function optimizeStrategy(bars, strategy, grid, { sortBy = "sharpe", maxRuns = 64 } = {}) {
  if (!Array.isArray(bars) || bars.length < 5) {
    throw Object.assign(new Error("Need at least 5 bars to optimize."), { status: 422 });
  }
  if (!Array.isArray(grid) || grid.length < 1 || grid.length > 2) {
    throw Object.assign(new Error("Provide 1 or 2 parameter axes in `grid`."), { status: 400 });
  }
  const axes = grid.map(expandAxis);
  const cap = Math.max(1, Math.min(Number(maxRuns) || 64, 144));

  const combos = [];
  if (axes.length === 1) {
    for (const v0 of axes[0].values) {
      combos.push([{ ...axes[0], value: v0 }]);
      if (combos.length >= cap) break;
    }
  } else {
    outer: for (const v0 of axes[0].values) {
      for (const v1 of axes[1].values) {
        combos.push([{ ...axes[0], value: v0 }, { ...axes[1], value: v1 }]);
        if (combos.length >= cap) break outer;
      }
    }
  }

  const results = [];
  for (const combo of combos) {
    const candidate = structuredClone(strategy);
    candidate.indicators ||= {};
    const params = {};
    for (const { indicator, param, value } of combo) {
      if (!candidate.indicators[indicator]) {
        throw Object.assign(new Error(`Strategy has no indicator "${indicator}".`), { status: 400 });
      }
      candidate.indicators[indicator].params = {
        ...(candidate.indicators[indicator].params || {}),
        [param]: value,
      };
      params[`${indicator}.${param}`] = value;
    }
    const r = backtest(bars, candidate);
    results.push({ params, stats: r.stats });
  }

  const metricOf = (s) => {
    const v = Number(s?.[sortBy]);
    return Number.isFinite(v) ? v : -Infinity;
  };
  results.sort((a, b) =>
    sortBy === "maxDrawdownPct"
      ? (a.stats.maxDrawdownPct ?? Infinity) - (b.stats.maxDrawdownPct ?? Infinity)
      : metricOf(b.stats) - metricOf(a.stats),
  );

  return {
    totalRuns: results.length,
    sortBy,
    axes: axes.map(({ indicator, param, values }) => ({ indicator, param, values })),
    best: results[0] || null,
    results,
  };
}

export function portfolioBacktest(seriesList, strategy) {
  if (!Array.isArray(seriesList) || !seriesList.length) {
    throw Object.assign(new Error("Provide at least one symbol series."), { status: 400 });
  }
  const initial = Number(strategy?.initialCapital) || 10000;
  const perSymbolCap = initial / seriesList.length;

  const perSymbol = [];
  const allTimes = new Set();
  const eqMaps = [];
  let totalTrades = 0;
  let totalWins = 0;

  for (const { symbol, bars } of seriesList) {
    if (!Array.isArray(bars) || bars.length < 2) continue;
    const r = backtest(bars, { ...strategy, initialCapital: perSymbolCap });
    perSymbol.push({ symbol, bars: bars.length, stats: r.stats });
    totalTrades += r.stats.trades || 0;
    totalWins += r.trades.filter((t) => t.pnl > 0).length;
    const map = new Map();
    for (const pt of r.equity || []) {
      map.set(pt.time, pt.value);
      allTimes.add(pt.time);
    }
    eqMaps.push(map);
  }

  if (!perSymbol.length) {
    throw Object.assign(new Error("No symbols had enough bars to backtest."), { status: 422 });
  }

  const sortedTimes = [...allTimes].sort((a, b) => a - b);
  const lastVal = new Array(eqMaps.length).fill(perSymbolCap);
  const equity = [];
  let peak = initial;
  let maxDdPct = 0;
  const returns = [];

  for (const t of sortedTimes) {
    let sum = 0;
    for (let i = 0; i < eqMaps.length; i++) {
      if (eqMaps[i].has(t)) lastVal[i] = eqMaps[i].get(t);
      sum += lastVal[i];
    }
    if (equity.length) {
      const prev = equity.at(-1).value;
      if (prev > 0) returns.push((sum - prev) / prev);
    }
    if (sum > peak) peak = sum;
    if (peak > 0) maxDdPct = Math.max(maxDdPct, ((peak - sum) / peak) * 100);
    equity.push({ time: t, value: Math.round(sum * 100) / 100 });
  }

  const finalEq = equity.at(-1)?.value ?? initial;
  const netProfit = finalEq - initial;
  const netProfitPct = (netProfit / initial) * 100;
  const mean = returns.length ? returns.reduce((a, b) => a + b, 0) / returns.length : 0;
  const variance = returns.length > 1
    ? returns.reduce((a, b) => a + (b - mean) ** 2, 0) / (returns.length - 1)
    : 0;
  const sharpe = variance > 0 ? (mean / Math.sqrt(variance)) * Math.sqrt(252) : 0;

  return {
    symbols: perSymbol.length,
    initialCapital: initial,
    stats: {
      netProfit: Math.round(netProfit * 100) / 100,
      netProfitPct: Math.round(netProfitPct * 100) / 100,
      maxDrawdownPct: Math.round(maxDdPct * 100) / 100,
      trades: totalTrades,
      winRatePct: totalTrades ? Math.round((totalWins / totalTrades) * 10000) / 100 : 0,
      sharpe: Math.round(sharpe * 100) / 100,
      finalEquity: finalEq,
    },
    perSymbol,
    equity,
  };
}
