import { WAVE_LABELS } from "../lib/elliott.js";

const groups = {
  Lines: [
    ["trend", "Trendline", 2, "Alt+T", "line"],
    ["ray", "Ray", 2, "", "line"],
    ["info", "Info line", 2, "", "line"],
    ["extended", "Extended line", 2, "", "line"],
    ["angle", "Trend angle", 2, "", "line"],
    ["hline", "Horizontal line", 1, "Alt+H", "horizontal"],
    ["hray", "Horizontal ray", 1, "Alt+J", "horizontal"],
    ["vline", "Vertical line", 1, "Alt+V", "vertical"],
    ["crossline", "Crossline", 1, "Alt+C", "cross"],
  ],
  Channels: [
    ["channel", "Parallel channel", 3, "", "channel"],
    ["regression", "Regression trend", 2, "", "channel"],
    ["flat-channel", "Flat top/bottom", 3, "", "channel"],
    ["disjoint", "Disjoint channel", 4, "", "channel"],
  ],
  Pitchforks: [
    ["pitchfork", "Pitchfork", 3, "", "fan"],
    ["schiff", "Schiff pitchfork", 3, "", "fan"],
    ["modified-schiff", "Modified Schiff pitchfork", 3, "", "fan"],
    ["inside-pitchfork", "Inside pitchfork", 3, "", "fan"],
  ],
  "Elliott Wave": [
    ["elliott-impulse", "Impulse (1–2–3–4–5)", 1 + WAVE_LABELS["elliott-impulse"].length, "", "wave"],
    ["elliott-correction", "Correction (A–B–C)", 1 + WAVE_LABELS["elliott-correction"].length, "", "wave"],
  ],
  Fibonacci: [
    ["fib", "Fib retracement", 2, "Alt+F", "levels"],
    ["fib-extension", "Trend-based fib extension", 3, "", "levels"],
    ["fib-channel", "Fib channel", 3, "", "channel"],
    ["fib-time", "Fib time zone", 2, "", "vertical"],
    ["fib-fan", "Fib speed resistance fan", 2, "", "fan"],
    ["fib-trend-time", "Trend-based fib time", 3, "", "vertical"],
    ["fib-circles", "Fib circles", 2, "", "circles"],
    ["fib-spiral", "Fib spiral", 2, "", "curve"],
    ["fib-arcs", "Fib speed resistance arcs", 2, "", "circles"],
    ["fib-wedge", "Fib wedge", 3, "", "circles"],
    ["pitchfan", "Pitchfan", 3, "", "fan"],
  ],
  Gann: [
    ["gann-box", "Gann box", 2, "", "grid"],
    ["gann-fixed", "Gann square fixed", 2, "", "grid"],
    ["gann-square", "Gann square", 2, "", "grid"],
    ["gann-fan", "Gann fan", 2, "", "fan"],
  ],
  Forecasting: [
    ["long", "Long position", 3, "", "position", "position"],
    ["short", "Short position", 3, "", "position", "position"],
    ["forecast", "Position forecast", 2, "", "line"],
    ["bars-pattern", "Bars pattern", 3, "", "bars"],
    ["ghost", "Ghost feed", 2, "", "bars", "path"],
    ["sector", "Sector", 3, "", "circles"],
  ],
  Volume: [
    ["avwap", "Anchored VWAP", 1, "", "curve"],
    ["volume-range", "Fixed range volume profile", 2, "", "volume"],
    ["volume-anchor", "Anchored volume profile", 1, "", "volume"],
  ],
  Measurement: [
    ["measure", "Price range", 2, "", "vertical"],
    ["date-range", "Date range", 2, "", "horizontal"],
    ["both-range", "Date and price range", 2, "", "rect"],
  ],
  Brushes: [
    ["brush", "Brush", 2, "", "curve", "stroke"],
    ["highlighter", "Highlighter", 2, "", "brush", "stroke"],
  ],
  Arrows: [
    ["arrow-marker", "Arrow marker", 2, "", "arrow"],
    ["arrow", "Arrow", 2, "", "arrow"],
    ["arrow-up", "Arrow mark up", 1, "", "arrow-up"],
    ["arrow-down", "Arrow mark down", 1, "", "arrow-down"],
  ],
  Shapes: [
    ["rect", "Rectangle", 2, "Alt+Shift+R", "rect"],
    ["rotated-rect", "Rotated rectangle", 3, "", "rect"],
    ["path", "Path", 2, "", "line", "path"],
    ["circle", "Circle", 2, "", "circles"],
    ["ellipse", "Ellipse", 2, "", "circles"],
    ["polyline", "Polyline", 3, "", "triangle", "path"],
    ["triangle", "Triangle", 3, "", "triangle"],
    ["arc", "Arc", 3, "", "curve"],
    ["curve", "Curve", 3, "", "curve"],
    ["double-curve", "Double curve", 4, "", "curve"],
  ],
  Annotations: [
    ["text", "Text", 1, "", "text", "text"],
    ["note", "Note", 1, "", "note", "text"],
    ["price-note", "Price note", 1, "", "note", "text"],
    ["pin", "Pin", 1, "", "pin", "optional"],
    ["table", "Table", 2, "", "grid", "table"],
    ["callout", "Callout", 2, "", "note", "text"],
    ["comment", "Comment", 1, "", "note", "text"],
    ["price-label", "Price label", 1, "", "note"],
    ["signpost", "Signpost", 1, "", "pin", "text"],
    ["flag", "Flag mark", 1, "", "flag", "optional"],
  ],
  Content: [
    ["image", "Image", 2, "", "image", "image"],
    ["post", "Post", 1, "", "note", "link"],
    ["idea", "Idea", 1, "", "note", "link"],
  ],
};

const icons = {
  wave: "M3 19l4-7 3 3 4-10 3 6 4-7",
  cursor: "M5 4l13 7-6 2-2 6z",
  line: "M5 19L19 5M5 17v4M19 3v4",
  horizontal: "M4 12h16M12 9v6",
  vertical: "M12 4v16M9 12h6",
  cross: "M4 12h16M12 4v16",
  channel: "M4 15L16 5M8 20L20 10",
  levels: "M4 6h16M4 12h16M4 18h16",
  fan: "M4 19L19 4M4 19l16-8M4 19h16",
  circles: "M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
  curve: "M4 18C7 3 13 21 20 6",
  grid: "M4 5h16v14H4zM4 12h16M12 5v14",
  position: "M4 5h16v14H4zM4 12h16M12 7v10",
  bars: "M5 8v11M12 4v13M19 6v12",
  volume: "M4 5h6M4 10h12M4 15h16M4 20h8",
  brush: "M5 16l9-10 5 4-9 9H5zM4 21h16",
  arrow: "M4 20L19 5M12 5h7v7",
  "arrow-up": "M12 20V5M6 11l6-6 6 6",
  "arrow-down": "M12 4v15M6 13l6 6 6-6",
  rect: "M4 5h16v14H4z",
  triangle: "M12 4l8 16H4z",
  text: "M5 6h14M12 6v13M9 19h6",
  note: "M4 5h16v12H9l-5 3zM8 9h8M8 13h5",
  pin: "M12 21s6-7 6-11a6 6 0 0 0-12 0c0 4 6 11 6 11zM12 10h.01",
  flag: "M5 21V4h14l-3 4 3 4H5",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M16 9h.01",
};

const svg = (key) => `<path d="${icons[key]}"/>`;
export const TOOLS = [
  { id: "cursor", label: "Cursor", icon: svg("cursor") },
  ...Object.entries(groups).flatMap(([group, defs]) =>
    defs.map(([id, label, points, shortcut, icon, input]) => ({
      id, label, points, shortcut, icon: svg(icon), input, group,
    })),
  ),
];
export const TOOL_BY_ID = Object.fromEntries(TOOLS.map((tool) => [tool.id, tool]));
export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618];
export const FIB_EXT_LEVELS = [0, 0.382, 0.618, 1, 1.272, 1.618, 2, 2.618, 4.236];

export const FIB_TOOL_IDS = new Set([
  "fib", "fib-extension", "fib-channel", "fib-fan",
  "fib-time", "fib-trend-time", "fib-circles", "fib-arcs", "fib-wedge",
]);

// Classic multi-color Fibonacci level palette (distinct per ratio, crisp on dark & light charts)
export const FIB_LEVEL_COLORS = Object.freeze({
  "-0.618": "#ff9800",
  "-0.272": "#ab47bc",
  "0": "#787b86",
  "0.236": "#f44336",
  "0.382": "#81c784",
  "0.5": "#4caf50",
  "0.618": "#009688",
  "0.65": "#26a69a",
  "0.705": "#26c6da",
  "0.786": "#64b5f6",
  "0.886": "#7e57c2",
  "1": "#787b86",
  "1.272": "#ff9800",
  "1.414": "#f44336",
  "1.618": "#2962ff",
  "2": "#00bcd4",
  "2.618": "#f44336",
  "3.618": "#9c27b0",
  "4.236": "#e91e63",
});

export const FIB_FALLBACK_PALETTE = Object.freeze([
  "#f44336", "#ff9800", "#81c784", "#4caf50", "#009688",
  "#26c6da", "#64b5f6", "#2962ff", "#9c27b0", "#e91e63",
]);

export function fibLevelColor(ratio, customColors = null, index = 0) {
  const key = String(ratio);
  const custom = customColors && typeof customColors === "object" ? customColors[key] : null;
  if (typeof custom === "string" && /^#[a-f0-9]{6}$/i.test(custom.trim())) return custom.trim().toLowerCase();
  if (FIB_LEVEL_COLORS[key]) return FIB_LEVEL_COLORS[key];
  return FIB_FALLBACK_PALETTE[Math.abs(index) % FIB_FALLBACK_PALETTE.length];
}

export const FIB_COLOR_PRESETS = Object.freeze({
  classic: {
    label: "Classic Rainbow",
    fibColorMode: "multi",
    fibBackground: true,
    levels: [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618],
    levelColors: {},
  },
  golden: {
    label: "Golden Zone",
    fibColorMode: "multi",
    fibBackground: true,
    levels: [0, 0.382, 0.5, 0.618, 0.65, 0.786, 1],
    levelColors: {
      "0": "#787b86",
      "0.382": "#64748b",
      "0.5": "#f5b301",
      "0.618": "#f59e0b",
      "0.65": "#f5b301",
      "0.786": "#38bdf8",
      "1": "#787b86",
    },
  },
  ote: {
    label: "ICT / OTE",
    fibColorMode: "multi",
    fibBackground: true,
    levels: [0, 0.5, 0.62, 0.705, 0.79, 1],
    levelColors: {
      "0": "#787b86",
      "0.5": "#94a3b8",
      "0.62": "#089981",
      "0.705": "#f5b301",
      "0.79": "#089981",
      "1": "#787b86",
    },
  },
  single: {
    label: "Single Color",
    fibColorMode: "single",
    fibBackground: true,
  },
});

export const TOOL_DEFAULT_COLORS = Object.freeze({
  fib: "#787b86",
  "fib-extension": "#787b86",
  "fib-channel": "#787b86",
  "fib-time": "#787b86",
  "fib-trend-time": "#787b86",
  "fib-fan": "#787b86",
  "fib-circles": "#787b86",
  "fib-arcs": "#787b86",
  "fib-wedge": "#787b86",
  "fib-spiral": "#2962ff",
  highlighter: "#f5b301",
  brush: "#00bcd4",
  "arrow-up": "#089981",
  "arrow-down": "#f23645",
  rect: "#089981",
  "rotated-rect": "#089981",
  triangle: "#9c27b0",
  polyline: "#9c27b0",
  "elliott-correction": "#ff9800",
  flag: "#f23645",
  pin: "#f23645",
  signpost: "#f5b301",
  "price-label": "#089981",
  "price-note": "#089981",
  post: "#9c27b0",
  idea: "#9c27b0",
});

export function defaultToolColor(type) {
  return TOOL_DEFAULT_COLORS[type] || "#2962ff";
}

export function parseFibLevels(raw) {
  const parts = String(raw ?? "")
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  const seen = new Set();
  const out = [];
  for (const p of parts) {
    const n = Number(p);
    if (!Number.isFinite(n) || n < -10 || n > 50) return null;
    if (!seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
    if (out.length >= 24) break;
  }
  return out.length ? out : null;
}

export function toolHelp(tool) {
  if (WAVE_LABELS[tool.id]) return `Click the origin, then the ends of waves ${WAVE_LABELS[tool.id].join("–")}.`;
  if (tool.input === "stroke") return "Drag on the chart to draw.";
  if (tool.input === "path") return "Click to add points. Double-click or press Enter to finish.";
  if (tool.input === "position") return "Click the entry, stop and target.";
  if (tool.id === "bars-pattern") return "Click the first and last source candle, then click where to place the copy.";
  if (tool.points === 1) return "Click the chart to place.";
  return `Click ${tool.points} points on the chart.`;
}
