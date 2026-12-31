// Thin wrapper over the local server. Writes carry the x-qt header the server requires.
async function req(method, url, body, signal) {
  const res = await fetch(url, {
    method,
    signal,
    headers:
      body !== undefined
        ? { "Content-Type": "application/json", "x-qt": "1" }
        : { "x-qt": "1" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) throw Object.assign(new Error(data?.error || data || `HTTP ${res.status}`), { status: res.status, data });
  return data;
}

export const api = {
  get: (u) => req("GET", u),
  post: (u, b) => req("POST", u, b ?? {}),
  put: (u, b) => req("PUT", u, b ?? {}),
  patch: (u, b) => req("PATCH", u, b ?? {}),
  del: (u) => req("DELETE", u),
  candles: (symbol, tf, limit = 3000, { chart = false, retry = false, signal, provider, before, after, fetch: fetchOlder = false, extended = false } = {}) =>
    req(
      "GET",
      `/api/v1/candles?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(tf)}&limit=${limit}${chart ? "&chart=1" : ""}${retry ? "&retry=1" : ""}${provider ? "&provider=" + encodeURIComponent(provider) : ""}${before != null ? "&before=" + encodeURIComponent(before) : ""}${after != null ? "&after=" + encodeURIComponent(after) : ""}${fetchOlder ? "&fetch=1" : ""}${extended ? "&extended=1" : ""}`,
      undefined, signal,
    ),
  orderbook: (symbol, depth = 15) =>
    req("GET", `/api/v1/orderbook?symbol=${encodeURIComponent(symbol)}&depth=${depth}`),
  sessions: (symbol, at) =>
    req("GET", `/api/v1/sessions?symbol=${encodeURIComponent(symbol)}${at != null ? "&at=" + encodeURIComponent(at) : ""}`),
  providers: () => req("GET", "/api/v1/providers"),
  templates: async () => {
    if (globalThis.window?.app?.demoMode && typeof localStorage !== "undefined") {
      try { return JSON.parse(localStorage.getItem("meno-demo-templates") || "[]") || []; } catch { return []; }
    }
    return req("GET", "/api/v1/templates");
  },
  saveTemplate: async (name, indicators) => {
    if (globalThis.window?.app?.demoMode && typeof localStorage !== "undefined") {
      const list = JSON.parse(localStorage.getItem("meno-demo-templates") || "[]") || [];
      const item = { id: `tpl_${Date.now().toString(36)}`, name, indicators, createdAt: Date.now(), updatedAt: Date.now() };
      list.unshift(item);
      localStorage.setItem("meno-demo-templates", JSON.stringify(list.slice(0, 30)));
      return item;
    }
    return req("POST", "/api/v1/templates", { name, indicators });
  },
  deleteTemplate: async (id) => {
    if (globalThis.window?.app?.demoMode && typeof localStorage !== "undefined") {
      const list = (JSON.parse(localStorage.getItem("meno-demo-templates") || "[]") || []).filter((t) => t.id !== id);
      localStorage.setItem("meno-demo-templates", JSON.stringify(list));
      return { ok: true };
    }
    return req("DELETE", `/api/v1/templates/${encodeURIComponent(id)}`);
  },
  drawingPresets: async () => {
    if (globalThis.window?.app?.demoMode && typeof localStorage !== "undefined") {
      try { return JSON.parse(localStorage.getItem("meno-demo-presets") || "[]") || []; } catch { return []; }
    }
    return req("GET", "/api/v1/drawing-presets");
  },
  saveDrawingPreset: async (name, style) => {
    if (globalThis.window?.app?.demoMode && typeof localStorage !== "undefined") {
      const list = JSON.parse(localStorage.getItem("meno-demo-presets") || "[]") || [];
      const item = { id: `dpr_${Date.now().toString(36)}`, name, style, updatedAt: Date.now() };
      list.unshift(item);
      localStorage.setItem("meno-demo-presets", JSON.stringify(list.slice(0, 30)));
      return item;
    }
    return req("POST", "/api/v1/drawing-presets", { name, style });
  },
  deleteDrawingPreset: async (id) => {
    if (globalThis.window?.app?.demoMode && typeof localStorage !== "undefined") {
      const list = (JSON.parse(localStorage.getItem("meno-demo-presets") || "[]") || []).filter((p) => p.id !== id);
      localStorage.setItem("meno-demo-presets", JSON.stringify(list));
      return { ok: true };
    }
    return req("DELETE", `/api/v1/drawing-presets/${encodeURIComponent(id)}`);
  },
  quotes: (symbols) =>
    req("GET", `/api/quotes?symbols=${encodeURIComponent(symbols.join(","))}`),
  search: (q) => req("GET", `/api/search?q=${encodeURIComponent(q)}`),
};

export function download(name, content, type = "text/csv") {
  const blob =
    content instanceof Blob ? content : new Blob([content], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

export function fmtPrice(v) {
  if (v == null || !Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  if (a >= 1e6) return fmtNum(v);
  const d = a >= 1000 ? 2 : a >= 1 ? (a >= 100 ? 2 : 4) : a >= 0.01 ? 6 : 8;
  return v.toLocaleString(undefined, {
    minimumFractionDigits: Math.min(d, 2),
    maximumFractionDigits: d,
  });
}

export function fmtNum(v, d = 2) {
  if (v == null || !Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  if (a >= 1e12) return `${(v / 1e12).toFixed(2)}T`;
  if (a >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (a >= 1e4) return `${(v / 1e3).toFixed(1)}K`;
  return v.toFixed(d);
}

export const fmtPct = (v) =>
  v == null || !Number.isFinite(v)
    ? "—"
    : `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
export const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export function safeHttpUrl(u) {
  try {
    const parsed = new URL(String(u || ""));
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "";
  } catch {
    return "";
  }
}
export function safeColor(c, fallback = "#2962ff") {
  const s = String(c || "").trim();
  if (/^#[0-9a-f]{3,8}$/i.test(s) || /^rgba?\(\s*[0-9.,\s%]+\s*\)$/i.test(s)) return s;
  return fallback;
}
// "BINANCE:BTCUSDT" -> "BTCUSDT"; a spread "SPREAD:BINANCE:BTCUSDT / BINANCE:ETHUSDT" -> "BTCUSDT/ETHUSDT".
export const ticker = (id) => {
  const s = String(id || "");
  if (s.startsWith("SPREAD:")) return s.slice(7).split(" ").map((x) => (x.includes(":") ? x.split(":").pop() : x)).join("");
  return s.split(":").pop();
};
export const exchange = (id) => String(id || "").split(":")[0];
