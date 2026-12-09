// Deterministic market session, holiday, and early-close calendar.
// Shared between the local Node engine and the browser UI (zero dependencies).
// All clock evaluations use America/New_York (handles EST/EDT automatically).

const nyFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  weekday: "short",
  hour: "numeric",
  minute: "numeric",
  hourCycle: "h23",
});

const pad2 = (n) => String(n).padStart(2, "0");
const isoYmd = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
const utcDow = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun..6=Sat

function nthWeekday(year, month, dow, nth) {
  const first = utcDow(year, month, 1);
  const day = 1 + ((dow - first + 7) % 7) + (nth - 1) * 7;
  return isoYmd(year, month, day);
}

function lastWeekday(year, month, dow) {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lastDow = utcDow(year, month, lastDay);
  const day = lastDay - ((lastDow - dow + 7) % 7);
  return isoYmd(year, month, day);
}

function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return [year, month, day];
}

function shiftDays(year, month, day, delta) {
  const dt = new Date(Date.UTC(year, month - 1, day + delta));
  return isoYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

// NYSE/Nasdaq observed holiday date (Sat -> Fri, Sun -> Mon; Jan 1 on Sat is NOT observed Dec 31).
function observedUsHoliday(year, month, day) {
  const dow = utcDow(year, month, day);
  if (dow === 6) return month === 1 && day === 1 ? null : shiftDays(year, month, day, -1);
  if (dow === 0) return shiftDays(year, month, day, 1);
  return isoYmd(year, month, day);
}

const yearCache = new Map();

function calendarForYear(year) {
  if (yearCache.has(year)) return yearCache.get(year);

  const [ey, em, ed] = easterSunday(year);
  const goodFriday = shiftDays(ey, em, ed, -2);
  const thanksgiving = nthWeekday(year, 11, 4, 4);
  const [ty, tm, td] = thanksgiving.split("-").map(Number);
  const blackFriday = shiftDays(ty, tm, td, 1);

  const equityHolidays = new Map();
  const addEq = (date, name) => { if (date) equityHolidays.set(date, name); };
  addEq(observedUsHoliday(year, 1, 1), "New Year's Day");
  addEq(nthWeekday(year, 1, 1, 3), "Martin Luther King Jr. Day");
  addEq(nthWeekday(year, 2, 1, 3), "Presidents' Day");
  addEq(goodFriday, "Good Friday");
  addEq(lastWeekday(year, 5, 1), "Memorial Day");
  if (year >= 2022) addEq(observedUsHoliday(year, 6, 19), "Juneteenth");
  addEq(observedUsHoliday(year, 7, 4), "Independence Day");
  addEq(nthWeekday(year, 9, 1, 1), "Labor Day");
  addEq(thanksgiving, "Thanksgiving Day");
  addEq(observedUsHoliday(year, 12, 25), "Christmas Day");

  const equityEarlyClose = new Map(); // ymd -> { name, closeMin: 780 (13:00 ET) }
  const jul3Dow = utcDow(year, 7, 3);
  if (jul3Dow >= 1 && jul3Dow <= 4 && !equityHolidays.has(isoYmd(year, 7, 3)))
    equityEarlyClose.set(isoYmd(year, 7, 3), { name: "Independence Day Eve", closeMin: 13 * 60 });
  equityEarlyClose.set(blackFriday, { name: "Day After Thanksgiving", closeMin: 13 * 60 });
  const dec24Dow = utcDow(year, 12, 24);
  if (dec24Dow >= 1 && dec24Dow <= 4 && !equityHolidays.has(isoYmd(year, 12, 24)))
    equityEarlyClose.set(isoYmd(year, 12, 24), { name: "Christmas Eve", closeMin: 13 * 60 });

  // Spot metals / CME futures full closures & early closes
  const metalHolidays = new Map();
  metalHolidays.set(isoYmd(year, 1, 1), "New Year's Day");
  metalHolidays.set(goodFriday, "Good Friday");
  metalHolidays.set(isoYmd(year, 12, 25), "Christmas Day");

  const metalEarlyClose = new Map(); // ymd -> { name, metalCloseMin, futuresCloseMin, reopenMin }
  metalEarlyClose.set(thanksgiving, {
    name: "Thanksgiving Day",
    metalCloseMin: 14 * 60 + 30,
    futuresCloseMin: 13 * 60,
    reopenMin: 18 * 60,
  });
  metalEarlyClose.set(blackFriday, {
    name: "Day After Thanksgiving",
    metalCloseMin: 14 * 60 + 45,
    futuresCloseMin: 13 * 60 + 45,
    reopenMin: null, // stays closed into the weekend
  });
  if (dec24Dow >= 1 && dec24Dow <= 5) {
    metalEarlyClose.set(isoYmd(year, 12, 24), {
      name: "Christmas Eve",
      metalCloseMin: 13 * 60 + 45,
      futuresCloseMin: 13 * 60 + 45,
      reopenMin: null, // stays closed into Christmas Day
    });
  }

  const forexHolidays = new Map();
  forexHolidays.set(isoYmd(year, 1, 1), "New Year's Day");
  forexHolidays.set(isoYmd(year, 12, 25), "Christmas Day");

  const cal = { equityHolidays, equityEarlyClose, metalHolidays, metalEarlyClose, forexHolidays };
  yearCache.set(year, cal);
  return cal;
}

function nyParts(nowSec) {
  const parts = Object.fromEntries(
    nyFmt.formatToParts(new Date(nowSec * 1000)).map(({ type, value }) => [type, value]),
  );
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const clock = Number(parts.hour) * 60 + Number(parts.minute);
  return {
    year,
    ymd: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: parts.weekday,
    clock,
  };
}

const fmtClock = (min) => `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;

/**
 * Determine the session state for an instrument type at `nowSec` (UTC Unix seconds).
 * Supported types: "forex", "spot-metal", "futures", "stock", "crypto-spot", "tokenized-gold", "perpetual", "import", "other".
 */
export function marketSession(type, nowSec = Date.now() / 1000, providerId = "") {
  if (!["forex", "spot-metal", "futures", "stock"].includes(type)) {
    return { open: true, state: "open", reason: null, holiday: null, closesAtEt: null };
  }
  const { year, ymd, weekday, clock } = nyParts(nowSec);
  const cal = calendarForYear(year);

  if (type === "stock") {
    if (weekday === "Sat" || weekday === "Sun") {
      return { open: false, state: "closed", reason: "Weekend", holiday: null, closesAtEt: null };
    }
    const hol = cal.equityHolidays.get(ymd);
    if (hol) {
      return { open: false, state: "holiday", reason: `${hol} (market holiday)`, holiday: hol, closesAtEt: null };
    }
    const early = cal.equityEarlyClose.get(ymd);
    const closeMin = early ? early.closeMin : 16 * 60;
    const closesAtEt = fmtClock(closeMin);
    if (clock < 4 * 60) {
      return { open: false, state: "closed", reason: "Overnight", holiday: early?.name || null, closesAtEt };
    }
    if (clock < 9 * 60 + 30) {
      return {
        open: false,
        state: "pre-market",
        reason: early ? `Pre-market (${early.name}, early close ${closesAtEt} ET)` : "Pre-market session",
        holiday: early?.name || null,
        closesAtEt,
      };
    }
    if (clock < closeMin) {
      return {
        open: true,
        state: early ? "early-close" : "open",
        reason: early ? `${early.name} (early close ${closesAtEt} ET)` : null,
        holiday: early?.name || null,
        closesAtEt,
      };
    }
    if (early) {
      return {
        open: false,
        state: "early-close",
        reason: `${early.name} (closed early at ${closesAtEt} ET)`,
        holiday: early.name,
        closesAtEt,
      };
    }
    if (clock < 20 * 60) {
      return { open: false, state: "post-market", reason: "After-hours session", holiday: null, closesAtEt };
    }
    return { open: false, state: "closed", reason: "Overnight", holiday: null, closesAtEt };
  }

  if (type === "forex") {
    const hol = cal.forexHolidays.get(ymd);
    if (hol) {
      return { open: false, state: "holiday", reason: `${hol} (market holiday)`, holiday: hol, closesAtEt: null };
    }
    const open = 17 * 60;
    const stop = 17 * 60;
    if (weekday === "Sat" || (weekday === "Sun" && clock < open) || (weekday === "Fri" && clock >= stop)) {
      return { open: false, state: "closed", reason: "Weekend", holiday: null, closesAtEt: null };
    }
    return { open: true, state: "open", reason: null, holiday: null, closesAtEt: null };
  }

  // Spot metals & CME futures
  const stop = type === "spot-metal" && providerId === "oanda" ? 16 * 60 + 59 : 17 * 60;
  const open = type === "spot-metal" && providerId === "oanda" ? 18 * 60 + 5 : 18 * 60;

  const hol = cal.metalHolidays.get(ymd);
  if (hol) {
    // On holidays that fall Mon-Thu, futures/metals may reopen at 18:00 ET unless it's Fri/Sat.
    if (weekday === "Fri" || weekday === "Sat" || weekday === "Sun" || clock < open) {
      return { open: false, state: "holiday", reason: `${hol} (market holiday)`, holiday: hol, closesAtEt: null };
    }
  }

  if (weekday === "Sat" || (weekday === "Sun" && clock < open)) {
    return { open: false, state: "closed", reason: "Weekend", holiday: null, closesAtEt: null };
  }

  const early = cal.metalEarlyClose.get(ymd);
  if (early) {
    const earlyClose = type === "futures" ? early.futuresCloseMin : early.metalCloseMin;
    const closesAtEt = fmtClock(earlyClose);
    if (clock < earlyClose) {
      return {
        open: true,
        state: "early-close",
        reason: `${early.name} (early close ${closesAtEt} ET)`,
        holiday: early.name,
        closesAtEt,
      };
    }
    if (early.reopenMin == null || clock < early.reopenMin) {
      return {
        open: false,
        state: "early-close",
        reason: `${early.name} (closed early at ${closesAtEt} ET)`,
        holiday: early.name,
        closesAtEt,
      };
    }
    return { open: true, state: "open", reason: null, holiday: null, closesAtEt: null };
  }

  if (weekday === "Fri" && clock >= stop) {
    return { open: false, state: "closed", reason: "Weekend", holiday: null, closesAtEt: null };
  }
  if (["Mon", "Tue", "Wed", "Thu"].includes(weekday) && clock >= stop && clock < open) {
    return { open: false, state: "closed", reason: "Daily rollover break", holiday: null, closesAtEt: fmtClock(stop) };
  }
  return { open: true, state: "open", reason: null, holiday: null, closesAtEt: null };
}

export function sessionTypeForSymbol(symbol, fallbackType = "other") {
  if (String(symbol || "").startsWith("US:")) return "stock";
  return fallbackType;
}
