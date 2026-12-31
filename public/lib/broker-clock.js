// A broker's clock is { base, dst }: its winter offset from UTC in seconds, and which summer time it follows
// ("none", "us" or "eu"). MT5 candles are stored in that time and shown in UTC. See engine/mt5-clock.js.

import { parseTf } from "./series.js";

const HOUR = 3600, DAY = 86_400;
export const RULES = ["none", "us", "eu"];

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

// The clock as it travels with a feed, for example "120us". Plain UTC needs none.
export const clockTag = (clock) => (clock && (clock.base || clock.dst !== "none") ? `${clock.base / 60}${clock.dst}` : undefined);
export function parseClockTag(tag) {
  const m = /^(-?\d+)(none|us|eu)$/.exec(tag || "");
  return m ? { base: Number(m[1]) * 60, dst: m[2] } : null;
}

// Move times from one clock's candles to another's. `from` null means the times are still the broker's.
// Times that are all midnights come from daily charts, where dates stay as they are.
export function moveTimes(times, from, to) {
  if (times.every((t) => !Number.isFinite(t) || t % DAY === 0)) return times;
  return times.map((t) => (Number.isFinite(t) ? toUtc(from ? toBroker(t, "1h", from) : t, "1h", to) : t));
}

// Daily and longer MT5 bars carry the broker's date, while shorter ones are in UTC. To see which day a
// shorter bar belongs to, look at it in the broker's time. Returns the bars unchanged for everything else.
export function insideOf(outerTf, bars, feed) {
  const clock = parseClockTag(feed?.clock);
  if (!clock || !keepsDate(outerTf) || keepsDate(feed.tf)) return bars;
  return bars.map((b) => ({ ...b, time: toBroker(b.time, feed.tf, clock) }));
}
