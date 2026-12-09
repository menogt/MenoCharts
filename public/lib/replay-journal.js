// FXReplay-grade Bar Replay helpers:
// - Quick session jumps (Asia 00:00 UTC, London 08:00 UTC, New York 13:00 UTC)
// - Persistent Replay Trading Sessions (market/limit/stop orders, SL/TP, break-even)
// - Session performance breakdown & Prop-Firm Challenge Drawdown Tracker

import { computePositionMetrics } from "./position-math.js";

export const REPLAY_SESSIONS_UTC = {
  asia: { label: "Asia", hourUtc: 0 },
  london: { label: "London", hourUtc: 8 },
  ny: { label: "New York", hourUtc: 13 },
};

export function classifySessionUtc(utcSec) {
  const h = new Date(utcSec * 1000).getUTCHours();
  if (h >= 0 && h < 8) return "Asia";
  if (h >= 8 && h < 13) return "London";
  if (h >= 13 && h < 21) return "New York";
  return "Off-hours";
}

/**
 * Find the next bar index after `currentIndex` whose UTC timestamp crosses into or lands on
 * the requested trading session open ("asia" | "london" | "ny").
 */
export function findNextSessionBar(bars, currentIndex, sessionId) {
  const def = REPLAY_SESSIONS_UTC[sessionId];
  if (!def || !Array.isArray(bars) || bars.length < 2) return -1;
  const start = Math.max(0, Math.min(bars.length - 1, currentIndex));
  const targetH = def.hourUtc;
  for (let i = start + 1; i < bars.length; i++) {
    const prev = bars[i - 1].time;
    const cur = bars[i].time;
    const curDate = new Date(cur * 1000);
    const prevDate = new Date(prev * 1000);
    const curDayStart = Date.UTC(curDate.getUTCFullYear(), curDate.getUTCMonth(), curDate.getUTCDate()) / 1000;
    const targetTs = curDayStart + targetH * 3600;
    if (prev < targetTs && cur >= targetTs) return i;
    // Also handle multi-hour jumps across midnight where prev day's session wasn't crossed yet
    const prevDayStart = Date.UTC(prevDate.getUTCFullYear(), prevDate.getUTCMonth(), prevDate.getUTCDate()) / 1000;
    if (curDayStart > prevDayStart) {
      const prevTarget = prevDayStart + targetH * 3600;
      if (prev < prevTarget && cur >= prevTarget) return i;
    }
  }
  return -1;
}

export function createReplaySession({
  id = `rs-${Date.now().toString(36)}`,
  name = "XAUUSD Session",
  symbol = "FX:XAUUSD",
  tf = "15m",
  startingBalance = 100000,
  defaultRiskPct = 1,
  dailyLossLimitPct = 5,
  maxDrawdownPct = 10,
  profitTargetPct = 8,
} = {}) {
  return {
    id,
    name,
    symbol,
    tf,
    createdAt: new Date().toISOString(),
    startingBalance: Number(startingBalance) || 100000,
    balance: Number(startingBalance) || 100000,
    peakEquity: Number(startingBalance) || 100000,
    defaultRiskPct: Number(defaultRiskPct) || 1,
    rules: {
      dailyLossLimitPct: Number(dailyLossLimitPct) || 5,
      maxDrawdownPct: Number(maxDrawdownPct) || 10,
      profitTargetPct: Number(profitTargetPct) || 8,
    },
    dayKey: null,
    dayStartBalance: Number(startingBalance) || 100000,
    worstDailyLossPct: 0,
    maxDrawdownReachedPct: 0,
    breachedRule: null,
    passed: false,
    positions: [], // { id, side, orderType, status:'open'|'pending', symbol, entry, sl, tp, size, unitLabel, riskAmount, openTime, session, note }
    trades: [],    // closed trades
  };
}

function dayKeyUtc(utcSec) {
  return new Date(utcSec * 1000).toISOString().slice(0, 10);
}

export function tradePnl(pos, exitPrice) {
  const dir = pos.side === "short" ? -1 : 1;
  const spec = computePositionMetrics({
    symbol: pos.symbol,
    side: pos.side,
    entry: pos.entry,
    stop: pos.sl || pos.entry,
    target: pos.tp || pos.entry,
  }).spec;
  const valuePerUnitMove = spec.contractSize * spec.quoteToUsd;
  return dir * (exitPrice - pos.entry) * pos.size * valuePerUnitMove;
}

export function openReplayPosition(session, {
  symbol,
  side = "long",
  orderType = "market",
  entry,
  sl,
  tp,
  riskPct,
  time,
  note = "",
}) {
  const pct = Number(riskPct) || session.defaultRiskPct || 1;
  const metrics = computePositionMetrics({
    symbol: symbol || session.symbol,
    side,
    entry,
    stop: sl,
    target: tp,
    accountBalance: session.balance,
    riskPct: pct,
  });
  const pos = {
    id: `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    symbol: symbol || session.symbol,
    side,
    orderType,
    status: orderType === "market" ? "open" : "pending",
    entry: Number(entry),
    sl: Number.isFinite(Number(sl)) && Number(sl) > 0 ? Number(sl) : null,
    tp: Number.isFinite(Number(tp)) && Number(tp) > 0 ? Number(tp) : null,
    size: Number(metrics.size.toFixed(metrics.spec.unitLabel === "lots" ? 2 : 4)) || 0.01,
    unitLabel: metrics.spec.unitLabel,
    riskAmount: metrics.riskAmount || (session.balance * pct) / 100,
    openTime: time || Math.floor(Date.now() / 1000),
    session: classifySessionUtc(time || Math.floor(Date.now() / 1000)),
    note: String(note || "").trim(),
  };
  session.positions.push(pos);
  return pos;
}

export function closeReplayPosition(session, posId, exitPrice, exitTime, reason = "manual") {
  const idx = session.positions.findIndex((p) => p.id === posId);
  if (idx < 0) return null;
  const pos = session.positions[idx];
  session.positions.splice(idx, 1);
  if (pos.status === "pending") return null;
  const balanceBefore = session.balance;
  const pnl = tradePnl(pos, exitPrice);
  const rMultiple = pos.riskAmount > 0 ? pnl / pos.riskAmount : 0;
  session.balance += pnl;
  const trade = {
    ...pos,
    status: "closed",
    exitPrice: Number(exitPrice),
    exitTime: exitTime || pos.openTime,
    reason,
    pnl,
    rMultiple,
    balanceAfter: session.balance,
  };
  session.trades.push(trade);
  updatePropFirmMetrics(session, exitTime || pos.openTime, exitPrice, balanceBefore);
  return trade;
}

export function movePositionToBreakeven(session, posId) {
  const pos = session.positions.find((p) => p.id === posId && p.status === "open");
  if (!pos) return false;
  pos.sl = pos.entry;
  return true;
}

export function cancelPendingPosition(session, posId) {
  const before = session.positions.length;
  session.positions = session.positions.filter((p) => !(p.id === posId && p.status === "pending"));
  return session.positions.length !== before;
}

export function updatePropFirmMetrics(session, barTime, markPrice, dayStartFallback = null) {
  const dk = dayKeyUtc(barTime);
  if (session.dayKey !== dk) {
    const prevKey = session.dayKey;
    session.dayKey = dk;
    session.dayStartBalance = prevKey == null
      ? (dayStartFallback ?? session.startingBalance)
      : (dayStartFallback ?? session.balance);
  }
  const floating = session.positions
    .filter((p) => p.status === "open")
    .reduce((sum, p) => sum + tradePnl(p, markPrice), 0);
  const equity = session.balance + floating;
  if (equity > session.peakEquity) session.peakEquity = equity;

  const ddPct = session.startingBalance > 0
    ? Math.max(0, ((session.peakEquity - equity) / session.startingBalance) * 100)
    : 0;
  if (ddPct > session.maxDrawdownReachedPct) session.maxDrawdownReachedPct = ddPct;

  const dailyLossPct = session.dayStartBalance > 0
    ? Math.max(0, ((session.dayStartBalance - equity) / session.dayStartBalance) * 100)
    : 0;
  if (dailyLossPct > session.worstDailyLossPct) session.worstDailyLossPct = dailyLossPct;

  const gainPct = session.startingBalance > 0
    ? ((session.balance - session.startingBalance) / session.startingBalance) * 100
    : 0;

  if (!session.breachedRule) {
    if (dailyLossPct >= session.rules.dailyLossLimitPct) {
      session.breachedRule = `Daily loss limit (${session.rules.dailyLossLimitPct}%)`;
    } else if (ddPct >= session.rules.maxDrawdownPct) {
      session.breachedRule = `Max drawdown (${session.rules.maxDrawdownPct}%)`;
    } else if (gainPct >= session.rules.profitTargetPct) {
      session.passed = true;
    }
  }
  return { equity, floating, ddPct, dailyLossPct, gainPct };
}

/**
 * Evaluate pending order fills and SL/TP exits on a newly revealed replay bar.
 * Conservative rule: if both SL and TP sit inside the same bar range, SL triggers first.
 */
export function evaluateReplayBar(session, bar, symbol) {
  if (!session || !bar) return [];
  const events = [];
  const list = [...session.positions];
  for (const pos of list) {
    if (symbol && pos.symbol && pos.symbol !== symbol) continue;
    if (pos.status === "pending") {
      const triggered = pos.orderType === "limit"
        ? (pos.side === "long" ? bar.low <= pos.entry : bar.high >= pos.entry)
        : (pos.side === "long" ? bar.high >= pos.entry : bar.low <= pos.entry);
      if (triggered) {
        pos.status = "open";
        pos.openTime = bar.time;
        pos.session = classifySessionUtc(bar.time);
        events.push({ type: "filled", pos });
      }
      continue;
    }
    if (pos.status === "open") {
      const slHit = pos.sl != null && (pos.side === "long" ? bar.low <= pos.sl : bar.high >= pos.sl);
      const tpHit = pos.tp != null && (pos.side === "long" ? bar.high >= pos.tp : bar.low <= pos.tp);
      if (slHit) {
        const closed = closeReplayPosition(session, pos.id, pos.sl, bar.time, "SL");
        if (closed) events.push({ type: "closed", trade: closed });
      } else if (tpHit) {
        const closed = closeReplayPosition(session, pos.id, pos.tp, bar.time, "TP");
        if (closed) events.push({ type: "closed", trade: closed });
      }
    }
  }
  updatePropFirmMetrics(session, bar.time, bar.close);
  return events;
}

export function replayStats(session) {
  const trades = session?.trades || [];
  const total = trades.length;
  const wins = trades.filter((t) => t.pnl > 0);
  const losses = trades.filter((t) => t.pnl < 0);
  const grossWin = wins.reduce((s, t) => s + t.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnl, 0));
  const netPnl = trades.reduce((s, t) => s + t.pnl, 0);
  const netPct = session.startingBalance > 0 ? (netPnl / session.startingBalance) * 100 : 0;
  const winRate = total ? (wins.length / total) * 100 : 0;
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0;
  const expectancyR = total ? trades.reduce((s, t) => s + (t.rMultiple || 0), 0) / total : 0;

  const bySession = {};
  for (const name of ["Asia", "London", "New York", "Off-hours"]) {
    const sub = trades.filter((t) => t.session === name);
    const w = sub.filter((t) => t.pnl > 0).length;
    bySession[name] = {
      trades: sub.length,
      winRate: sub.length ? (w / sub.length) * 100 : 0,
      pnl: sub.reduce((s, t) => s + t.pnl, 0),
    };
  }

  const propStatus = session.breachedRule
    ? "BREACHED"
    : session.passed
      ? "PASSED"
      : "ACTIVE";

  return {
    total,
    wins: wins.length,
    losses: losses.length,
    winRate,
    profitFactor,
    expectancyR,
    netPnl,
    netPct,
    maxDrawdownPct: session.maxDrawdownReachedPct || 0,
    worstDailyLossPct: session.worstDailyLossPct || 0,
    propStatus,
    breachedRule: session.breachedRule,
    bySession,
  };
}
