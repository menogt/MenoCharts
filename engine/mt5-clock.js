// MetaTrader 5 stamps bars and ticks with the broker server's wall clock (often UTC+2 in winter and
// UTC+3 in summer), not with UTC. Bars are stored exactly as the broker sends them, so 4h and daily
// candles keep the broker's own boundaries, and are converted to UTC only on the way out. What is
// known about a broker's clock can therefore improve later without rewriting stored history.
//
// A clock is { base, dst }: the winter offset from UTC in seconds, and which summer time it follows
// ("none", "us" or "eu"). MT5 reports only the current offset. The summer time rule matters for bars
// from the other half of the year, and comes from the bars themselves: forex and metals always open
// the week at the same New York time.

import { parseTf } from "../public/lib/series.js";
import { RULES, clockTag, isSummer, moveTimes, offsetAt, toUtc } from "../public/lib/broker-clock.js";

export * from "../public/lib/broker-clock.js";

const HOUR = 3600, DAY = 86_400, WEEK = 7 * DAY;
const MAX_OFFSET = 14 * HOUR;
const SWITCH_SLACK = 36 * HOUR;
const TICK_SLACK = 120; // seconds a live tick may be old, plus a PC clock that is slightly off
const metaKey = (venue) => `mt5_clock:${venue}`;

function hours(seconds) {
  const m = Math.round(Math.abs(seconds) / 60);
  return `UTC${seconds < 0 ? "-" : "+"}${Math.floor(m / 60)}${m % 60 ? ":" + String(m % 60).padStart(2, "0") : ""}`;
}

export function describeClock(clock) {
  if (!clock) return "";
  if (clock.dst === "none") return clock.base ? hours(clock.base) : "UTC";
  return `${hours(clock.base)}, ${hours(clock.base + HOUR)} in ${clock.dst === "us" ? "US" : "European"} summer time`;
}

// ---------- what is known about each broker ----------

// db -> { clocks: Map(venue -> clock), pending: Map(venue|symbol -> first tick), opens: Map(dataset -> times),
//         refills: Map(symbol -> mark) }
const memory = new WeakMap();
function known(db) {
  if (!memory.has(db)) memory.set(db, { clocks: new Map(), pending: new Map(), opens: new Map(), refills: new Map() });
  return memory.get(db);
}

export function getClock(db, venue) {
  if (!db?.getMeta || !venue) return null;
  const { clocks } = known(db);
  if (!clocks.has(venue)) {
    let clock = null;
    try {
      const saved = JSON.parse(db.getMeta(metaKey(venue)) || "null");
      if (saved && Number.isFinite(saved.base) && Math.abs(saved.base) <= MAX_OFFSET && RULES.includes(saved.dst))
        clock = { base: saved.base, dst: saved.dst };
    } catch { /* unreadable: learn it again */ }
    clocks.set(venue, clock);
  }
  return clocks.get(venue);
}

const CURRENCIES = "USD|EUR|GBP|JPY|CHF|AUD|NZD|CAD|SEK|NOK|DKK|SGD|HKD|CNH|MXN|ZAR|TRY|PLN|HUF|CZK";
const NEW_YORK_WEEK = new RegExp(`^MT5:(?:(?:${CURRENCIES}|XAU|XAG)(?:${CURRENCIES})|GOLD|SILVER)`);

// The broker time of each week's first 1h bar in the last 60 weeks, per forex or metals symbol of this broker.
// They all share one clock, so ENOUGH of them will do. With many symbols attached, history arrives for all of
// them at once: each is looked up once, and again only when it was the one that got new bars (`pushed`).
const ENOUGH = 70;
function weeklyOpens(db, venue, nowSec, pushed) {
  const { opens } = known(db), out = [];
  const rows = db.listFeedsById("mt5-bridge").filter((r) => r.venue === venue && r.tf === "1h" && NEW_YORK_WEEK.test(r.symbol));
  const first = (r) => (pushed ? Number(r.datasetHash === pushed) : db.countCandles(r.datasetHash));
  rows.sort((a, b) => first(b) - first(a));
  let total = 0;
  for (const { datasetHash } of rows) {
    if (datasetHash === pushed || !opens.has(datasetHash))
      opens.set(datasetHash, db.barsAfterGap(datasetHash, { after: nowSec - 60 * WEEK, min: 40 * HOUR, max: 80 * HOUR }));
    const times = opens.get(datasetHash);
    if (times.length) out.push(times);
    if ((total += times.length) >= ENOUGH) break;
  }
  return out;
}

// How many weeks open at this symbol's usual New York time if the broker followed `clock`.
function score(clock, opens) {
  let total = 0;
  for (const list of opens) {
    const seen = new Map();
    for (const t of list) {
      const utc = toUtc(t, "1h", clock);
      const newYork = (((utc - (isSummer("us", utc) ? 4 : 5) * HOUR) % WEEK) + WEEK) % WEEK;
      seen.set(newYork, (seen.get(newYork) || 0) + 1);
    }
    total += Math.max(...seen.values());
  }
  return total;
}

// `known` is the summer time rule to keep unless the weeks speak for another one.
export function inferClock(offset, nowSec, opens = [], known = "") {
  const candidates = RULES.map((dst) => ({ base: offset - (isSummer(dst, nowSec) ? HOUR : 0), dst }));
  const [none, us, eu] = candidates;
  // Without evidence: UTC+2/+3 is nearly always the forex "New York close" clock, UTC+1/+2 is Europe.
  const usual = candidates.find((c) => c.dst === known) || (us.base === 2 * HOUR ? us
    : eu.base === HOUR || (eu.base === 0 && offset === HOUR) ? eu
      : none);
  let best = usual, bestScore = score(usual, opens);
  for (const c of candidates) {
    const s = score(c, opens);
    if (s > bestScore) { best = c; bestScore = s; }
  }
  return best;
}

// Returns { clock, changed, first }. `first` means nothing was known about this broker before.
export function setOffset(db, venue, offset, nowSec = Date.now() / 1000) {
  const prev = getClock(db, venue);
  offset = Math.round(Number(offset) / 900) * 900;
  if (!venue || !db?.setMeta || !Number.isFinite(offset) || Math.abs(offset) > MAX_OFFSET) return { clock: prev, changed: false, first: false };
  // A server may change its clock some hours before or after the rule says, while the market is closed.
  if (prev && [0, -SWITCH_SLACK, SWITCH_SLACK].some((s) => offsetAt(prev, nowSec + s) === offset)) return { clock: prev, changed: false, first: false };
  return store(db, venue, prev, inferClock(offset, nowSec, weeklyOpens(db, venue, nowSec)));
}

function store(db, venue, prev, clock) {
  if (prev && prev.base === clock.base && prev.dst === clock.dst) return { clock: prev, changed: false, first: false };
  db.setMeta(metaKey(venue), JSON.stringify(clock));
  known(db).clocks.set(venue, clock);
  return { clock, changed: true, first: !prev };
}

// New 1h history (of the dataset `pushed`) can settle which summer time a broker follows.
export function refineClock(db, venue, pushed, nowSec = Date.now() / 1000) {
  const prev = getClock(db, venue);
  if (!prev) return { clock: null, changed: false, first: false };
  return store(db, venue, prev, inferClock(offsetAt(prev, nowSec), nowSec, weeklyOpens(db, venue, nowSec, pushed), prev.dst));
}

// MetaTrader works out the offset it reports from this PC's clock and its last contact with the broker, so
// it can be wrong right after starting. Only believe it when it agrees with the times sent along with it.
const REPORT_SLACK = 450; // offsets are multiples of 15 minutes, so this never accepts the next one

export function reportedByTick(db, venue, offset, tickSec, nowSec = Date.now() / 1000) {
  return Math.abs(tickSec - nowSec - offset) <= REPORT_SLACK ? setOffset(db, venue, offset, nowSec) : null;
}

// Bars say less than ticks: no bar can open in the future, and outside market hours the last one is old.
// That is enough for a first offset, but only a short bar that is forming right now can change a known one.
export function reportedByBars(db, venue, offset, lastBarSec, tf, nowSec = Date.now() / 1000) {
  const { seconds } = parseTf(tf);
  if (seconds >= DAY) return null;
  const age = nowSec + offset - lastBarSec;
  if (age < -REPORT_SLACK) return null;
  const live = seconds <= 900 && age <= seconds + REPORT_SLACK;
  return live || !getClock(db, venue) ? setOffset(db, venue, offset, nowSec) : null;
}

// Bridges that don't send `utcOffset` (older EAs, the Python script) still send live ticks, and the
// difference between a live tick's time and now is the offset. One tick isn't enough: the last price
// before a weekend is old, and would look like a wrong offset. Two ticks that move with the clock are.
export function observeTick(db, venue, symbol, tickSec, nowSec = Date.now() / 1000) {
  const nothing = { clock: getClock(db, venue), changed: false, first: false };
  if (!db?.setMeta || !venue) return nothing;
  const { pending } = known(db), key = `${venue}|${symbol}`, raw = tickSec - nowSec;
  if (nothing.clock && Math.abs(raw - offsetAt(nothing.clock, nowSec)) <= TICK_SLACK) {
    pending.delete(key);
    return nothing;
  }
  const offset = Math.round(raw / 1800) * 1800;
  if (Math.abs(raw - offset) > TICK_SLACK || Math.abs(offset) > MAX_OFFSET) {
    pending.delete(key);
    return nothing;
  }
  const first = pending.get(key);
  if (!first || first.offset !== offset || nowSec - first.nowSec > 600) {
    pending.set(key, { offset, tickSec, nowSec });
    return nothing;
  }
  const passed = nowSec - first.nowSec;
  if (passed < 3) return nothing;
  if (Math.abs(tickSec - first.tickSec - passed) > 3) {
    pending.set(key, { offset, tickSec, nowSec });
    return nothing;
  }
  pending.delete(key);
  return setOffset(db, venue, offset, nowSec);
}

// ---------- on the way out ----------

export function publicFeed(feed, clock) {
  // The clock is part of the feed's identity for charts: when it changes, they load their bars again
  // instead of mixing old and new times.
  const tag = clockTag(clock);
  return tag ? { ...feed, clock: tag } : feed;
}

// A mark that changes whenever a bridge sends history again. Charts compare it, so one that missed the news
// while it was connecting still notices that older bars were filled in.
export const refillMark = (db, symbol) => known(db).refills.get(symbol);
export function markRefill(db, symbol) {
  const { refills } = known(db);
  refills.set(symbol, Math.max(Date.now(), (refills.get(symbol) || 0) + 1));
}

export function publicSnapshot(db, snapshot) {
  if (snapshot?.feed?.id !== "mt5-bridge") return snapshot;
  const { feed } = snapshot, clock = getClock(db, feed.venue), history = refillMark(db, feed.requested);
  if (!clock) return { ...snapshot, history };
  return {
    ...snapshot,
    history,
    feed: publicFeed(feed, clock),
    candles: snapshot.candles.map((b) => ({ ...b, time: toUtc(b.time, feed.tf, clock) })),
    clockNote: `Your broker's clock is ${describeClock(clock)}. Candle times are converted from it.`,
  };
}

// Drawings belong to the candles they were made on: when those move to another clock, so do they.
export function moveDrawings(drawings, from, to) {
  return (drawings || []).map((d) => {
    if (!Array.isArray(d?.points)) return d;
    const times = moveTimes(d.points.map((p) => p?.time), from, to);
    return { ...d, points: d.points.map((p, i) => (Number.isFinite(p?.time) ? { ...p, time: times[i] } : p)) };
  });
}
