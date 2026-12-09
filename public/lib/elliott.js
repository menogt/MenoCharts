export const WAVE_LABELS = {
  "elliott-impulse": ["1", "2", "3", "4", "5"],
  "elliott-correction": ["A", "B", "C"],
};

// Strict extrema avoid duplicate pivots on flat highs or lows. A candle that
// qualifies as both is skipped since OHLC does not say which extreme came first.
export function confirmedPivots(bars, left = 3, right = 3) {
  const window = (v) => Math.max(1, Math.min(100, Math.floor(Number(v)) || 3));
  left = window(left);
  right = window(right);
  const pivots = [];
  for (let i = left; i + right < bars.length; i++) {
    let high = Number.isFinite(bars[i].high), low = Number.isFinite(bars[i].low);
    for (let j = i - left; j <= i + right && (high || low); j++) {
      if (j === i) continue;
      high &&= bars[i].high > bars[j].high;
      low &&= bars[i].low < bars[j].low;
    }
    if (high === low) continue;
    pivots.push({ index: i, time: bars[i].time, price: high ? bars[i].high : bars[i].low,
      kind: high ? "high" : "low", confirmedAt: i + right });
  }
  return pivots;
}

function directionOf(points, length) {
  if (points.length !== length) return 0;
  const sign = points[0].kind === "low" ? 1 : -1;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1], curr = points[i];
    const leg = (curr.price - prev.price) * sign * (i % 2 ? 1 : -1);
    if (curr.index <= prev.index || curr.kind === prev.kind || !(leg > 0)) return 0;
  }
  return sign;
}

export function impulseDirection(points) {
  const sign = directionOf(points, 6);
  if (!sign) return 0;
  const [z, a, b, c, d, e] = points.map(({ price }) => sign * price);
  // Standard, non-truncated impulse. Wave 2 may touch the origin.
  if (b < z || c <= a || d <= a || e <= c || c - b < Math.min(a - z, e - d)) return 0;
  return sign;
}

export function zigzagDirection(points) {
  const sign = directionOf(points, 4);
  if (!sign) return 0;
  const [z, a, b, c] = points.map(({ price }) => sign * price);
  return b > z && c > a ? sign : 0;
}

export function detectElliottWaves(bars, { left = 3, right = 3, mode = "Both" } = {}) {
  const candidates = [], swings = [];
  const addCandidate = (size, type, rule) => {
    const points = swings.slice(-size);
    const direction = rule(points);
    if (direction) candidates.push({ type, direction, pivots: points, confirmedAt: points.at(-1).confirmedAt });
  };
  for (const pivot of confirmedPivots(bars, left, right)) {
    const previous = swings.at(-1);
    if (previous?.kind === pivot.kind) {
      if (pivot.kind === "high" ? pivot.price <= previous.price : pivot.price >= previous.price) continue;
      swings[swings.length - 1] = pivot;
    } else swings.push(pivot);
    if (mode !== "Corrections") addCandidate(6, "elliott-impulse", impulseDirection);
    if (mode !== "Impulses") addCandidate(4, "elliott-correction", zigzagDirection);
  }

  // Impulses outrank ABCs. Within each type newest completion wins, then earlier origin.
  // A shared endpoint is allowed. Accepted intervals reserve their constituent bars.
  candidates.sort((a, b) => b.pivots.length - a.pivots.length || b.confirmedAt - a.confirmedAt ||
    a.pivots[0].index - b.pivots[0].index);
  const occupied = new Uint8Array(bars.length);
  const selected = [];
  for (const wave of candidates) {
    const start = wave.pivots[0].index, end = wave.pivots.at(-1).index;
    if (occupied.subarray(start, end).includes(1)) continue;
    occupied.fill(1, start, end);
    selected.push(wave);
  }
  return selected.sort((a, b) => a.pivots[0].index - b.pivots[0].index);
}
