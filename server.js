#!/usr/bin/env node
// Meno Charts server. Node 18+ and nothing else: no npm install, no build step.
//   node server.js            start on http://localhost:3777 (or the next free port)
//   node server.js --open     start and open your browser
//   PORT=4000 node server.js  pick a port

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as data from "./lib/providers.js";
import * as feeds from "./lib/feeds.js";
import * as imports from "./lib/imports.js";
import * as alerts from "./lib/alerts.js";
import * as store from "./lib/store.js";
import * as info from "./lib/market-info.js";
import { registerIndicator, INDICATORS } from "./public/lib/indicators.js";
import { conditionFn, backtest, magnifierTf } from "./public/lib/backtest.js";
import { insideOf } from "./public/lib/broker-clock.js";
import { quantChecks } from "./public/lib/quant.js";
import { parseTf } from "./public/lib/series.js";
import { isStockPricePreview } from "./public/lib/feed-identity.js";
import { relaunchForProxy, proxyNote } from "./lib/proxy.js";
import { createEngine } from "./engine/index.js";
import { isPublicDemo, demoBlocked } from "./engine/demo-guard.js";
import {
  isWebMode,
  isLimitedTest,
  isTestExpired,
  hasValidTestCookie,
  makeTestCookieHeader,
  verifyTestPasscode,
  renderPasscodePage,
  renderExpiredPage,
  sanitizeStateForEdition,
  isAllowedHost,
  isAllowedOrigin,
  isLoopbackSocket,
  assertSafeWebhookUrl,
  securityHeaders,
} from "./engine/web-security.js";
import { RateLimiter } from "./engine/rate-limit.js";
import { compress, compressFile, encodingFor, isCompressible } from "./engine/compress.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, "public");
const CUSTOM = process.env.QT_CUSTOM_DIR ? path.resolve(process.env.QT_CUSTOM_DIR) : path.join(ROOT, "custom");
const VERSION = JSON.parse(
  fs.readFileSync(path.join(ROOT, "package.json"), "utf8"),
).version;
const HOST = process.env.HOST || "127.0.0.1";
const START_PORT = Number(process.env.PORT) || 3777;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
};

// ---------- helpers ----------
const httpError = (status, message) => Object.assign(new Error(message), { status });
const rateLimiter = new RateLimiter();
let cspHashCache = { mtime: -1, hash: "" };

function indexCspHash() {
  try {
    const file = path.join(PUBLIC, "index.html");
    const st = fs.statSync(file);
    if (st.mtimeMs !== cspHashCache.mtime) {
      const html = fs.readFileSync(file, "utf8");
      const m = /<script>([\s\S]*?LightweightCharts[\s\S]*?)<\/script>/.exec(html);
      const normalized = m ? m[1].replace(/\r\n?/g, "\n") : "";
      const hash = m ? `sha256-${createHash("sha256").update(normalized).digest("base64")}` : "";
      cspHashCache = { mtime: st.mtimeMs, hash };
    }
    return cspHashCache.hash;
  } catch {
    return "";
  }
}

function send(res, status, body, headers = {}) {
  const isStr = typeof body === "string" || Buffer.isBuffer(body);
  const all = {
    ...securityHeaders(indexCspHash()),
    "Content-Type": isStr ? "text/plain; charset=utf-8" : "application/json",
    "Cache-Control": "no-store",
    ...headers,
  };
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(isStr ? body : JSON.stringify(body) ?? "");
  const encoding = all["Content-Encoding"] ? "" : encodingFor(res.req, all["Content-Type"], bytes.length);
  if (isCompressible(all["Content-Type"])) all.Vary = "Accept-Encoding";
  const plain = () => {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(status, all);
    res.end(bytes);
  };
  if (!encoding) return plain();
  // Candles are asked for all the time and are different each time: compress them fast rather than small.
  compress(bytes, encoding, 4).then((out) => {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(status, { ...all, "Content-Encoding": encoding });
    res.end(out);
  }).catch(plain);
}

async function readBody(req, limit = 2e6) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit)
      throw Object.assign(new Error("Request too large"), { status: 413 });
    chunks.push(c);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw httpError(400, "The request body isn't valid JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw httpError(400, "The request body must be a JSON object");
  return body;
}

// A raw text body (CSV imports), up to `limit` bytes.
async function readText(req, limit = 300e6) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw httpError(413, `The file is over ${Math.round(limit / 1e6)} MB`);
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const DRAWING_IMAGES = path.join(store.DATA_DIR, "drawing-images");
const IMAGE_TYPES = ["png", "jpg", "webp"];

async function saveDrawingImage(req, res) {
  const limit = 5 * 1024 * 1024;
  if (Number(req.headers["content-length"]) > limit) throw httpError(413, "Image must be 5 MB or smaller.");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw httpError(413, "Image must be 5 MB or smaller.");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  const ext = bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ? "png"
    : bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex")) ? "jpg"
      : bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP" ? "webp" : null;
  if (!ext) throw httpError(400, "Choose a PNG, JPEG or WebP image.");
  const id = createHash("sha256").update(bytes).digest("hex");
  fs.mkdirSync(DRAWING_IMAGES, { recursive: true });
  fs.writeFileSync(path.join(DRAWING_IMAGES, `${id}.${ext}`), bytes);
  return send(res, 201, { id });
}

// The server verifies Host + Origin; writes need the x-qt header so cross-site forms can't drive the terminal.
// (Exception: HTML form POST /api/v1/test-unlock is checked with same-origin + passcode.)
function allowed(req, pathname = "") {
  if (!isAllowedHost(req, HOST)) return false;
  if (!isAllowedOrigin(req)) return false;
  if (req.method !== "GET" && req.method !== "HEAD") {
    if (pathname === "/api/v1/test-unlock" && isLimitedTest()) return true;
    if (req.headers["x-qt"] !== "1") return false;
  }
  return true;
}

function lanAddresses() {
  if (HOST === "127.0.0.1" || HOST === "localhost") return [];
  return Object.values(os.networkInterfaces())
    .flat()
    .filter(Boolean)
    .map((i) => i.address);
}

function serveStatic(req, res, baseDir, rel) {
  const file = path.normalize(path.join(baseDir, rel));
  if (!file.startsWith(baseDir + path.sep)) return send(res, 403, "Forbidden");
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, "Not found");
    const etag = `W/"${st.size.toString(16)}-${Math.trunc(st.mtimeMs).toString(16)}"`;
    const cacheControl = rel.startsWith("vendor/") || rel.startsWith("fonts/")
      ? "public, max-age=86400"
      : "no-cache";
    const headers = {
      ...securityHeaders(indexCspHash()),
      "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
      "Cache-Control": cacheControl,
      ETag: etag,
    };
    const type = headers["Content-Type"], encoding = encodingFor(req, type, st.size);
    if (isCompressible(type)) headers.Vary = "Accept-Encoding";
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, headers);
      return res.end();
    }
    const plain = () => {
      if (res.headersSent || res.destroyed) return;
      res.writeHead(200, headers);
      if (req.method === "HEAD") return res.end();
      fs.createReadStream(file).pipe(res);
    };
    if (!encoding) return plain();
    compressFile(file, etag, encoding, () => fs.promises.readFile(file)).then((out) => {
      if (res.headersSent || res.destroyed) return;
      res.writeHead(200, { ...headers, "Content-Encoding": encoding, "Content-Length": out.length });
      res.end(req.method === "HEAD" ? undefined : out);
    }).catch(plain);
  });
}

// ---------- custom indicators (JS plugins in /custom) ----------
const slug = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60) || "indicator";
const customErrors = {};

function listCustom() {
  fs.mkdirSync(CUSTOM, { recursive: true });
  return fs
    .readdirSync(CUSTOM)
    .filter((f) => f.endsWith(".js"))
    .map((f) => ({
      file: f,
      id: `custom:${f.replace(/\.js$/, "")}`,
      mtime: fs.statSync(path.join(CUSTOM, f)).mtimeMs,
      error: customErrors[f] || null,
    }));
}

async function loadCustom(file) {
  try {
    const full = path.join(CUSTOM, file);
    const mod = await import(
      `${pathToFileURL(full).href}?v=${fs.statSync(full).mtimeMs}`
    );
    registerIndicator({
      ...mod.default,
      id: `custom:${file.replace(/\.js$/, "")}`,
    });
    delete customErrors[file];
  } catch (e) {
    customErrors[file] = e.message;
  }
}

// ---------- server-sent events (alerts pop up in the browser) ----------
const clients = new Set();
function broadcast(type, payload) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of clients) res.write(msg);
}
alerts.onFire((e) => broadcast("alert", e));
setInterval(() => {
  for (const res of clients) res.write(": keep-alive\n\n");
}, 25000).unref();

async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k], k);
      }
    }),
  );
  return out;
}

// ---------- Meno Engine (/api/v1/* + multiplexed /api/v1/ws) ----------
let activePort = START_PORT;
const engine = createEngine({
  onStateMoved: () => broadcast("state", {}), // windows take over the moved drawings
  dataDir: store.DATA_DIR,
  rootDir: ROOT,
  portFn: () => activePort,
  version: VERSION,
  allowRequest: allowed,
  readBody,
  send,
});

// ---------- routes ----------
async function handle(req, res) {
  const url = new URL(req.url, "http://localhost");
  let p;
  try {
    p = decodeURIComponent(url.pathname);
  } catch {
    return send(res, 400, "Bad URL");
  }
  if (!allowed(req, p))
    return send(
      res,
      403,
      "Forbidden: Meno Charts only answers to this computer.",
    );
  const q = Object.fromEntries(url.searchParams);

  const publicGateAsset = p === "/api/v1/health" || p === "/favicon.ico" || p === "/manifest.json" || p.startsWith("/brand/");
  if (!publicGateAsset && isTestExpired()) {
    if (p.startsWith("/api/")) return send(res, 410, { error: "This Meno Charts test preview has expired." });
    res.writeHead(410, { ...securityHeaders(indexCspHash()), "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(renderExpiredPage(process.env.MENO_TEST_EXPIRES));
  }

  if (p === "/api/v1/test-unlock" && req.method === "POST" && isLimitedTest()) {
    const rlUnlock = rateLimiter.check(req, p);
    const ctype = String(req.headers["content-type"] || "");
    if (!rlUnlock.allowed) {
      if (ctype.includes("application/json")) {
        return send(res, 429, { error: "Too many unlock attempts. Please slow down." }, { "Retry-After": String(rlUnlock.retryAfterSec) });
      }
      res.writeHead(429, { ...securityHeaders(indexCspHash()), "Content-Type": "text/html; charset=utf-8", "Retry-After": String(rlUnlock.retryAfterSec), "Cache-Control": "no-store" });
      return res.end(renderPasscodePage("Too many unlock attempts. Please wait a few minutes."));
    }
    const raw = await readText(req, 4096);
    let code = "";
    if (ctype.includes("application/json")) {
      try { code = String(JSON.parse(raw)?.passcode || ""); } catch { code = ""; }
    } else {
      code = String(new URLSearchParams(raw).get("passcode") || "");
    }
    if (!verifyTestPasscode(code)) {
      if (ctype.includes("application/json")) return send(res, 401, { error: "Invalid passcode." });
      res.writeHead(401, { ...securityHeaders(indexCspHash()), "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(renderPasscodePage("Incorrect passcode. Please try again."));
    }
    const cookie = makeTestCookieHeader(req);
    if (ctype.includes("application/json")) return send(res, 200, { ok: true }, { "Set-Cookie": cookie });
    res.writeHead(302, { ...securityHeaders(indexCspHash()), "Set-Cookie": cookie, Location: "/", "Cache-Control": "no-store" });
    return res.end();
  }

  if (!publicGateAsset && isLimitedTest() && process.env.MENO_TEST_PASSCODE && !hasValidTestCookie(req)) {
    if (p.startsWith("/api/")) return send(res, 401, { error: "Passcode required." });
    res.writeHead(401, { ...securityHeaders(indexCspHash()), "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(renderPasscodePage());
  }

  if (!p.startsWith("/api/")) {
    if (p === "/" || p === "/index.html")
      return serveStatic(req, res, PUBLIC, "index.html");
    if (p.startsWith("/custom/")) {
      if (demoBlocked(req.method, p)) return send(res, 403, "Disabled in web mode.");
      return serveStatic(req, res, CUSTOM, p.slice(8));
    }
    return serveStatic(req, res, PUBLIC, p.slice(1));
  }

  try {
    if (demoBlocked(req.method, p)) return send(res, 403, { error: "Disabled in web mode." });
    const rl = rateLimiter.check(req, p);
    if (!rl.allowed) {
      return send(res, 429, { error: "Too many requests. Please slow down." }, { "Retry-After": String(rl.retryAfterSec) });
    }
    if (p.startsWith("/api/v1/")) return await engine.handleHttp(req, res, p, q);
    if (p === "/api/drawing-image" && req.method === "POST") return await saveDrawingImage(req, res);
    if (["GET", "HEAD"].includes(req.method) && p.startsWith("/api/drawing-image/")) {
      const id = p.slice("/api/drawing-image/".length);
      if (!/^[a-f0-9]{64}$/.test(id)) return send(res, 404, "Image not found");
      const file = IMAGE_TYPES.map((ext) => `${id}.${ext}`).find((name) => fs.existsSync(path.join(DRAWING_IMAGES, name)));
      if (!file) return send(res, 404, "Image not found");
      res.setHeader("X-Content-Type-Options", "nosniff");
      return serveStatic(req, res, DRAWING_IMAGES, file);
    }
    if (p === "/api/health") {
      const demo = isPublicDemo();
      return send(res, 200, {
        ok: true,
        app: "meno-charts",
        ...(demo ? { demoMode: true } : { root: ROOT, node: process.version, platform: process.platform }),
        version: VERSION,
        providers: data.health,
        feeds: demo ? [] : feeds.configured(),
        yahoo: data.yahooAvailable() ? "available" : "rate limited",
        alerts: demo ? 0 : alerts.list().filter((a) => a.active).length,
      });
    }
    if (p === "/api/probe") return send(res, 200, await data.probeAll());
    if (p === "/api/data-sources") {
      if (req.method === "GET") return send(res, 200, data.dataSources());
      if (req.method === "PUT") {
        const body = await readBody(req, 8192);
        if (body.routing && typeof body.routing === "object") feeds.saveRouting(body.routing);
        if (body.oanda && typeof body.oanda === "object") {
          feeds.saveOanda(body.oanda.token, body.oanda.account);
          data.resetSourceCheck("oanda");
        }
        return send(res, 200, data.dataSources());
      }
    }
    if (p === "/api/data-sources/test" && req.method === "POST") {
      const { id } = await readBody(req, 4096);
      return send(res, 200, await data.testDataSource(id));
    }
    if (p === "/api/resolve")
      return send(res, 200, await data.resolve(q.symbol));
    if (p === "/api/search") return send(res, 200, await data.search(q.q));
    if (p === "/api/spread") return send(res, 200, await data.getSpread(q.symbol));
    if (p === "/api/candles") {
      if (isLimitedTest() && q.before !== undefined && q.before !== "") {
        return send(res, 403, { error: "Historical scroll-back beyond 1,500 bars is disabled in Demo Edition." });
      }
      const cap = isLimitedTest() ? 1500 : isWebMode() ? 5000 : 50_000;
      const lim = Math.max(10, Math.min(Number(q.limit) || 1500, cap));
      return send(
        res,
        200,
        await data.getCandles(q.symbol, q.tf || "1D", lim, { history: q.chart === "1", retry: q.retry === "1", provider: q.provider }),
      );
    }
    if (p === "/api/quotes")
      return send(
        res,
        200,
        await data.getQuotes(
          (q.symbols || "").split(",").filter(Boolean).slice(0, 200),
        ),
      );
    if (p === "/api/calendar")
      return send(res, 200, await data.economicCalendar());
    if (p === "/api/earnings") return send(res, 200, await info.earnings(Number(q.days) || 5));
    if (p === "/api/dividends") return send(res, 200, await info.dividends(Number(q.days) || 5));
    if (p === "/api/news") return send(res, 200, await info.news(q.symbol));
    if (p === "/api/financials") return send(res, 200, await info.financials(q.symbol, q.frequency));
    if (p === "/api/screener") {
      const u = q.universe || "crypto";
      const rows =
        u === "crypto"
          ? await data.cryptoScreener()
          : u === "india"
            ? await data.indiaScreener()
            : await data.nasdaqScreener(u === "etf" ? "etf" : "stocks");
      return send(res, 200, rows);
    }
    if (p === "/api/scan" && req.method === "POST") {
      const body = await readBody(req);
      if (!Array.isArray(body.symbols) || !Array.isArray(body.rules ?? []))
        throw httpError(400, "Send { symbols: [...], rules: [...] }");
      const symbols = body.symbols.slice(0, 150);
      const rules = body.rules || [];
      const results = await mapLimit(symbols, 4, async (symbol) => {
        try {
          const { candles } = await data.getCandles(
            symbol,
            body.tf || "1D",
            400,
          );
          const make = conditionFn(candles, body.indicators || {});
          const i = candles.length - 1;
          const passes = rules.map((r) => make(r)(i));
          return {
            symbol,
            pass: passes.every(Boolean),
            passes,
            close: candles[i].close,
          };
        } catch (e) {
          return { symbol, error: e.message };
        }
      });
      return send(res, 200, results);
    }
    // The strategy tester on the server, for your own code (docs/api.md). Same rule format as the tester.
    if (p === "/api/backtest" && req.method === "POST") {
      const body = await readBody(req);
      const strategy = body.strategy;
      if (!body.symbol || !strategy || typeof strategy !== "object" || Array.isArray(strategy))
        throw httpError(400, "Send { symbol, tf, strategy: { indicators, entryLong, exitLong, ... } }");
      const tf = body.tf || "1D";
      const { symbol, provider, candles, feed } = await data.getCandles(body.symbol, tf, body.limit || 1500);
      if (isStockPricePreview(feed)) throw httpError(422, "The strategy tester needs full candles. Try 1D or wait for the full stock feed.");
      if (candles.length < 2) throw httpError(422, "Not enough bars to test on");
      let subBars = null;
      if (strategy.intrabar === "magnifier") {
        const sec = parseTf(tf).seconds;
        const span = candles.at(-1).time - candles[0].time + sec;
        const m = magnifierTf(sec, span);
        if (m) {
          const r = await data.getCandles(symbol, m.tf, Math.ceil(span / m.seconds) + 10);
          if (isStockPricePreview(r.feed)) throw httpError(422, "The bar magnifier needs full candles at the lower interval.");
          subBars = insideOf(tf, r.candles, r.feed).filter((c) => c.time >= candles[0].time && c.time < candles.at(-1).time + sec);
        }
      }
      let r, q;
      try {
        r = backtest(candles, strategy, { subBars });
        if (body.quantChecks) q = quantChecks(candles, strategy, { subBars });
      } catch (e) {
        throw httpError(400, e.message);
      }
      return send(res, 200, {
        symbol,
        tf,
        provider,
        bars: candles.length,
        from: candles[0].time,
        to: candles.at(-1).time,
        stats: r.stats,
        trades: r.trades,
        ...(body.equity ? { equity: r.equity } : {}),
        ...(q
          ? {
              quantChecks: {
                passed: q.passed,
                total: q.gates.length,
                gates: q.gates.map(({ label, value, pass }) => ({ label, value, pass })),
                walkForward: q.walkForward,
                monteCarlo: q.monteCarlo,
              },
            }
          : {}),
      });
    }
    // Your own data files (lib/imports.js): bars chart as CSV:<NAME>; a signal becomes an indicator.
    if (p === "/api/imports") return send(res, 200, imports.listImports());
    if (p === "/api/import/bars" && req.method === "POST")
      return send(res, 200, imports.importBars(q.name, await readText(req)));
    if (p === "/api/import/signal" && req.method === "POST") {
      if (!isLoopbackSocket(req)) return send(res, 403, { error: "Signal indicator import is restricted to loopback connections." });
      const name = imports.cleanName(q.name);
      const sig = imports.parseSignals(await readText(req, 100e6));
      const file = `signal-${name.toLowerCase()}.js`;
      const full = path.join(CUSTOM, file);
      fs.mkdirSync(CUSTOM, { recursive: true });
      const before = fs.existsSync(full) ? fs.readFileSync(full, "utf8") : null;
      fs.writeFileSync(full, imports.signalIndicatorSource(name, sig, q.name));
      await loadCustom(file);
      const error = customErrors[file];
      if (error) {
        if (before == null) fs.rmSync(full, { force: true });
        else fs.writeFileSync(full, before);
        delete customErrors[file];
        throw httpError(400, error);
      }
      const id = `custom:${file.replace(/\.js$/, "")}`;
      return send(res, 200, { ok: true, name, id, file, rows: sig.rows, changes: sig.changes.length, from: sig.from, to: sig.to, strategy: imports.signalStrategy(id) });
    }
    if (p === "/api/indicators")
      return send(
        res,
        200,
        INDICATORS.map((d) => ({
          id: d.id,
          name: d.name,
          inputs: (d.inputs || []).map(({ key, type, default: def, options }) => ({ key, type, default: def, ...(options ? { options } : {}) })),
          outputs: (d.outputs || []).map((o) => o.key),
        })),
      );
    if (p === "/api/state") {
      if (req.method === "GET") return send(res, 200, isPublicDemo() ? {} : sanitizeStateForEdition(engine.stateDb.getState()));
      if (req.method === "PUT") {
        const patch = sanitizeStateForEdition(await readBody(req, 20e6));
        return send(res, 200, sanitizeStateForEdition(engine.stateDb.patchState(patch)));
      }
    }
    if (p === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write("retry: 3000\n\n");
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }
    if (p === "/api/alerts") {
      if (req.method === "GET") return send(res, 200, alerts.publicList());
      if (req.method === "POST")
        return send(res, 200, await alerts.add(await readBody(req)));
    }
    if (p === "/api/alerts/log") return send(res, 200, alerts.history());
    if (p === "/api/alerts/check" && req.method === "POST") {
      await alerts.evaluate();
      return send(res, 200, { ok: true });
    }
    if (p.startsWith("/api/alerts/")) {
      const id = p.split("/")[3];
      if (req.method === "DELETE") {
        alerts.remove(id);
        return send(res, 200, { ok: true });
      }
      if (req.method === "PATCH")
        return send(res, 200, await alerts.update(id, await readBody(req)));
    }
    if (p === "/api/webhook-test" && req.method === "POST") {
      const { url: hook } = await readBody(req);
      const safeUrl = await assertSafeWebhookUrl(hook);
      const r = await fetch(safeUrl, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "Meno Charts test alert",
          content: "Meno Charts test alert",
        }),
        signal: AbortSignal.timeout(10000),
      });
      return send(res, 200, { ok: r.ok, status: r.status });
    }
    if (p === "/api/custom") {
      if (req.method === "GET") return send(res, 200, listCustom());
      if (req.method === "POST") {
        if (!isLoopbackSocket(req)) return send(res, 403, { error: "Custom indicator writes are restricted to loopback connections." });
        let { name, code } = await readBody(req);
        code = String(code || "");
        // Agents often write CommonJS; it means the same thing, so take it.
        if (!/export\s+default/.test(code) && /module\.exports\s*=/.test(code))
          code = code.replace(/module\.exports\s*=/, "export default");
        if (!/export\s+default/.test(code))
          throw httpError(
            400,
            /\/\/\s*@version|^\s*(indicator|study|strategy)\s*\(/m.test(code)
              ? "This is Pine Script. Meno Charts indicators are JavaScript, so it can't run as is. Ask your Claude or Codex: \"turn this Pine Script into a Meno Charts custom indicator\" and paste the code it writes here, or let it save the file for you."
              : "The file must `export default { name, calc(bars, params, ta) { ... } }`. Start from the template (New indicator), or ask your Claude or Codex to write it in the format in docs/custom-indicators.md.",
          );
        const file = `${slug(name)}.js`;
        const full = path.join(CUSTOM, file);
        fs.mkdirSync(CUSTOM, { recursive: true });
        const before = fs.existsSync(full) ? fs.readFileSync(full, "utf8") : null;
        fs.writeFileSync(full, code);
        await loadCustom(file);
        const error = customErrors[file];
        if (error) {
          // Refused: put back what was there (or nothing), so a broken save never replaces a working file.
          // The refused code never registered, so the working version is still the one loaded.
          if (before == null) fs.rmSync(full, { force: true });
          else fs.writeFileSync(full, before);
          delete customErrors[file];
          return send(res, 400, { error, file });
        }
        return send(res, 200, { ok: true, file, id: `custom:${file.replace(/\.js$/, "")}` });
      }
    }
    if (p.startsWith("/api/custom/") && req.method === "DELETE") {
      if (!isLoopbackSocket(req)) return send(res, 403, { error: "Custom indicator deletion is restricted to loopback connections." });
      const file = path.basename(p.slice(12));
      fs.rmSync(path.join(CUSTOM, file), { force: true });
      return send(res, 200, { ok: true });
    }
    if (p === "/api/shutdown" && req.method === "POST") {
      if (isWebMode() || !isLoopbackSocket(req)) {
        return send(res, 403, { error: "Shutdown disabled." });
      }
      // Lets the installer stop a running copy before updating it, on any OS.
      engine.close({ closeDbs: true });
      send(res, 200, { ok: true });
      setTimeout(() => process.exit(0), 100);
      return;
    }
    return send(res, 404, { error: "Unknown endpoint" });
  } catch (e) {
    // Upstream failures are a bad gateway, whatever status the provider used.
    const code = e.upstream ? 502 : e.status >= 400 && e.status < 600 ? e.status : 500;
    const message = code === 500 && isWebMode() ? "Internal server error" : e.message;
    return send(res, code, { error: message });
  }
}

// ---------- start ----------
function openBrowser(url) {
  const cmd =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", '""', url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd[0], cmd[1], { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  } catch {
    /* no desktop: the URL is printed anyway */
  }
}

export function start(port = START_PORT, tries = 20) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      handle(req, res).catch((e) => {
        if (!res.headersSent) send(res, 500, { error: isWebMode() ? "Internal server error" : e.message });
      });
    });
    server.once("close", () => {
      try { rateLimiter.close(); } catch {}
      try { engine.close(); } catch {}
    });
    server.once("error", (e) => {
      if (e.code === "EADDRINUSE" && tries > 0)
        resolve(start(port + 1, tries - 1));
      else reject(e);
    });
    server.listen(port, HOST, () => {
      activePort = server.address()?.port ?? port;
      engine.attach(server);
      resolve({ server, port: activePort });
    });
  });
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const relaunched = isMain ? relaunchForProxy() : null;
if (relaunched) process.exit(await relaunched);
if (isMain) {
  if (!isWebMode()) {
    for (const c of listCustom()) await loadCustom(c.file);
    alerts.start();
  }
  const { port } = await start();
  const url = `http://localhost:${port}`;
  console.log(
    `\n  Meno Charts ${VERSION} is running\n\n  Open:  ${url}\n  Stop:  Ctrl+C\n  Data:  ${store.DATA_DIR}\n`,
  );
  if (proxyNote()) console.log(`  ${proxyNote()}\n`);
  if (HOST !== "127.0.0.1" && HOST !== "localhost")
    console.log(
      `  Also on your network: ${lanAddresses()
        .filter((a) => a.includes(".") && a !== "127.0.0.1")
        .map((a) => `http://${a}:${port}`)
        .join("  ")}\n`,
    );
  if (process.argv.includes("--open") || process.env.QT_OPEN === "1")
    openBrowser(url);
  const bye = () => {
    engine.close({ closeDbs: true });
    console.log("\n  Stopped.");
    process.exit(0);
  };
  process.on("SIGINT", bye);
  process.on("SIGTERM", bye);
}
