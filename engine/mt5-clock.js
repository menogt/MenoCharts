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

const HOUR = 3600, DAY = 86_400, WEEK = 7 * DAY;
const MAX_OFFSET = 14 * HOUR;
const TICK_SLACK = 120; // seconds a live tick may be old, plus a PC clock that is slightly off
const RULES = ["none", "us", "eu"];
const metaKey = (venue) => `mt5_clock:${venue}`;

// The nth Sunday of a month (0-11) at 00:00 UTC, or the last one with nth = -1.
function sunday(year, month, nth) {
  if (nth < 0) {
    const last = new Date(Date.UTC(year, month + 1, 0));
    return last.getTime() / 1000 - last.getUTCDay() * DAY;
  }
  const first = new Date(Date.UTC(year, month, 1));
  return first.getTime() / 1000 + (((7 - first.getUTCDay()) % 7) + (nth - 1) * 7) * DAY;
}

const summerCache = new Map();
export function isSummer(rule, utc) {
  if (rule !== "us" && rule !== "eu") return false;
  const year = new Date(utc * 1000).getUTCFullYear(), key = rule + year;
  if (!summerCache.has(key)) summerCache.set(key, rule === "us"
    ? [sunday(year, 2, 2) + 7 * HOUR, sunday(year, 10, 1) + 6 * HOUR]
    : [sunday(year, 2, -1) + HOUR, sunday(year, 9, -1) + HOUR]);
  const [from, to] = summerCache.get(key);
  return utc >= from && utc < to;
}

export const offsetAt = (clock, utc) => clock.base + (isSummer(clock.dst, utc) ? HOUR : 0);

// Daily and longer bars are labelled with the broker's trading day, like every other daily feed here.
const keepsDate = (tf) => parseTf(tf).seconds >= DAY;

export function toUtc(time, tf, clock) {
  if (!clock || keepsDate(tf)) return time;
  const summer = time - clock.base - HOUR;
  return isSummer(clock.dst, summer) ? summer : time - clock.base;
}

export function toBroker(utc, tf, clock) {
  return !clock || keepsDate(tf) ? utc : utc + offsetAt(clock, utc);
}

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

const memory = new WeakMap(); // db -> { clocks: Map(venue -> clock), pending: Map(venue|symbol -> first tick) }
function known(db) {
  if (!memory.has(db)) memory.set(db, { clocks: new Map(), pending: new Map() });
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

// The broker time of each week's first 1h bar, per forex or metals symbol of this broker. They all share
// one clock, so two symbols with a good part of a year are enough.
function weeklyOpens(db, venue) {
  const out = [];
  let long = 0;
  for (const row of db.listFeedsById("mt5-bridge")) {
    if (row.venue !== venue || row.tf !== "1h" || !NEW_YORK_WEEK.test(row.symbol)) continue;
    const bars = db.readCandles(row.datasetHash, { limit: 7000 }), opens = [];
    for (let i = 1; i < bars.length; i++) {
      const gap = bars[i].time - bars[i - 1].time;
      if (gap >= 40 * HOUR && gap <= 80 * HOUR) opens.push(bars[i].time);
    }
    if (opens.length) out.push(opens);
    if (opens.length >= 35 && ++long === 2) break;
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

export function inferClock(offset, nowSec, opens = []) {
  const candidates = RULES.map((dst) => ({ base: offset - (isSummer(dst, nowSec) ? HOUR : 0), dst }));
  const [none, us, eu] = candidates;
  // Without evidence: UTC+2/+3 is nearly always the forex "New York close" clock, UTC+1/+2 is Europe.
  const usual = us.base === 2 * HOUR ? us
    : eu.base === HOUR || (eu.base === 0 && offset === HOUR) ? eu
      : none;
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
  if (prev && offsetAt(prev, nowSec) === offset) return { clock: prev, changed: false, first: false };
  return store(db, venue, prev, inferClock(offset, nowSec, weeklyOpens(db, venue)));
}

function store(db, venue, prev, clock) {
  if (prev && prev.base === clock.base && prev.dst === clock.dst) return { clock: prev, changed: false, first: false };
  db.setMeta(metaKey(venue), JSON.stringify(clock));
  known(db).clocks.set(venue, clock);
  return { clock, changed: true, first: !prev };
}

// New 1h history can settle which summer time a broker follows.
export function refineClock(db, venue, nowSec = Date.now() / 1000) {
  const prev = getClock(db, venue);
  if (!prev) return { clock: null, changed: false, first: false };
  return store(db, venue, prev, inferClock(offsetAt(prev, nowSec), nowSec, weeklyOpens(db, venue)));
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
  return clock && (clock.base || clock.dst !== "none") ? { ...feed, clock: `${clock.base / 60}${clock.dst}` } : feed;
}

export function publicSnapshot(db, snapshot) {
  if (snapshot?.feed?.id !== "mt5-bridge") return snapshot;
  const { feed } = snapshot, clock = getClock(db, feed.venue);
  if (!clock) return snapshot;
  return {
    ...snapshot,
    feed: publicFeed(feed, clock),
    candles: snapshot.candles.map((b) => ({ ...b, time: toUtc(b.time, feed.tf, clock) })),
    clockNote: `Your broker's clock is ${describeClock(clock)}. Candle times are converted from it.`,
  };
}

// Drawings made while a broker's clock was unknown sit on broker time. Move them with their candles.
// Drawings whose points all fall on midnight come from daily charts, where dates stay as they are.
export function convertDrawings(drawings, clock) {
  return (drawings || []).map((d) => {
    if (!Array.isArray(d?.points) || d.points.every((p) => !Number.isFinite(p?.time) || p.time % DAY === 0)) return d;
    return { ...d, points: d.points.map((p) => (Number.isFinite(p?.time) ? { ...p, time: toUtc(p.time, "1h", clock) } : p)) };
  });
}
