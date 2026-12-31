// Zero-dependency sliding-window per-IP rate limiter for Web Edition.

import net from "node:net";
import { isWebMode } from "./web-security.js";

const COMPUTE_PATHS = new Set([
  "/api/backtest",
  "/api/scan",
  "/api/probe",
  "/api/v1/backtest/optimize",
  "/api/v1/backtest/portfolio",
]);

// "203.0.113.7", "203.0.113.7:51234", "[2001:db8::1]:443", "::ffff:203.0.113.7" -> the plain address, or "".
function parseIp(raw) {
  let s = String(raw || "").trim().replace(/^"|"$/g, "");
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(s);
  if (bracketed) s = bracketed[1];
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(s)) s = s.slice(0, s.lastIndexOf(":"));
  s = s.replace(/^::ffff:(?=\d+\.)/i, "").replace(/%.*$/, "");
  return net.isIP(s) ? s.toLowerCase() : "";
}

// One visitor usually has a whole IPv6 /64 to pick addresses from, so that is what gets counted.
function limitKey(ip) {
  if (net.isIP(ip) !== 6) return ip;
  const [head, tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

// Who is asking, as far as it can be trusted. A visitor can send any X-Forwarded-For they like; proxies
// add the address they saw to its end (Nginx only when told to, see the documentation). So only the last entries, the ones our own proxies added, count:
//   TRUST_PROXY=1            one proxy in front (Nginx, Caddy, a tunnel): the last entry
//   TRUST_PROXY=2            two in front (say Cloudflare, then Nginx): the one before it, and so on
//   CLIENT_IP_HEADER=name    with TRUST_PROXY: a header the proxy always sets itself, like cf-connecting-ip
export function clientIp(req) {
  const socket = parseIp(req.socket?.remoteAddress) || "local";
  const hops = Math.floor(Number(process.env.TRUST_PROXY));
  if (!(hops >= 1)) return limitKey(socket);
  const header = String(process.env.CLIENT_IP_HEADER || "").trim().toLowerCase();
  if (header) return limitKey(parseIp(req.headers?.[header]) || socket);
  const chain = String(req.headers?.["x-forwarded-for"] || "").split(",").map((s) => s.trim()).filter(Boolean);
  return limitKey(parseIp(chain.at(-hops)) || socket);
}

export function bucketFor(method, pathname) {
  if (pathname === "/api/v1/test-unlock") return { name: "unlock", limit: 10, windowMs: 300_000 };
  if (COMPUTE_PATHS.has(pathname)) return { name: "compute", limit: 12, windowMs: 60_000 };
  if (method !== "GET" && method !== "HEAD") return { name: "write", limit: 30, windowMs: 60_000 };
  return { name: "api", limit: 180, windowMs: 60_000 };
}

export class RateLimiter {
  constructor({ enabled = null } = {}) {
    this.enabledOverride = enabled;
    this.hits = new Map(); // `${ip}|${bucket}` -> number[]
    this._timer = setInterval(() => this.prune(), 60_000);
    this._timer.unref?.();
  }

  isEnabled() {
    if (typeof this.enabledOverride === "boolean") return this.enabledOverride;
    return isWebMode() || process.env.MENO_RATE_LIMIT === "1";
  }

  check(req, pathname, nowMs = Date.now()) {
    if (!this.isEnabled()) return { allowed: true, remaining: Infinity, retryAfterSec: 0 };
    const ip = clientIp(req);
    const { name, limit, windowMs } = bucketFor(req.method, pathname);
    const key = `${ip}|${name}`;
    const cutoff = nowMs - windowMs;
    const arr = (this.hits.get(key) || []).filter((t) => t > cutoff);
    if (arr.length >= limit) {
      this.hits.set(key, arr);
      const oldest = arr[0] || nowMs;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
      return { allowed: false, remaining: 0, retryAfterSec };
    }
    arr.push(nowMs);
    this.hits.set(key, arr);
    return { allowed: true, remaining: limit - arr.length, retryAfterSec: 0 };
  }

  prune(nowMs = Date.now()) {
    const cutoff = nowMs - 300_000;
    for (const [k, arr] of this.hits) {
      const kept = arr.filter((t) => t > cutoff);
      if (kept.length) this.hits.set(k, kept);
      else this.hits.delete(k);
    }
  }

  close() {
    clearInterval(this._timer);
  }
}
