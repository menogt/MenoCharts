// Security guardrails for Meno Charts (Desktop loopback isolation + Web Edition hardening).

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import dns from "node:dns";
import net from "node:net";
import os from "node:os";
import {
  SEALED_DEMO,
  MAX_INDICATORS_FULL,
  DEMO_LIMITS,
  BUILD_EDITION,
  DEFAULT_FEED_MODE,
  EDITION_LABEL,
} from "./build-edition.js";

export function editionInfo() {
  return {
    edition: BUILD_EDITION,
    defaultFeedMode: DEFAULT_FEED_MODE,
    editionLabel: EDITION_LABEL,
    demoMode: isWebMode() || isLimitedTest(),
    limitedTest: isLimitedTest(),
    webMode: isWebMode(),
  };
}

export const isLimitedTest = () => SEALED_DEMO || process.env.MENO_LIMITED_TEST === "1";

export const isDesktopDemo = () => isLimitedTest() && process.env.MENO_DESKTOP_DEMO === "1";

export const isWebMode = () =>
  process.env.MENO_WEB_MODE === "1" || process.env.MENO_PUBLIC_DEMO === "1" || (isLimitedTest() && !isDesktopDemo());

export function limitedLimits() {
  return {
    maxPanes: DEMO_LIMITS.maxPanes,
    maxIndicators: DEMO_LIMITS.maxIndicators,
    maxBars: DEMO_LIMITS.maxBars,
    allowCsvExport: DEMO_LIMITS.allowCsvExport,
    allowServerBacktest: DEMO_LIMITS.allowServerBacktest,
    expiresAt: process.env.MENO_TEST_EXPIRES || null,
  };
}

export function isTestExpired(nowMs = Date.now()) {
  if (!isLimitedTest()) return false;
  const raw = String(process.env.MENO_TEST_EXPIRES || "").trim();
  if (!raw) return false;
  const ts = /^\d+$/.test(raw) ? Number(raw) * (raw.length <= 10 ? 1000 : 1) : Date.parse(raw);
  return Number.isFinite(ts) && nowMs > ts;
}

function testGateKey() {
  const pass = String(process.env.MENO_TEST_PASSCODE || "");
  return createHash("sha256").update(`meno-test-gate:${pass}`).digest();
}

function signTestToken() {
  return createHmac("sha256", testGateKey()).update("meno_test_auth_v1").digest("hex");
}

export function verifyTestPasscode(input) {
  const expected = String(process.env.MENO_TEST_PASSCODE || "");
  if (!expected) return true;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(String(input || ""), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function hasValidTestCookie(req) {
  const pass = String(process.env.MENO_TEST_PASSCODE || "");
  if (!pass) return true;
  const raw = String(req.headers?.cookie || "");
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (name !== "meno_test_auth") continue;
    const expected = signTestToken();
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(val, "utf8");
    if (a.length === b.length && timingSafeEqual(a, b)) return true;
  }
  return false;
}

export function makeTestCookieHeader(req) {
  const token = signTestToken();
  const isHttps = String(req.headers?.["x-forwarded-proto"] || "").toLowerCase().includes("https");
  return `meno_test_auth=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${isHttps ? "; Secure" : ""}`;
}

function escHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

export function renderPasscodePage(errorMsg = "") {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Meno Charts · Demo Preview Access</title>
<link rel="icon" type="image/x-icon" href="/favicon.ico?v=1.5.0"><link rel="icon" type="image/png" href="/brand/meno-mark.png?v=1.5.0">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#131722;color:#d1d4dc;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}.box{width:min(380px,92vw);padding:28px;background:#1e222d;border:1px solid #2a2e39;border-radius:10px;box-shadow:0 12px 36px rgba(0,0,0,.45)}.logo{display:flex;align-items:center;gap:10px;margin-bottom:14px}.logo img{border-radius:6px}h1{font-size:17px;margin:0}p{color:#9ca3af;font-size:13px;margin:6px 0 18px}input{width:100%;box-sizing:border-box;height:38px;padding:0 12px;border-radius:6px;border:1px solid #2a2e39;background:#131722;color:#fff;font:inherit;margin-bottom:12px}button{width:100%;height:38px;border:0;border-radius:6px;background:#2962ff;color:#fff;font-weight:600;cursor:pointer}button:hover{filter:brightness(1.1)}.err{color:#f23645;font-size:12px;margin:0 0 12px}</style></head>
<body><form class="box" method="POST" action="/api/v1/test-unlock"><div class="logo"><img src="/brand/meno-mark.png?v=1.4.0" alt="" width="28" height="28"><div><h1>Meno Charts · Test Preview</h1></div></div><p>Enter the preview passcode shared with you to access the evaluation build.</p>${errorMsg ? `<p class="err">${escHtml(errorMsg)}</p>` : ""}<input type="password" name="passcode" placeholder="Preview passcode" autofocus required><button type="submit">Unlock Preview</button></form></body></html>`;
}

export function renderExpiredPage(expiresAt) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Meno Charts · Preview Expired</title>
<link rel="icon" type="image/x-icon" href="/favicon.ico?v=1.5.0"><link rel="icon" type="image/png" href="/brand/meno-mark.png?v=1.5.0">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#131722;color:#d1d4dc;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}.box{width:min(420px,92vw);padding:28px;background:#1e222d;border:1px solid #2a2e39;border-radius:10px;box-shadow:0 12px 36px rgba(0,0,0,.45);text-align:center}.logo{display:inline-flex;align-items:center;gap:10px;margin-bottom:10px}.logo img{border-radius:6px}h1{font-size:18px;margin:6px 0}p{color:#9ca3af;font-size:13px;margin:8px 0 0}</style></head>
<body><div class="box"><div class="logo"><img src="/brand/meno-mark.png?v=1.4.0" alt="" width="32" height="32"></div><h1>Test Preview Expired</h1><p>This temporary Meno Charts evaluation link ended${expiresAt ? ` (${escHtml(expiresAt)})` : ""}. Request a fresh link or the full Windows Desktop installer.</p></div></body></html>`;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata",
]);

function stripPort(hostHeader) {
  return String(hostHeader || "")
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, "")
    .replace(/^\[|\]$/g, "");
}

function lanAddresses(defaultHost) {
  if (!defaultHost || LOOPBACK_HOSTS.has(defaultHost)) return [];
  return Object.values(os.networkInterfaces())
    .flat()
    .filter(Boolean)
    .map((i) => String(i.address || "").toLowerCase());
}

function matchHostPattern(host, pattern) {
  const p = pattern.trim().toLowerCase();
  if (!p) return false;
  if (p === "*") return /^[a-z0-9.-]+$/.test(host);
  if (p.startsWith("*.")) {
    const suffix = p.slice(1); // ".example.com"
    return host.endsWith(suffix) && host.length > suffix.length;
  }
  return host === p;
}

export function isAllowedHost(req, defaultHost = "127.0.0.1") {
  const host = stripPort(req.headers?.host);
  if (!host) return false;
  if (LOOPBACK_HOSTS.has(host)) return true;

  const allowedEnv = String(process.env.ALLOWED_HOSTS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (allowedEnv.length) {
    return allowedEnv.some((pat) => matchHostPattern(host, pat));
  }
  if (isWebMode()) {
    return /^[a-z0-9.-]{1,253}$/.test(host) || net.isIP(host) !== 0;
  }
  return lanAddresses(defaultHost).includes(host);
}

export function isAllowedOrigin(req, { requireOrigin = false } = {}) {
  const origin = req.headers?.origin;
  if (!origin) return !requireOrigin;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (!["http:", "https:"].includes(parsed.protocol)) return false;
  if (parsed.host.toLowerCase() === String(req.headers?.host || "").toLowerCase()) {
    return true;
  }
  const extraOrigins = String(process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return extraOrigins.includes(parsed.origin.toLowerCase());
}

export function isLoopbackSocket(req) {
  const addr = String(req.socket?.remoteAddress || "");
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

// In Web / Demo mode, block BOTH reads and writes on host/private/admin/custom-JS/Pro-compute routes.
export function webBlocked(method, pathname) {
  const web = isWebMode();
  const limited = isLimitedTest();
  if (!web && !limited) return false;
  const m = String(method || "GET").toUpperCase();
  const p = String(pathname || "");

  // Always blocked for ALL methods (GET + writes) in both Web and Demo editions
  if (p === "/api/webhook-test") return true;
  if (p === "/api/events") return true;
  if (p === "/api/alerts" || p.startsWith("/api/alerts/")) return true;
  if (p === "/api/v1/alerts" || p.startsWith("/api/v1/alerts/")) return true;
  if (p === "/api/custom" || p.startsWith("/api/custom/")) return true;
  if (p === "/custom" || p.startsWith("/custom/")) return true;
  if (p === "/api/imports" || p.startsWith("/api/import/")) return true;
  if (p.startsWith("/api/v1/bridge/") && p !== "/api/v1/bridge/status" && p !== "/api/v1/bridge/ea") return true;
  if (p === "/api/drawing-image" || p.startsWith("/api/drawing-image/")) return true;

  if (limited) {
    if (p === "/api/backtest") return true;
    if (p === "/api/scan") return true;
    if (p === "/api/probe") return true;
    if (p === "/api/v1/backtest/optimize" || p === "/api/v1/backtest/portfolio") return true;
  }

  if (!web) return false; // Desktop Demo allows local loopback shutdown + sanitized SQLite state

  if (p === "/api/shutdown") return true;

  if (m === "GET" || m === "HEAD") return false;

  // All mutating endpoints blocked in Web / Web-Demo mode
  if (p === "/api/state" || p === "/api/v1/state") return true;
  if (p === "/api/data-sources" || p === "/api/data-sources/test") return true;
  if (
    p === "/api/v1/providers" ||
    p === "/api/v1/providers/routing" ||
    /^\/api\/v1\/providers\/[^/]+\/test$/.test(p)
  ) return true;
  if (p === "/api/v1/templates" || p.startsWith("/api/v1/templates/")) return true;
  if (p === "/api/v1/drawing-presets" || p.startsWith("/api/v1/drawing-presets/")) return true;
  return false;
}

export function sanitizeStateForEdition(state) {
  if (!state || typeof state !== "object" || Array.isArray(state)) return state;
  const limited = isLimitedTest();
  const maxPanes = limited ? DEMO_LIMITS.maxPanes : 16;
  const maxInd = limited ? DEMO_LIMITS.maxIndicators : MAX_INDICATORS_FULL;
  const maxBars = limited ? DEMO_LIMITS.maxBars : 50_000;
  const out = { ...state };
  if (Array.isArray(out.panes)) {
    const panes = limited ? out.panes.slice(0, maxPanes) : out.panes;
    out.panes = panes.map((pane) => {
      if (!pane || typeof pane !== "object") return pane;
      if (!Array.isArray(pane.indicators) || pane.indicators.length <= maxInd) return pane;
      return { ...pane, indicators: pane.indicators.slice(0, maxInd) };
    });
  }
  if (limited && typeof out.layout === "string" && !["1", "2v", "2h"].includes(out.layout)) {
    out.layout = "2v";
  }
  if (out.settings && typeof out.settings === "object" && Number(out.settings.bars) > maxBars) {
    out.settings = { ...out.settings, bars: maxBars };
  }
  return out;
}

export function isPrivateIp(ip) {
  const clean = String(ip || "").toLowerCase().replace(/^::ffff:/, "");
  const kind = net.isIP(clean);
  if (kind === 4) {
    const [a, b] = clean.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (kind === 6) {
    if (clean === "::" || clean === "::1") return true;
    if (/^f[cd][0-9a-f]{2}:/i.test(clean) || /^f[cd][0-9a-f]{0,2}$/i.test(clean.split(":")[0])) return true; // fc00::/7
    if (/^fe[89ab][0-9a-f]:/i.test(clean)) return true; // fe80::/10 link-local
    return false;
  }
  return true;
}

export async function assertSafeWebhookUrl(rawUrl, { webOnlyHttps = isWebMode(), lookup = null } = {}) {
  const s = String(rawUrl || "").trim();
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    throw Object.assign(new Error("Webhook must be a valid URL."), { status: 400 });
  }
  const allowedProtocols = webOnlyHttps ? ["https:"] : ["http:", "https:"];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw Object.assign(
      new Error(webOnlyHttps ? "Webhook must use https://." : "Webhook must be an http(s) URL."),
      { status: 400 },
    );
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw Object.assign(new Error("Webhook host cannot target localhost or internal networks."), { status: 400 });
  }

  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      throw Object.assign(new Error("Webhook IP cannot target private or loopback ranges."), { status: 400 });
    }
    return parsed.href;
  }

  const doLookup = lookup || ((h) => dns.promises.lookup(h, { all: true }));
  let addrs = [];
  try {
    addrs = await doLookup(host);
  } catch {
    if (process.env.QT_OFFLINE === "1") return parsed.href;
    throw Object.assign(new Error("Could not resolve webhook hostname."), { status: 400 });
  }
  if (!Array.isArray(addrs) || !addrs.length) {
    throw Object.assign(new Error("Could not resolve webhook hostname."), { status: 400 });
  }
  for (const entry of addrs) {
    if (isPrivateIp(entry?.address)) {
      throw Object.assign(new Error("Webhook resolved to a blocked private or loopback IP."), { status: 400 });
    }
  }
  return parsed.href;
}

export function maskAlertSecrets(alertObj) {
  if (!alertObj || typeof alertObj !== "object") return alertObj;
  if (!alertObj.webhook) return alertObj;
  let masked = "configured";
  try {
    const u = new URL(alertObj.webhook);
    masked = `${u.protocol}//${u.host}/•••`;
  } catch { /* keep generic mask */ }
  return { ...alertObj, webhook: masked };
}

export function securityHeaders(cspScriptHash = "") {
  const scriptSrc = cspScriptHash ? `'self' '${cspScriptHash}'` : "'self'";
  return {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy":
      `default-src 'self'; script-src ${scriptSrc}; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'`,
  };
}
