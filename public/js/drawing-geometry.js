import { FIB_LEVELS, FIB_EXT_LEVELS, fibLevelColor } from "./drawing-tools.js";
import { VolumeProfile } from "./volume-profile.js";
import { WAVE_LABELS } from "../lib/elliott.js";
import { computePositionMetrics, formatPositionSize } from "../lib/position-math.js";

const TAU = Math.PI * 2;
const GOLDEN = (1 + Math.sqrt(5)) / 2;
const GREEN = "#089981";
const RED = "#f23645";
const BLUE = "#2962ff";
const GUIDE_GRAY = "#787b86";
const GANN_COLORS = ["#f44336", "#ff9800", "#f5b301", "#81c784", "#2962ff", "#009688", "#00bcd4", "#9c27b0", "#e91e63"];
const FIB_STEPS = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144];
const RINGS = [0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.272, 1.618, 2, 2.618, 4.236];
const point = (x, y) => ({ x, y });
const add = (a, b) => point(a.x + b.x, a.y + b.y);
const sub = (a, b) => point(a.x - b.x, a.y - b.y);
const mul = (a, k) => point(a.x * k, a.y * k);
const lerp = (a, b, k) => add(a, mul(sub(b, a), k));
const length = (p) => Math.hypot(p.x, p.y);
const direction = (p) => Math.atan2(p.y, p.x);
const wrap = (a) => ((a % TAU) + TAU) % TAU;
const rotate = (p, angle) => point(p.x * Math.cos(angle) - p.y * Math.sin(angle), p.x * Math.sin(angle) + p.y * Math.cos(angle));

const boxPoints = (a, b) => [a, point(b.x, a.y), b, point(a.x, b.y)];
const arcPoints = (center, rx, ry, from = 0, span = TAU) => {
  const steps = Math.max(6, Math.min(150, Math.ceil(Math.abs(span) * Math.sqrt(Math.max(rx, ry, 1)))));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = from + span * i / steps;
    return point(center.x + rx * Math.cos(angle), center.y + ry * Math.sin(angle));
  });
};

function arcThrough(a, b, c) {
  const u = sub(b, a), v = sub(c, a), det = 2 * (u.x * v.y - u.y * v.x);
  if (Math.abs(det) < 0.01) return [a, b, c];
  const center = add(a, point((length(u) ** 2 * v.y - length(v) ** 2 * u.y) / det, (u.x * length(v) ** 2 - v.x * length(u) ** 2) / det));
  const start = direction(sub(a, center)), mid = wrap(direction(sub(b, center)) - start);
  const end = wrap(direction(sub(c, center)) - start);
  const r = length(sub(a, center));
  return arcPoints(center, r, r, start, mid <= end ? end : end - TAU);
}

function curvePoints(a, b, c, d) {
  return Array.from({ length: 37 }, (_, i) => {
    const t = i / 36;
    return d
      ? lerp(lerp(lerp(a, b, t), lerp(b, c, t), t), lerp(lerp(b, c, t), lerp(c, d, t), t), t)
      : lerp(lerp(a, b, t), lerp(b, c, t), t);
  });
}

export function barBounds(bars, start, end = Infinity) {
  const lower = (time, inclusive) => {
    let lo = 0, hi = bars.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (bars[mid].time < time || (inclusive && bars[mid].time === time)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return [lower(Math.min(start, end), false), lower(Math.max(start, end), true)];
}

// Like barBounds, but when an anchor timestamp drawn on a lower timeframe (e.g. 5m at 10:35)
// lands inside a higher-timeframe candle (e.g. 1h at 10:00..11:00), include that containing bar
// so AVWAP, Fixed Range Volume Profile, and Regression stay intact across timeframe switches.
export function containingBarBounds(bars, start, end = Infinity, step = 0) {
  let [from, to] = barBounds(bars, start, end);
  if (!bars.length) return [from, to];
  const lo = Math.min(start, end);
  const hi = Math.max(start, end);
  const barEnd = (i) => {
    if (step > 0) return bars[i].time + step;
    if (i + 1 < bars.length) return bars[i + 1].time;
    return i > 0 ? bars[i].time + (bars[i].time - bars[i - 1].time) : bars[i].time;
  };
  if (from > 0 && bars[from - 1].time <= lo && barEnd(from - 1) > lo) {
    from -= 1;
  }
  if (Number.isFinite(hi) && to <= from && from < bars.length && bars[from].time <= hi) {
    to = from + 1;
  }
  return [from, to];
}

export function anchoredVwap(bars, from) {
  let vol = 0, weighted = 0;
  const values = [];
  for (let i = from; i < bars.length; i++) {
    const { high, low, close, volume } = bars[i];
    if (volume > 0) {
      vol += volume;
      weighted += (high + low + close) / 3 * volume;
    }
    values.push(vol > 0 ? weighted / vol : null);
  }
  return values;
}

export function regression(bars) {
  if (bars.length < 2) return null;
  const n = bars.length, mid = (n - 1) / 2;
  const mean = bars.reduce((sum, b) => sum + b.close, 0) / n;
  let xy = 0, xx = 0, residual = 0;
  for (let i = 0; i < n; i++) {
    xy += (i - mid) * (bars[i].close - mean);
    xx += (i - mid) ** 2;
  }
  const slope = xy / xx, start = mean - mid * slope;
  for (let i = 0; i < n; i++) residual += (bars[i].close - start - slope * i) ** 2;
  return { start, end: start + slope * (n - 1), deviation: Math.sqrt(residual / n) };
}

const signed = (v, format) => (v >= 0 ? "+" : "") + format(v);
function spanText(seconds) {
  if (Math.abs(seconds) < 60) return Math.round(Math.abs(seconds)) + "s";
  let minutes = Math.round(Math.abs(seconds) / 60);
  const days = Math.floor(minutes / 1440);
  minutes %= 1440;
  const hours = Math.floor(minutes / 60);
  minutes %= 60;
  return [days && days + "d", hours && hours + "h", minutes && minutes + "m"].filter(Boolean).join(" ");
}

// Every visible segment also drives selection. Points are projected from saved time/price anchors.
export function drawingGeometry(d, pts, env) {
  const [a, b, c, e] = pts, commands = [];
  if (!a) return commands;
  const { width, height, x, y, logical, time, bars, price, memo } = env;
  const is = (...types) => types.includes(d.type);
  const path = (points, style = {}) => {
    if (points.length > 1 && points.every((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y)))
      commands.push({ kind: "path", points, ...style });
  };
  const line = (p, q, style) => path([p, q], style);
  const box = (p, q, style) => path(boxPoints(p, q), { closed: true, ...style });
  const label = (p, text, style = {}) => {
    if (Number.isFinite(p?.x) && Number.isFinite(p?.y) && text)
      commands.push({ kind: "label", point: p, text: String(text), ...style });
  };
  const dx = b ? sub(b, a) : point(0, 0);
  const guide = (p, q) => line(p, q, { dash: [4, 4], opacity: 0.58 });
  const horizont = (yy, x1 = 0, x2 = width, style) => line(point(x1, yy), point(x2, yy), style);
  const vert = (xx, style) => line(point(xx, 0), point(xx, height), style);
  const ray = (p, q, both = false, style) => {
    const delta = sub(q, p), distance = length(delta);
    if (!distance) return;
    const far = mul(delta, (Math.hypot(width, height) + length(p) + length(q) + 1) / distance);
    line(both ? sub(p, far) : p, add(p, far), style);
  };
  const arrow = (p, q, style = {}, size = 10) => {
    line(p, q, style);
    const delta = sub(p, q);
    if (length(delta) < 1) return;
    const back = mul(delta, Math.min(size, length(delta) / 2) / length(delta));
    path([add(q, rotate(back, 0.52)), q, add(q, rotate(back, -0.52))], style);
  };
  const circle = (p, rx, ry = rx, start = 0, span = TAU, style) => path(arcPoints(p, rx, ry, start, span), style);
  const gain = () => {
    const diff = b.price - a.price, pct = a.price ? diff / a.price * 100 : 0;
    return `${signed(diff, price)} (${signed(pct, (v) => v.toFixed(2))}%)`;
  };
  const duration = () => `${Math.abs(Math.round(logical(b.time) - logical(a.time)))} bars · ${spanText(b.time - a.time)}`;
  const channel = (p, q, r, s, center = true) => {
    path([p, q, s, r], { closed: true, fill: 0.10, stroke: false });
    line(p, q);
    line(r, s);
    if (center) guide(lerp(p, r, 0.5), lerp(q, s, 0.5));
  };
  const cache = (key, fn) => memo ? memo(key, fn) : fn();
  const selectedBars = (end) => {
    const [from, to] = containingBarBounds(bars, a.time, end, env.step || 0);
    return bars.slice(from, to);
  };

  const wave = WAVE_LABELS[d.type];
  if (wave) {
    const anchors = env.draft ? pts.slice(0, -1) : pts;
    path(anchors);
    for (let i = 1; i < anchors.length; i++) {
      const end = anchors[i];
      const above = end.y <= anchors[i - 1].y;
      label(add(end, point(0, above ? -13 : 13)), wave[i - 1], { align: "center", bg: true });
    }
    if (env.draft && anchors.length) guide(anchors.at(-1), pts.at(-1));
    return commands;
  }

  if (is("hline", "hray", "crossline")) {
    horizont(a.y, is("hray") ? a.x : 0);
    label(point(width - 5, a.y - 11), price(a.price), { align: "right" });
  }
  if (is("vline", "crossline")) vert(a.x);
  if (is("arrow-up", "arrow-down")) {
    arrow(add(a, point(0, is("arrow-up") ? 28 : -28)), a, { width: 3, color: d.color || (is("arrow-up") ? GREEN : RED) }, 13);
  }

  if (is("text", "note", "price-note", "pin", "callout", "comment", "price-label", "signpost", "flag", "table", "post", "idea")) {
    const text = d.text || "";
    if (is("pin", "signpost")) {
      if (is("pin")) {
        path([a, add(a, point(-6, -10)), ...arcPoints(add(a, point(0, -13)), 7, 7, Math.PI, Math.PI), add(a, point(6, -10)), a], { closed: true, fill: 0.28 });
        circle(add(a, point(0, -13)), 2);
      } else {
        line(a, add(a, point(0, -22)));
        circle(add(a, point(0, -23)), 7, 7, 0, TAU, { fill: 0.25 });
      }
      label(add(a, point(11, -13)), text, { bg: true });
    } else if (is("flag")) {
      line(a, add(a, point(0, -27)));
      path([add(a, point(0, -27)), add(a, point(20, -27)), add(a, point(15, -21)), add(a, point(20, -15)), add(a, point(0, -15))], { closed: true, fill: 0.30 });
      label(add(a, point(23, -21)), text);
    } else if (is("table")) {
      const rows = (text || "Column 1,Column 2").split("\n").slice(0, 12).map((row) => row.split(",").slice(0, 8));
      const cols = Math.max(...rows.map((row) => row.length));
      const w = Math.max(50 * cols, Math.abs(b?.x - a.x) || 0);
      const h = Math.max(20 * rows.length, Math.abs(b?.y - a.y) || 0);
      const left = Math.min(a.x, b?.x ?? a.x), top = Math.min(a.y, b?.y ?? a.y);
      const cellW = w / cols, cellH = h / rows.length;
      box(point(left, top), point(left + w, top + h), { fill: 0.23, hitFill: true });
      for (let col = 1; col < cols; col++) line(point(left + col * cellW, top), point(left + col * cellW, top + h));
      rows.forEach((row, i) => {
        if (i) horizont(top + i * cellH, left, left + w);
        row.forEach((cell, j) => label(point(left + j * cellW + 5, top + (i + 0.5) * cellH), cell.trim(), { maxWidth: cellW - 10 }));
      });
    } else {
      const p = is("callout") && b ? b : a;
      if (is("callout") && b) arrow(b, a, {}, 8);
      if (is("price-label", "price-note")) {
        line(a, add(a, point(12, 0)));
        label(add(p, point(12, 0)), [text, price(a.price)].filter(Boolean).join(" · "), { bg: true });
      } else {
        label(p, text || (is("post") ? "Post" : is("idea") ? "Idea" : ""), { bg: !is("text"), font: is("text") ? 14 : 12, maxWidth: 360 });
      }
    }
    return commands;
  }

  if (is("avwap", "volume-anchor", "volume-range", "regression")) {
    const end = is("volume-anchor", "avwap") ? Infinity : b?.time;
    if (end == null) return commands;
    if (is("avwap")) {
      const [from] = containingBarBounds(bars, a.time, Infinity, env.step || 0);
      const values = cache("vwap", () => anchoredVwap(bars, from));
      const start = Math.max(0, Math.floor(env.visible?.from ?? 0) - from - 2);
      const to = Math.min(values.length, Math.ceil(env.visible?.to ?? bars.length) - from + 3);
      const v = [];
      for (let i = start; i < to; i++) {
        if (values[i] == null) continue;
        const py = y(values[i]);
        if (py != null) v.push(point(x(bars[from + i].time), py));
      }
      path(v, { width: 2 });
      if (v.length) label(add(v.at(-1), point(-4, -10)), "AVWAP", { align: "right" });
      else label(a, "No volume in this range", { bg: true });
    } else if (is("regression")) {
      const sample = cache("regression", () => {
        const selected = selectedBars(end);
        return { fit: regression(selected), first: selected[0], last: selected.at(-1) };
      });
      if (!sample.fit) return commands;
      const { start, end: last, deviation } = sample.fit;
      const xa = x(sample.first.time), xb = x(sample.last.time);
      const bands = (p, q) => [point(xa, y(p)), point(xb, y(q))];
      if ([start, last, start + 2 * deviation, last + 2 * deviation, start - 2 * deviation, last - 2 * deviation].some((v) => y(v) == null)) return commands;
      const [u1, u2] = bands(start + 2 * deviation, last + 2 * deviation);
      const [m1, m2] = bands(start, last);
      const [l1, l2] = bands(start - 2 * deviation, last - 2 * deviation);
      const useCustom = Boolean(d.color);
      const upCol = useCustom ? d.color : RED;
      const loCol = useCustom ? d.color : BLUE;
      path([u1, u2, m2, m1], { closed: true, fill: 0.11, stroke: false, color: upCol, preserveColor: !useCustom });
      path([m1, m2, l2, l1], { closed: true, fill: 0.11, stroke: false, color: loCol, preserveColor: !useCustom });
      line(u1, u2, { color: upCol });
      line(l1, l2, { color: loCol });
      line(m1, m2, { dash: [4, 4], color: upCol });
    } else {
      const profile = cache("profile", () => VolumeProfile.profile(selectedBars(end), 24, 70));
      if (!profile) {
        label(a, "No volume in this range", { bg: true });
        return commands;
      }
      const last = is("volume-anchor") ? x(bars.at(-1).time) : b.x;
      const edge = Math.min(a.x, last), w = Math.max(35, Math.min(width * 0.45, Math.abs(last - a.x) * 0.48));
      profile.total.forEach((total, i) => {
        if (!total) return;
        const top = y(profile.lo + (i + 1) * profile.step), bottom = y(profile.lo + i * profile.step);
        if (top == null || bottom == null) return;
        const buy = w * profile.up[i] / profile.max, sell = w * profile.down[i] / profile.max;
        const fill = i >= profile.vaLow && i <= profile.vaHigh ? 0.52 : 0.26;
        if (buy) box(point(edge, top), point(edge + buy, bottom), { color: GREEN, fill, stroke: false, hitFill: true, preserveColor: true });
        if (sell) box(point(edge + buy, top), point(edge + buy + sell, bottom), { color: RED, fill, stroke: false, hitFill: true, preserveColor: true });
      });
      const poc = y(profile.lo + (profile.poc + 0.5) * profile.step);
      if (poc != null) {
        const pocCol = d.color || RED;
        horizont(poc, edge, Math.max(last, a.x, edge + w), { dash: [4, 3], color: pocCol });
        label(point(edge + 4, poc - 9), "POC", { color: pocCol });
      }
    }
    return commands;
  }
  if (!b) return commands;

  switch (d.type) {
    case "trend":
      if (d.extendLeft && d.extendRight) ray(a, b, true);
      else if (d.extendRight) ray(a, b, false);
      else if (d.extendLeft) ray(b, a, false);
      else line(a, b);
      break;
    case "info":
    case "angle":
    case "forecast":
      if (is("forecast")) arrow(a, b, { dash: [5, 3] });
      else line(a, b);
      if (is("info", "forecast")) label(add(lerp(a, b, 0.5), point(0, -13)), `${gain()} · ${duration()}`, { align: "center", bg: true });
      if (is("angle")) {
        const angle = direction(dx);
        const r = Math.min(31, length(dx) / 2);
        guide(a, add(a, point(r + 9, 0)));
        circle(a, r, r, 0, angle);
        label(add(a, rotate(point(r + 14, 0), angle / 2)), (-angle * 180 / Math.PI).toFixed(1) + "°");
      }
      break;
    case "ray": ray(a, b); break;
    case "extended": ray(a, b, true); break;
    case "channel":
    case "flat-channel":
    case "disjoint":
    case "fib-channel": {
      if (!c) {
        line(a, b);
        break;
      }
      const offset = c.y - (a.y + (c.x - a.x) * dx.y / (dx.x || 1));
      const r = point(a.x, is("flat-channel", "disjoint") ? c.y : a.y + offset);
      const s = point(b.x, is("flat-channel") ? c.y : is("disjoint") ? (e?.y ?? c.y) : b.y + offset);
      if (!is("fib-channel")) {
        channel(a, b, r, s, true);
      } else {
        const multi = d.fibColorMode !== "single";
        const bgAlpha = d.fibBackground === false ? 0 : (Number.isFinite(Number(d.fillOpacity)) ? Math.max(0, Math.min(0.85, Number(d.fillOpacity))) : 0.11);
        const ratios = [0, ...RINGS];
        const segs = ratios.map((ratio, idx) => ({
          ratio,
          p: lerp(a, r, ratio),
          q: lerp(b, s, ratio),
          col: multi ? fibLevelColor(ratio, d.levelColors, idx) : undefined,
        }));
        if (bgAlpha > 0) {
          for (let i = 1; i < segs.length; i++) {
            const prev = segs[i - 1], cur = segs[i];
            path([prev.p, prev.q, cur.q, cur.p], {
              closed: true, fill: bgAlpha, stroke: false, color: cur.col, preserveColor: multi, bandFill: true,
            });
          }
        }
        for (const seg of segs) {
          line(seg.p, seg.q, { color: seg.col, opacity: seg.ratio === 0 || seg.ratio === 0.618 || seg.ratio === 1 ? 1 : 0.85 });
          label(add(seg.p, point(4, -8)), String(seg.ratio), { color: seg.col });
        }
      }
      break;
    }
    case "pitchfork":
    case "schiff":
    case "modified-schiff":
    case "inside-pitchfork":
    case "pitchfan": {
      const useCustom = Boolean(d.color);
      const medianCol = useCustom ? d.color : RED;
      const outerCol = useCustom ? d.color : BLUE;
      const innerCol = useCustom ? d.color : GREEN;
      line(a, b, { dash: [4, 4], opacity: 0.58, color: useCustom ? d.color : GUIDE_GRAY });
      if (!c) break;
      const mid = lerp(b, c, 0.5);
      const origin = is("schiff") ? point(a.x, (a.y + b.y) / 2)
        : is("modified-schiff") ? lerp(a, b, 0.5)
          : is("inside-pitchfork") ? lerp(a, b, 0.5) : a;
      const v = is("inside-pitchfork") ? sub(c, b) : sub(mid, origin);
      const vLen = length(v);
      const farV = vLen ? mul(v, (Math.hypot(width, height) + length(origin) + length(b) + length(c) + 1) / vLen) : v;
      line(b, c, { dash: [4, 4], opacity: 0.58, color: useCustom ? d.color : GUIDE_GRAY });
      if (is("pitchfan")) {
        ray(origin, add(origin, v), false, { color: medianCol });
        const fanRatios = [-1.618, -1, -0.618, 0.618, 1, 1.618];
        fanRatios.forEach((ratio, idx) => {
          const col = useCustom ? d.color : fibLevelColor(Math.abs(ratio), d.levelColors, idx);
          ray(origin, add(mid, mul(sub(b, mid), ratio)), false, { color: col });
        });
      } else {
        if (vLen) {
          path([b, add(b, farV), add(mid, farV), mid], { closed: true, fill: 0.08, stroke: false, color: outerCol, preserveColor: !useCustom });
          path([mid, add(mid, farV), add(c, farV), c], { closed: true, fill: 0.08, stroke: false, color: innerCol, preserveColor: !useCustom });
        }
        ray(origin, add(origin, v), false, { color: medianCol });
        ray(b, add(b, v), false, { color: outerCol });
        ray(c, add(c, v), false, { color: outerCol });
        for (const k of [0.25, 0.75]) {
          const p = lerp(b, c, k);
          ray(p, add(p, v), false, { dash: [4, 4], opacity: 0.8, color: innerCol });
        }
      }
      break;
    }
    case "fib":
    case "fib-extension": {
      const multi = d.fibColorMode !== "single";
      const guideStyle = { dash: [4, 4], opacity: 0.65, color: multi ? GUIDE_GRAY : undefined };
      line(a, b, guideStyle);
      if (is("fib-extension") && !c) break;
      if (c) line(b, c, guideStyle);
      const start = is("fib") ? b.price : c.price;
      const move = (b.price - a.price) * (is("fib") ? -1 : 1);
      const baseLeft = is("fib") ? Math.min(a.x, b.x) : c.x;
      const baseRight = is("fib") ? Math.max(a.x, b.x) : width;
      const edges = [d.extendLeft ? 0 : baseLeft, d.extendRight ? width : baseRight];
      const defaultLevels = is("fib") ? FIB_LEVELS : FIB_EXT_LEVELS;
      const levels = Array.isArray(d.levels) && d.levels.length ? d.levels : defaultLevels;
      const bgAlpha = d.fibBackground === false ? 0 : (Number.isFinite(Number(d.fillOpacity)) ? Math.max(0, Math.min(0.85, Number(d.fillOpacity))) : 0.14);
      const items = [];
      levels.forEach((ratio, idx) => {
        const val = start + move * ratio, py = y(val);
        if (py == null) return;
        items.push({
          ratio,
          val,
          py,
          col: multi ? fibLevelColor(ratio, d.levelColors, idx) : undefined,
        });
      });
      if (bgAlpha > 0 && items.length > 1) {
        const sorted = [...items].sort((u, v) => u.py - v.py);
        for (let i = 1; i < sorted.length; i++) {
          const prev = sorted[i - 1], cur = sorted[i];
          const bandCol = cur.ratio === 0 || cur.ratio === 1 ? (prev.col || cur.col) : cur.col;
          box(point(edges[0], prev.py), point(edges[1], cur.py), {
            color: bandCol, fill: bgAlpha, stroke: false, preserveColor: multi, bandFill: true,
          });
        }
      }
      for (const lv of items) {
        const keyLevel = lv.ratio === 0.618 || lv.ratio === 0.5 || lv.ratio === 1 || lv.ratio === 0;
        horizont(lv.py, ...edges, { color: lv.col, opacity: keyLevel ? 1 : 0.85 });
        label(point(edges[0] + 4, lv.py - 9), `${lv.ratio} · ${price(lv.val)}`, { color: lv.col });
      }
      break;
    }
    case "fib-time":
    case "fib-trend-time": {
      if (is("fib-trend-time") && !c) break;
      const multi = d.fibColorMode !== "single";
      const bgAlpha = d.fibBackground === false ? 0 : (Number.isFinite(Number(d.fillOpacity)) ? Math.max(0, Math.min(0.85, Number(d.fillOpacity))) : 0.08);
      const first = logical(a.time), span = logical(b.time) - first;
      const base = c ? logical(c.time) : first;
      const ks = is("fib-time") ? FIB_STEPS : [0, ...RINGS];
      const cols = [];
      ks.forEach((k, idx) => {
        const px = x(time(base + span * k));
        if (px == null || px < -30 || px > width + 30) return;
        cols.push({ k, px, col: multi ? fibLevelColor(k, d.levelColors, idx) : undefined });
      });
      if (bgAlpha > 0 && cols.length > 1) {
        for (let i = 1; i < cols.length; i++) {
          box(point(cols[i - 1].px, 0), point(cols[i].px, height), {
            color: cols[i].col, fill: bgAlpha, stroke: false, preserveColor: multi, bandFill: true,
          });
        }
      }
      for (const col of cols) {
        vert(col.px, { dash: [4, 3], color: col.col });
        label(point(col.px + 4, 16), String(col.k), { color: col.col });
      }
      break;
    }
    case "fib-fan":
    case "gann-fan": {
      const multi = d.fibColorMode !== "single";
      const bgAlpha = d.fibBackground === false ? 0 : (Number.isFinite(Number(d.fillOpacity)) ? Math.max(0, Math.min(0.85, Number(d.fillOpacity))) : 0.08);
      line(a, b, { dash: [4, 4], opacity: 0.58, color: multi ? GUIDE_GRAY : undefined });
      const ratios = is("fib-fan") ? [0.236, 0.382, 0.5, 0.618, 0.786, 1] : [0.125, 0.25, 1 / 3, 0.5, 1, 2, 3, 4, 8];
      const rays = ratios.map((ratio, idx) => {
        const p = point(b.x, a.y + dx.y * ratio);
        const delta = sub(p, a), dist = length(delta);
        const far = dist ? add(a, mul(delta, (Math.hypot(width, height) + length(a) + length(p) + 1) / dist)) : p;
        const col = multi ? (is("fib-fan") ? fibLevelColor(ratio, d.levelColors, idx) : GANN_COLORS[idx % GANN_COLORS.length]) : undefined;
        return { ratio, p, far, col };
      });
      if (bgAlpha > 0 && rays.length > 1) {
        for (let i = 1; i < rays.length; i++) {
          path([a, rays[i - 1].far, rays[i].far], {
            closed: true, fill: bgAlpha, stroke: false, color: rays[i].col, preserveColor: multi, bandFill: true,
          });
        }
      }
      for (const rItem of rays) {
        ray(a, rItem.p, false, { color: rItem.col, width: !is("fib-fan") && rItem.ratio === 1 ? 2 : undefined });
        label(add(rItem.p, point(3, -7)), is("fib-fan") ? String(rItem.ratio) : (rItem.ratio >= 1 ? `${rItem.ratio}×1` : `1×${Math.round(1 / rItem.ratio)}`), { color: rItem.col });
      }
      break;
    }
    case "fib-circles":
    case "fib-arcs":
    case "fib-wedge":
    case "sector": {
      const r = length(dx);
      const multi = d.fibColorMode !== "single";
      if (is("fib-circles")) {
        line(a, b, { dash: [4, 4], opacity: 0.58, color: multi ? GUIDE_GRAY : undefined });
        RINGS.forEach((ratio, idx) => {
          const col = multi ? fibLevelColor(ratio, d.levelColors, idx) : undefined;
          circle(a, Math.abs(dx.x || r) * ratio, Math.abs(dx.y || r) * ratio, 0, TAU, { color: col });
          label(lerp(a, b, ratio), String(ratio), { color: col });
        });
      } else if (is("fib-arcs")) {
        line(a, b, { dash: [4, 4], opacity: 0.58, color: multi ? GUIDE_GRAY : undefined });
        const ang = direction(sub(a, b));
        [0.382, 0.5, 0.618, 1, 1.618].forEach((ratio, idx) => {
          const col = multi ? fibLevelColor(ratio, d.levelColors, idx) : undefined;
          circle(b, r * ratio, r * ratio, ang - Math.PI / 2, Math.PI, { color: col });
          label(lerp(b, a, ratio), String(ratio), { color: col });
        });
      } else {
        if (!c || !r) break;
        const from = direction(dx), span = wrap(direction(sub(c, a)) - from + Math.PI) - Math.PI;
        const outer = arcPoints(a, r, r, from, span);
        path([a, ...outer], { closed: true, fill: 0.10 });
        if (is("fib-wedge")) [0.236, 0.382, 0.5, 0.618, 0.786, 1.618].forEach((ratio, idx) => {
          const col = multi ? fibLevelColor(ratio, d.levelColors, idx) : undefined;
          circle(a, ratio * r, ratio * r, from, span, { color: col });
          label(lerp(a, b, ratio), String(ratio), { color: col });
        });
      }
      break;
    }
    case "fib-spiral": {
      const r = length(dx), angle = direction(dx);
      const sign = d.reverse ? -1 : 1;
      const points = Array.from({ length: 180 }, (_, i) => {
        const t = -TAU + 1.5 * TAU * i / 179;
        const radius = r * GOLDEN ** (t / (Math.PI / 2));
        return add(a, rotate(point(radius, 0), angle + t * sign));
      });
      path(points);
      break;
    }
    case "gann-box":
    case "gann-square":
    case "gann-fixed": {
      const useCustom = Boolean(d.color);
      const gannCols = ["#f44336", "#089981", "#2962ff", "#ff9800"];
      box(a, b, { fill: 0.08 });
      const levels = is("gann-box") ? [0.25, 0.5, 0.75] : [0.2, 0.4, 0.6, 0.8];
      levels.forEach((k, idx) => {
        const col = useCustom ? d.color : gannCols[idx % gannCols.length];
        horizont(a.y + dx.y * k, a.x, b.x, { color: col });
        line(point(a.x + dx.x * k, a.y), point(a.x + dx.x * k, b.y), { color: col });
        if (!is("gann-box")) {
          line(a, point(b.x, a.y + dx.y * k), { dash: [4, 4], opacity: 0.58, color: col });
          line(a, point(a.x + dx.x * k, b.y), { dash: [4, 4], opacity: 0.58, color: col });
          circle(a, Math.abs(dx.x) * k, Math.abs(dx.y) * k, direction(point(dx.x, 0)), Math.sign(dx.x * dx.y) * Math.PI / 2, { color: col });
        }
      });
      if (!is("gann-box")) line(a, b, { color: useCustom ? d.color : BLUE });
      break;
    }
    case "measure":
    case "date-range":
    case "both-range": {
      const mid = lerp(a, b, 0.5);
      const color = is("date-range") ? (d.color || BLUE) : (b.price >= a.price ? GREEN : RED);
      if (!is("measure")) {
        box(a, b, { fill: 0.12, color, hitFill: true, preserveColor: !is("date-range") });
        arrow(point(a.x, mid.y), point(b.x, mid.y), { color }, 8);
        arrow(point(b.x, mid.y), point(a.x, mid.y), { color }, 8);
      }
      if (!is("date-range")) {
        if (is("measure")) {
          box(a, b, { fill: 0.12, color, hitFill: true, preserveColor: true });
          guide(point(a.x, a.y), point(b.x, a.y));
          guide(point(a.x, b.y), point(b.x, b.y));
        }
        arrow(point(mid.x, a.y), point(mid.x, b.y), { color }, 8);
        arrow(point(mid.x, b.y), point(mid.x, a.y), { color }, 8);
      }
      label(point(mid.x, Math.min(a.y, b.y) - 14), [!is("date-range") && gain(), !is("measure") && duration()].filter(Boolean).join(" · "), { align: "center", bg: true, color });
      break;
    }
    case "long":
    case "short": {
      const defaults = env.positionDefaults || {};
      const dir = is("long") ? 1 : -1;
      const stop = Math.abs(b.price - a.price) || Math.abs(a.price) * 0.01 || 1;
      const targetRr = Number(d.rr) || Number(defaults.rr) || 2;
      const locked = Boolean(d.lockRr);
      const reward = locked
        ? stop * targetRr
        : c
          ? Math.abs(c.price - a.price) || stop * targetRr
          : stop * targetRr;
      const ps = a.price - dir * stop, pt = a.price + dir * reward;
      const ys = y(ps), yt = y(pt);
      if (ys == null || yt == null) break;
      const left = Math.min(a.x, b.x), right = Math.max(left + 72, a.x, b.x);
      const hasSizing = d.accountBalance != null || d.riskPct != null || env.positionDefaults != null;
      const metrics = computePositionMetrics({
        symbol: env.symbol || "",
        side: d.type,
        entry: a.price,
        stop: ps,
        target: pt,
        accountBalance: hasSizing ? (d.accountBalance ?? defaults.accountBalance ?? 10000) : 0,
        riskPct: hasSizing ? (d.riskPct ?? defaults.riskPct ?? 1) : 0,
        spreadPips: d.spreadPips ?? defaults.spreadPips ?? 0,
      });
      box(point(left, a.y), point(right, yt), { fill: 0.20, color: GREEN, hitFill: true, preserveColor: true });
      box(point(left, a.y), point(right, ys), { fill: 0.20, color: RED, hitFill: true, preserveColor: true });
      line(point(left, a.y), point(right, a.y), { width: 1.5, color: "#d1d4dc" });
      if (d.showRMultiples ?? defaults.showRMultiples) {
        for (const lv of metrics.rLevels) {
          const ry = y(lv.price);
          if (ry == null || Math.abs(ry - yt) < 10) continue;
          horizont(ry, left, right, { dash: [4, 4], opacity: 0.55, color: GREEN });
          label(point(right - 4, ry - 8), `${lv.r}R`, { align: "right", color: GREEN, font: 10 });
        }
      }
      const sizeStr = formatPositionSize(metrics);
      const pipsT = metrics.targetPips >= 100 ? metrics.targetPips.toFixed(0) : metrics.targetPips.toFixed(1);
      const pipsS = metrics.stopPips >= 100 ? metrics.stopPips.toFixed(0) : metrics.stopPips.toFixed(1);
      const rewardStr = metrics.rewardAmount > 0 ? ` · +$${metrics.rewardAmount.toFixed(0)}` : "";
      const riskStr = metrics.riskAmount > 0 ? ` · -$${metrics.riskAmount.toFixed(0)}` : "";
      label(
        point((left + right) / 2, yt + dir * 12),
        hasSizing ? `TP ${price(pt)} (${pipsT} ${metrics.spec.pipLabel}${rewardStr})` : `Target ${price(pt)}`,
        { align: "center", bg: true, color: GREEN },
      );
      label(
        point((left + right) / 2, ys - dir * 12),
        hasSizing ? `SL ${price(ps)} (${pipsS} ${metrics.spec.pipLabel}${riskStr})` : `Stop ${price(ps)}`,
        { align: "center", bg: true, color: RED },
      );
      const rrTag = locked ? `R/R ${metrics.rr.toFixed(2)} [LOCK]` : `R/R ${metrics.rr.toFixed(2)}`;
      const entryText = [
        `Entry ${price(a.price)}`,
        rrTag,
        sizeStr || null,
      ].filter(Boolean).join(" · ");
      label(point(left + 5, a.y - 11), entryText, { bg: true });
      break;
    }
    case "bars-pattern":
    case "ghost": {
      if (is("bars-pattern") && !c) {
        box(a, b, { fill: 0.10, dash: [4, 3] });
        break;
      }
      const spacing = Math.max(2, Math.min(12, Math.abs(x(time(logical(a.time) + 1)) - a.x) * 0.65));
      const drawBar = (px, open, high, low, close) => {
        const [yo, yh, yl, yc] = [open, high, low, close].map(y);
        if (px < -20 || px > width + 20 || [yo, yh, yl, yc].some((v) => v == null)) return;
        const color = d.color || (close >= open ? GREEN : RED);
        line(point(px, yh), point(px, yl), { color });
        box(point(px - spacing / 2, yo), point(px + spacing / 2, yc === yo ? yc + 1 : yc), { color, fill: 0.34, hitFill: true });
      };
      if (is("bars-pattern")) {
        const saved = d.pattern || cache("pattern", () => capturePattern(bars, a.time, b.time));
        if (!saved.length) break;
        const base = saved[0].open;
        if (Number(d.patternStep) > 0) {
          const pStep = Number(d.patternStep);
          const nextX = x(c.time + pStep);
          const timeSpacing = Number.isFinite(nextX) ? Math.max(2, Math.min(12, Math.abs(nextX - c.x) * 0.65)) : spacing;
          saved.forEach((bar, i) => {
            const px = x(c.time + i * pStep);
            if (!Number.isFinite(px)) return;
            const [yo, yh, yl, yc] = [bar.open, bar.high, bar.low, bar.close].map((v) => y(c.price + v - base));
            if (px < -20 || px > width + 20 || [yo, yh, yl, yc].some((v) => v == null)) return;
            const color = d.color || (bar.close >= bar.open ? GREEN : RED);
            line(point(px, yh), point(px, yl), { color });
            box(point(px - timeSpacing / 2, yo), point(px + timeSpacing / 2, yc === yo ? yc + 1 : yc), { color, fill: 0.34, hitFill: true });
          });
        } else {
          const start = logical(c.time);
          saved.forEach((bar, i) => drawBar(x(time(start + i)), ...[bar.open, bar.high, bar.low, bar.close].map((v) => c.price + v - base)));
        }
      } else {
        for (let i = 1; i < pts.length; i++) {
          const open = pts[i - 1].price, close = pts[i].price;
          const wick = Math.abs(close - open) * 0.25;
          drawBar(pts[i].x, open, Math.max(open, close) + wick, Math.min(open, close) - wick, close);
        }
      }
      break;
    }
    case "brush":
    case "highlighter":
      path(pts, { width: is("brush") ? 3 : 13, opacity: is("brush") ? 1 : 0.28 });
      break;
    case "arrow":
    case "arrow-marker":
      arrow(a, b, { width: is("arrow-marker") ? 4 : 1.8 }, is("arrow-marker") ? 17 : 10);
      break;
    case "rect": box(a, b, { fill: 0.12, hitFill: true }); break;
    case "rotated-rect": {
      if (!c) { line(a, b); break; }
      const n = point(-dx.y, dx.x), unit = mul(n, 1 / (length(n) || 1)), relative = sub(c, b);
      const offset = mul(unit, relative.x * unit.x + relative.y * unit.y);
      path([a, b, add(b, offset), add(a, offset)], { closed: true, fill: 0.12, hitFill: true });
      break;
    }
    case "circle":
      circle(a, length(dx), length(dx), 0, TAU, { closed: true, fill: 0.10, hitFill: true });
      break;
    case "ellipse":
      circle(lerp(a, b, 0.5), Math.abs(dx.x) / 2, Math.abs(dx.y) / 2, 0, TAU, { closed: true, fill: 0.10, hitFill: true });
      break;
    case "path":
      path(pts);
      arrow(pts.at(-2), pts.at(-1));
      break;
    case "polyline":
    case "triangle":
      path(pts, pts.length >= 3 ? { closed: true, fill: 0.09, hitFill: true } : {});
      break;
    case "arc":
    case "curve":
    case "double-curve":
      path(!c ? pts : is("arc") ? arcThrough(a, b, c) : curvePoints(a, b, c, e));
      break;
    case "image":
      if (d.image) commands.push({ kind: "image", points: boxPoints(a, b), id: d.image });
      else box(a, b, { fill: 0.12, dash: [4, 3], hitFill: true });
      break;
  }
  return commands;
}

export function capturePattern(bars, first, last) {
  const [from, to] = barBounds(bars, first, last);
  return bars.slice(from, Math.min(to, from + 500)).map(({ open, high, low, close }) => ({ open, high, low, close }));
}
