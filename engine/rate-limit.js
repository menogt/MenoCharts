// Zero-dependency sliding-window per-IP rate limiter for Web Edition.

import { isWebMode } from "./web-security.js";

const COMPUTE_PATHS = new Set([
  "/api/backtest",
  "/api/scan",
  "/api/probe",
  "/api/v1/backtest/optimize",
  "/api/v1/backtest/portfolio",
]);

export function clientIp(req) {
  if (process.env.TRUST_PROXY === "1") {
    const fwd = String(req.headers?.["x-forwarded-for"] || "")
      .split(",")[0]
      ?.trim();
    if (fwd) return fwd;
  }
  return req.socket?.remoteAddress || "local";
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
