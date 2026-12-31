// What visitors of a public server get: who they are counted as, compressed answers, and nothing loaded
// from other sites.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

process.env.QT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "meno-web-"));
process.env.QT_OFFLINE = "1";
process.env.MENO_WEB_MODE = "1";
process.env.ALLOWED_HOSTS = "127.0.0.1";
const { clientIp } = await import("../engine/rate-limit.js");
const { compressFile, encodingFor } = await import("../engine/compress.js");
const { MenoWsServer } = await import("../engine/ws-server.js");
const { start } = await import("../server.js");
const { server, port } = await start(0);
test.after(() => { server.closeAllConnections?.(); server.close(); });

const root = path.join(import.meta.dirname, "..");
const withEnv = (env, fn) => {
  const names = ["TRUST_PROXY", "CLIENT_IP_HEADER"], before = names.map((n) => process.env[n]);
  names.forEach((n) => { if (env[n] === undefined) delete process.env[n]; else process.env[n] = env[n]; });
  try { return fn(); } finally { names.forEach((n, i) => { if (before[i] === undefined) delete process.env[n]; else process.env[n] = before[i]; }); }
};
const from = (remoteAddress, headers = {}) => clientIp({ socket: { remoteAddress }, headers });
// node:http, because fetch decompresses by itself.
const get = (url, headers = {}, method = "GET") => new Promise((resolve, reject) => {
  http.request({ host: "127.0.0.1", port, path: url, method, headers }, (res) => {
    const parts = [];
    res.on("data", (d) => parts.push(d)).on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
  }).on("error", reject).end();
});

test("a visitor can't pass as someone else by sending X-Forwarded-For", () => {
  const forged = { "x-forwarded-for": "1.1.1.1, 2.2.2.2, 203.0.113.7" };
  withEnv({}, () => assert.equal(from("198.51.100.4", forged), "198.51.100.4", "no proxy: the header means nothing"));
  withEnv({ TRUST_PROXY: "1" }, () => {
    assert.equal(from("127.0.0.1", forged), "203.0.113.7", "the address our own proxy saw");
    assert.equal(from("127.0.0.1", { "x-forwarded-for": "9.9.9.9, 203.0.113.7" }), "203.0.113.7", "whatever comes before it");
    assert.equal(from("127.0.0.1"), "127.0.0.1");
    assert.equal(from("127.0.0.1", { "x-forwarded-for": "made up" }), "127.0.0.1");
  });
  withEnv({ TRUST_PROXY: "2" }, () => {
    assert.equal(from("127.0.0.1", forged), "2.2.2.2");
    assert.equal(from("127.0.0.1", { "x-forwarded-for": "203.0.113.7" }), "127.0.0.1", "it didn't come through both proxies");
  });
  withEnv({ TRUST_PROXY: "1", CLIENT_IP_HEADER: "CF-Connecting-IP" }, () => {
    assert.equal(from("10.0.0.1", { ...forged, "cf-connecting-ip": "203.0.113.9" }), "203.0.113.9");
    assert.equal(from("10.0.0.1", forged), "10.0.0.1", "never the forwarded list instead");
  });
  withEnv({ CLIENT_IP_HEADER: "cf-connecting-ip" }, () => assert.equal(from("10.0.0.1", { "cf-connecting-ip": "203.0.113.9" }), "10.0.0.1", "only behind a proxy"));
  for (const off of ["0", "", "no", "-1"]) withEnv({ TRUST_PROXY: off }, () => assert.equal(from("198.51.100.4", forged), "198.51.100.4", off));
});

test("addresses are the same visitor in every spelling, and one IPv6 network counts once", () => {
  assert.equal(from("::ffff:203.0.113.7"), "203.0.113.7");
  withEnv({ TRUST_PROXY: "1" }, () => assert.equal(from("::1", { "x-forwarded-for": "203.0.113.7:51234" }), "203.0.113.7"));
  const same = ["2001:db8:1:2::1", "2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd", "2001:DB8:1:2:ffff::"].map((ip) => from(ip));
  assert.deepEqual(new Set(same).size, 1, same.join(" "));
  assert.notEqual(from("2001:db8:1:3::1"), same[0]);
  withEnv({ TRUST_PROXY: "1" }, () => assert.equal(from("::1", { "x-forwarded-for": "[2001:db8:1:2::9]:443" }), same[0]));
  assert.equal(clientIp({ headers: {} }), "local");
});

test("text is compressed for visitors who accept it, and stays byte for byte the same", async () => {
  for (const url of ["/", "/js/app.js", "/css/app.css"]) {
    const plain = await get(url);
    assert.equal(plain.status, 200, url);
    assert.equal(plain.headers["content-encoding"], undefined);
    assert.equal(plain.headers.vary, "Accept-Encoding", url);
    for (const [accept, encoding, unpack] of [["gzip, deflate, br", "br", zlib.brotliDecompressSync], ["gzip", "gzip", zlib.gunzipSync], ["br;q=0, gzip;q=0.5", "gzip", zlib.gunzipSync]]) {
      const r = await get(url, { "Accept-Encoding": accept });
      assert.equal(r.headers["content-encoding"], encoding, `${url} ${accept}`);
      assert.deepEqual(unpack(r.body), plain.body, url);
      assert.ok(r.body.length < plain.body.length / 2, `${url}: ${plain.body.length} -> ${r.body.length}`);
      assert.equal(Number(r.headers["content-length"]), r.body.length);
      const head = await get(url, { "Accept-Encoding": accept }, "HEAD");
      assert.equal(head.body.length, 0);
      const again = await get(url, { "Accept-Encoding": accept, "If-None-Match": r.headers.etag });
      assert.equal(again.status, 304);
      assert.equal(again.body.length, 0);
    }
  }
  const identity = await get("/js/app.js", { "Accept-Encoding": "identity" });
  assert.equal(identity.headers["content-encoding"], undefined);
});

test("a file is compressed once, for everyone who asks at the same time and in any spelling", async () => {
  const file = path.join(root, "public", "js", "app.js"), bytes = fs.readFileSync(file);
  const spellings = process.platform === "win32" ? [file, file.toUpperCase(), file.replace("app.js", "App.JS")] : [file, file, file];
  let reads = 0;
  const ask = (name) => compressFile(name, "test-etag", "br", async () => { reads++; return bytes; });
  const out = await Promise.all([...spellings, ...spellings].map(ask));
  out.push(await ask(spellings[1]));
  assert.equal(reads, 1);
  for (const o of out) assert.equal(o, out[0]);
  assert.deepEqual(zlib.brotliDecompressSync(out[0]), bytes);
  await assert.rejects(compressFile(file, "other", "br", async () => { throw new Error("disk"); }), /disk/);
  assert.deepEqual(zlib.brotliDecompressSync(await compressFile(file, "other", "br", async () => bytes)), bytes, "a failure isn't kept");
});

test("who tried to connect is forgotten after a minute", () => {
  const ws = new MenoWsServer();
  test.after(() => ws.close());
  ws._upgradeHits.set("a", [1_000, 30_000]).set("b", [1_000, 70_000]);
  ws.forgetOldUpgrades(95_000);
  assert.deepEqual([...ws._upgradeHits.keys()], ["b"]);
});

test("API answers are compressed too, small ones and errors arrive as they are", async () => {
  const small = await get("/api/health", { "Accept-Encoding": "br" });
  assert.equal(small.headers["content-encoding"], undefined);
  JSON.parse(small.body);
  const all = ["/api/v1/providers", "/api/v1/state", "/api/indicators", "/api/v1/openapi.json"];
  for (const url of all) {
    const plain = await get(url), packed = await get(url, { "Accept-Encoding": "br" });
    assert.equal(packed.status, plain.status, url);
    const body = packed.headers["content-encoding"] === "br" ? zlib.brotliDecompressSync(packed.body) : packed.body;
    assert.equal(body.length > 0, true);
    if (plain.body.length >= 1024) assert.equal(packed.headers["content-encoding"], "br", url);
    JSON.parse(body);
  }
  assert.equal((await get("/nope.js", { "Accept-Encoding": "br" })).status, 404);
});

test("on the desktop nothing is compressed, and images never are", () => {
  const req = { headers: { "accept-encoding": "br, gzip" }, socket: { remoteAddress: "127.0.0.1" } };
  assert.equal(encodingFor(req, "application/json", 5000), "br");
  assert.equal(encodingFor(req, "image/png", 5000), "");
  assert.equal(encodingFor(req, "font/woff2", 5000), "");
  delete process.env.MENO_WEB_MODE;
  try {
    assert.equal(encodingFor(req, "application/json", 5000), "");
    assert.equal(encodingFor({ ...req, socket: { remoteAddress: "192.168.1.20" } }, "application/json", 5000), "br", "another device on the network");
  } finally { process.env.MENO_WEB_MODE = "1"; }
});

test("the page loads nothing from other sites", async () => {
  const page = await get("/"), html = page.body.toString(), css = fs.readFileSync(path.join(root, "public/css/app.css"), "utf8");
  assert.deepEqual([...html.matchAll(/<(?:link|script|img|iframe)\b[^>]*\b(?:href|src)="(https?:[^"]+)"/g)].map((m) => m[1]), []);
  assert.deepEqual([...css.matchAll(/url\(["']?(https?:[^"')]+)|@import/g)].map((m) => m[0]), []);
  for (const directive of ["style-src", "font-src", "script-src"]) {
    const rule = page.headers["content-security-policy"].split(";").map((s) => s.trim()).find((s) => s.startsWith(directive));
    assert.doesNotMatch(rule, /https?:/, rule);
  }
  const fonts = [...css.matchAll(/url\("(\/fonts\/[^"]+)"\)/g)].map((m) => m[1]);
  assert.equal(fonts.length, 5);
  for (const url of fonts) {
    const r = await get(url);
    assert.equal(r.headers["content-type"], "font/woff2", url);
    assert.equal(r.body.subarray(0, 4).toString(), "wOF2", url);
  }
  assert.doesNotMatch(css + html, /Instrument Serif/, "a font that isn't included");
});
