import { drawingGeometry } from "./drawing-geometry.js";
import { parseTf } from "../lib/series.js";
import { TOOL_BY_ID, defaultToolColor } from "./drawing-tools.js";
export {
  TOOLS, TOOL_BY_ID, FIB_LEVELS, FIB_EXT_LEVELS, FIB_TOOL_IDS,
  FIB_LEVEL_COLORS, FIB_COLOR_PRESETS, fibLevelColor, defaultToolColor, parseFibLevels,
} from "./drawing-tools.js";

export function isDrawingVisible(drawing, currentTf) {
  if (drawing?.hidden) return false;
  const v = drawing?.visibility;
  if (!v || !v.mode || v.mode === "all" || !v.tf || !currentTf) return true;
  try {
    const cur = parseTf(currentTf).seconds;
    const ref = parseTf(v.tf).seconds;
    if (v.mode === "same") return cur === ref;
    if (v.mode === "lte") return cur <= ref;
    if (v.mode === "gte") return cur >= ref;
  } catch { /* keep visible if timeframe cannot be parsed */ }
  return true;
}

export function constrain45(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, r = Math.hypot(dx, dy);
  if (!r) return { x: b.x, y: b.y, axis: null };
  const k = ((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) % 8) + 8) % 8;
  const ang = (k * Math.PI) / 4;
  return { x: a.x + r * Math.cos(ang), y: a.y + r * Math.sin(ang), axis: k % 4 === 0 ? "h" : k % 4 === 2 ? "v" : null };
}

export function snapToOHLC(bar, price) {
  return [bar.open, bar.high, bar.low, bar.close].reduce((best, v) =>
    Math.abs(v - price) < Math.abs(best - price) ? v : best,
  );
}

/**
 * Apply magnet snapping ("off" | "weak" | "strong") given a bar, cursor price, and price->Y converter.
 * Weak magnet snaps only when the cursor is within `thresholdPx` (18px) of the nearest OHLC value.
 */
export function applyMagnetSnap({ mode = "off", force = false, bar, price, priceToY, thresholdPx = 18 }) {
  if (!bar) return { snapped: false, price };
  const effective = force ? "strong" : mode;
  if (effective !== "weak" && effective !== "strong") return { snapped: false, price };
  const target = snapToOHLC(bar, price);
  if (effective === "strong") return { snapped: true, price: target };
  const yCur = priceToY?.(price);
  const yTarget = priceToY?.(target);
  if (Number.isFinite(yCur) && Number.isFinite(yTarget) && Math.abs(yCur - yTarget) <= thresholdPx) {
    return { snapped: true, price: target };
  }
  return { snapped: false, price };
}

const font = (size, bold = false) => `${bold ? "bold " : ""}${size}px Segoe UI, sans-serif`;
const fallbackColor = (d) => defaultToolColor(d.type);
const LABEL_NATIVE_TOOLS = new Set(["text", "note", "callout", "price-label", "table", "link", "anchored-text", "brush", "highlighter"]);

function segmentDistance(x, y, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, norm = dx * dx + dy * dy;
  const k = norm ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / norm)) : 0;
  return Math.hypot(x - a.x - k * dx, y - a.y - k * dy);
}

function insidePolygon(x, y, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i], b = points[j];
    if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export class DrawingLayer {
  constructor(pane) {
    this.pane = pane;
    this.items = [];
    this.overlays = [];
    this.temp = null;
    this.selected = null;
    this.size = { width: 1e4, height: 1e4 };
    this.cache = new WeakMap();
    this.images = new Map();
    this._view = {
      zOrder: () => "top",
      renderer: () => ({
        draw: (target) => target.useMediaCoordinateSpace(({ context, mediaSize }) => this.draw(context, mediaSize)),
      }),
    };
  }

  attached({ series, requestUpdate }) {
    this.series = series;
    this.requestUpdate = requestUpdate;
  }

  detached() { this.series = null; }
  updateAllViews() {}
  paneViews() { return [this._view]; }
  update() { this.requestUpdate?.(); }
  x(time) { return this.pane.timeToX(time); }
  y(price) { return this.series?.priceToCoordinate(price) ?? null; }

  setItems(items) {
    const id = this.selected?.id;
    this.items = items || [];
    this.selected = id && this.items.find((d) => d.id === id) || null;
    this.pane?.drawingToolbar?.sync?.(this.selected);
    this.update();
  }

  setOverlays(overlays) {
    this.overlays = overlays;
    this.update();
  }

  anchors(d) {
    return d.points.map((p) => ({ ...p, x: this.x(p.time), y: this.y(p.price) }));
  }

  geometry(d, points) {
    if (!points.length) return [];
    if (d.type === "hline") {
      if (!Number.isFinite(points[0]?.y)) return [];
    } else if (d.type === "vline") {
      if (!Number.isFinite(points[0]?.x)) return [];
    } else if (d.type === "hray") {
      if (!Number.isFinite(points[0]?.y)) return [];
      if (!Number.isFinite(points[0]?.x)) points = [{ ...points[0], x: 0 }, ...points.slice(1)];
    } else if (points.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) {
      return [];
    }
    const { pane } = this, bars = pane.shown || [];
    const start = d.points[0]?.time, end = d.points[1]?.time;
    let entry = this.cache.get(d);
    if (entry?.source !== bars || entry?.start !== start || entry?.end !== end) {
      entry = { source: bars, start, end, data: new Map() };
      this.cache.set(d, entry);
    }
    return drawingGeometry(d, points, {
      ...this.size,
      draft: d === this.temp,
      bars,
      step: pane?.step || 0,
      symbol: pane?.cfg?.symbol || "",
      positionDefaults: pane?.app?.settings?.positionDefaults || null,
      visible: pane.chart?.timeScale().getVisibleLogicalRange(),
      x: (t) => this.x(t),
      y: (p) => this.y(p),
      time: (n) => pane.timeOfLogical(n),
      logical: (t) => pane.logicalOf(t),
      price: (p) => pane.formatPrice(p),
      memo: (key, fn) => {
        if (!entry.data.has(key)) entry.data.set(key, fn());
        return entry.data.get(key);
      },
    });
  }

  draw(ctx, size) {
    this.size = size;
    const tf = this.pane?.cfg?.tf;
    const hideDrawings = Boolean(this.pane?.app?.settings?.hideDrawings);
    const list = hideDrawings
      ? [...this.overlays]
      : [...this.overlays, ...this.items, ...(this.temp ? [this.temp] : [])];
    for (const d of list) {
      if (d !== this.temp && !isDrawingVisible(d, tf)) continue;
      const active = d === this.selected || d === this.temp;
      const points = this.anchors(d);
      ctx.save();
      try {
        const color = d.color || fallbackColor(d);
        for (const command of this.geometry(d, points)) this.drawCommand(ctx, command, color, active, d);
        if (d.label && !LABEL_NATIVE_TOOLS.has(d.type) && !["text", "table", "link"].includes(TOOL_BY_ID[d.type]?.input)) {
          const p0 = points[0];
          const p1 = points[1];
          if (p0 && Number.isFinite(p0.x) && Number.isFinite(p0.y)) {
            const ax = p1 && Number.isFinite(p1.x) ? (p0.x + p1.x) / 2 : p0.x + 8;
            const ay = p1 && Number.isFinite(p1.y) ? (p0.y + p1.y) / 2 - 14 : p0.y - 16;
            this.drawCommand(
              ctx,
              { kind: "label", point: { x: ax, y: ay }, text: String(d.label).slice(0, 120), align: "center", customLabel: true },
              color,
              active,
              d,
            );
          }
        }
        if (active && !d.locked && !this.pane?.app?.settings?.workspaceLocked) this.drawHandles(ctx, d, points, color);
      } finally { ctx.restore(); }
    }
  }

  drawHandles(ctx, d, points, color) {
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#fff";
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([]);
    for (const [i, p] of points.entries()) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      if (["brush", "highlighter"].includes(d.type) && i !== 0 && i !== points.length - 1) continue;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  drawCommand(ctx, command, color, active, d) {
    const ink = command.color || color;
    const baseOpacity = Number.isFinite(Number(d.opacity))
      ? Math.max(0.1, Math.min(1, Number(d.opacity)))
      : 1;
    const cmdAlpha = (command.opacity ?? 1) * baseOpacity;
    ctx.fillStyle = ctx.strokeStyle = ink;
    ctx.globalAlpha = cmdAlpha;
    ctx.lineWidth = command.width ?? (d.width || (active ? 2 : 1.5));
    ctx.lineJoin = ctx.lineCap = "round";
    ctx.setLineDash(command.dash ?? (d.lineStyle === "dashed" ? [6, 4] : d.lineStyle === "dotted" ? [2, 4] : []));
    if (command.kind === "path") {
      const [first, ...rest] = command.points;
      ctx.beginPath();
      ctx.moveTo(first.x, first.y);
      for (const p of rest) ctx.lineTo(p.x, p.y);
      if (command.closed) ctx.closePath();
      const hasCustomFill = Number.isFinite(Number(d.fillOpacity));
      const fillRatio = command.bandFill
        ? (command.fill || 0)
        : hasCustomFill
          ? Math.max(0, Math.min(0.85, Number(d.fillOpacity)))
          : (command.fill || 0);
      if (fillRatio > 0 && (command.fill || (command.closed && (hasCustomFill || d.fillColor)))) {
        ctx.fillStyle = command.preserveColor ? ink : (d.fillColor || ink);
        ctx.globalAlpha = fillRatio * baseOpacity;
        ctx.fill();
        ctx.fillStyle = ink;
        ctx.globalAlpha = cmdAlpha;
      }
      if (command.stroke !== false) ctx.stroke();
    } else if (command.kind === "label") {
      const { point, text, align = "left", bg, customLabel, maxWidth = 410 } = command;
      const customSize = Number(d.fontSize);
      const size = Number.isFinite(customSize) && customSize >= 8 && (!command.font || customLabel)
        ? Math.max(9, Math.min(28, customSize))
        : (command.font ?? 11);
      ctx.font = font(size, Boolean(d.bold));
      ctx.textBaseline = "middle";
      ctx.textAlign = align;
      const lines = text.split("\n").slice(0, 12);
      const w = Math.min(maxWidth, Math.max(...lines.map((s) => ctx.measureText(s).width))) + 12;
      const offset = align === "center" ? w / 2 : align === "right" ? w : 0;
      const boxH = lines.length * (size + 6) + 2;
      if (bg || customLabel) {
        if (bg) {
          ctx.fillStyle = ink;
          ctx.fillRect(point.x - offset, point.y - 9, w, boxH);
          ctx.fillStyle = d.textColor || "#fff";
        } else {
          ctx.fillStyle = d.fillColor || "rgba(19, 23, 34, 0.82)";
          ctx.globalAlpha = Math.min(0.92, 0.82 * baseOpacity);
          ctx.fillRect(point.x - offset, point.y - 9, w, boxH);
          ctx.globalAlpha = cmdAlpha;
          ctx.fillStyle = d.textColor || ink;
        }
      } else {
        ctx.fillStyle = d.textColor || ink;
      }
      const inset = !bg && !customLabel || align === "center" ? 0 : align === "right" ? -6 : 6;
      lines.forEach((s, i) => ctx.fillText(s, point.x + inset, point.y + i * (size + 6), maxWidth));
    } else if (command.kind === "image" && /^[a-f0-9]{64}$/.test(command.id)) {
      let img = this.images.get(command.id);
      if (!img) {
        img = new Image();
        img.onload = () => this.update();
        img.src = "/api/drawing-image/" + command.id;
        this.images.set(command.id, img);
      }
      const [a, , b] = command.points;
      const w = Math.abs(a.x - b.x), h = Math.abs(a.y - b.y);
      if (img.complete && img.naturalWidth && w && h) ctx.drawImage(img, Math.min(a.x, b.x), Math.min(a.y, b.y), w, h);
      else ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), w, h);
    }
  }

  handleAt(d, x, y) {
    if (d.locked || this.pane?.app?.settings?.workspaceLocked || this.pane?.app?.settings?.hideDrawings || !isDrawingVisible(d, this.pane?.cfg?.tf)) return -1;
    return this.anchors(d).findIndex((p, i) =>
      (!["brush", "highlighter"].includes(d.type) || i === 0 || i === d.points.length - 1) &&
      Number.isFinite(p.x) && Number.isFinite(p.y) && Math.hypot(p.x - x, p.y - y) <= 7,
    );
  }

  hitTest(x, y) {
    if (this.pane?.app?.settings?.hideDrawings) return null;
    let best = null, distance = 7;
    const tf = this.pane?.cfg?.tf;
    for (const d of this.items.slice().reverse()) {
      if (!isDrawingVisible(d, tf)) continue;
      const points = this.anchors(d);
      let nearest = this.handleAt(d, x, y) >= 0 ? 1 : Infinity;
      for (const command of this.geometry(d, points)) {
        if (command.kind === "label") {
          const p = command.point, w = Math.min(command.maxWidth ?? 410, Math.max(...command.text.split("\n").map((s) => s.length)) * 7 + 10);
          const left = p.x - (command.align === "center" ? w / 2 : command.align === "right" ? w : 0);
          if (x >= left - 4 && x <= left + w + 4 && y >= p.y - 10 && y <= p.y + 10 + Math.min(11, command.text.split("\n").length - 1) * 19)
            nearest = Math.min(nearest, 2);
          continue;
        }
        const pts = command.points;
        if ((command.hitFill || command.kind === "image") && insidePolygon(x, y, pts)) nearest = Math.min(nearest, 4);
        if (command.stroke === false) continue;
        for (let i = command.closed ? 0 : 1; i < pts.length; i++) {
          const delta = segmentDistance(x, y, pts[i ? i - 1 : pts.length - 1], pts[i]);
          nearest = Math.min(nearest, Math.max(0, delta - (command.width || 1.5) / 2));
        }
      }
      if (nearest < distance) {
        distance = nearest;
        best = d;
      }
    }
    return best;
  }
}

