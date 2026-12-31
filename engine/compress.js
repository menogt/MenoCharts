// Zero-dependency response compression (Brotli or gzip) for visitors who are not on this computer.
// On the desktop everything travels over loopback, where compressing only costs time.

import { realpath } from "node:fs/promises";
import zlib from "node:zlib";
import { isLoopbackSocket, isWebMode } from "./web-security.js";

const TEXT = /^(?:text\/|application\/(?:json|javascript|manifest\+json)|image\/svg\+xml)/;
const MIN_BYTES = 1024;
const MAX_CACHED = 16e6; // bytes of compressed static files kept in memory
const cache = new Map(); // "encoding|file|etag" -> Promise<Buffer>
let cachedBytes = 0;

// "br", "gzip" or "" (send it as it is).
export function encodingFor(req, contentType, bytes) {
  if (!req || bytes < MIN_BYTES || !TEXT.test(contentType || "")) return "";
  if (!isWebMode() && isLoopbackSocket(req)) return "";
  const accepted = new Map(String(req.headers?.["accept-encoding"] || "").toLowerCase().split(",").map((part) => {
    const [name, ...params] = part.trim().split(";");
    const q = params.map((p) => /^\s*q=([\d.]+)\s*$/.exec(p)?.[1]).find((v) => v !== undefined);
    return [name.trim(), q === undefined ? 1 : Number(q)];
  }));
  const allows = (name) => (accepted.has(name) ? accepted.get(name) : accepted.get("*") || 0) > 0;
  return allows("br") ? "br" : allows("gzip") ? "gzip" : "";
}

export const isCompressible = (contentType) => TEXT.test(contentType || "");

export function compress(buffer, encoding, quality) {
  return new Promise((resolve, reject) => {
    const done = (error, out) => (error ? reject(error) : resolve(out));
    if (encoding === "br") zlib.brotliCompress(buffer, { params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: quality,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buffer.length,
    } }, done);
    else zlib.gzip(buffer, { level: Math.min(9, quality) }, done);
  });
}

// Static files are compressed once, also when many visitors ask at the same moment. They are known by their
// real path: on Windows and macOS a visitor could otherwise ask for JS/App.js, js/APP.js and so on, and have
// each spelling compressed again. Quality 5 is within 2% of the size of 9, for a sixth of the work.
export async function compressFile(file, etag, encoding, read) {
  const key = `${encoding}|${await realpath(file)}|${etag}`;
  if (!cache.has(key)) cache.set(key, read().then((bytes) => compress(bytes, encoding, 5)).then((out) => {
    cachedBytes += out.length;
    if (cachedBytes > MAX_CACHED) {
      cache.clear();
      cachedBytes = 0;
    }
    return out;
  }, (error) => {
    cache.delete(key);
    throw error;
  }));
  return cache.get(key);
}
