#!/usr/bin/env node
// Opens the real page in Edge or Chrome, with no network and simulated MetaTrader 5 data.
//   npm run test:browser            (set BROWSER_BIN if the browser isn't found; --shots <folder> saves pictures)
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "meno-browser-"));
const shots = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browserBin = [
  process.env.BROWSER_BIN,
  ...["PROGRAMFILES(X86)", "PROGRAMFILES", "LOCALAPPDATA"].flatMap((v) => process.env[v] ? [
    path.join(process.env[v], "Microsoft/Edge/Application/msedge.exe"),
    path.join(process.env[v], "Google/Chrome/Application/chrome.exe")] : []),
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
].find((p) => p && fs.existsSync(p));
if (!browserBin) { console.error("No Edge or Chrome found. Set BROWSER_BIN to one."); process.exit(1); }

let server, browser, ws, fails = 0;
const ok = (name, pass, info = "") => { if (!pass) fails++; console.log(`${pass ? "PASS" : "FAIL"}  ${name}${info === "" ? "" : `  (${info})`}`); };
const until = async (test, ms = 15_000) => {
  const t0 = Date.now();
  for (;;) {
    if (await test()) return Date.now() - t0;
    if (Date.now() - t0 > ms) return -1;
    await sleep(50);
  }
};
async function finish(code) {
  try { ws?.send(JSON.stringify({ id: 1e9, method: "Browser.close" })); } catch { /* not connected */ }
  await sleep(500);
  browser?.kill();
  server?.kill();
  await sleep(300);
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* still in use: it is a temporary folder */ }
  process.exit(code);
}
process.on("unhandledRejection", (e) => { console.error("FAIL ", e); finish(1); });
setTimeout(() => { console.error("FAIL  took over 3 minutes"); finish(1); }, 180_000).unref();

// ---------- the server ----------
const firstLine = (child, pattern) => new Promise((resolve, reject) => {
  let out = "";
  const read = (d) => { out += d; const m = pattern.exec(out); if (m) resolve(m); };
  child.stdout?.on("data", read);
  child.stderr?.on("data", read);
  child.on("exit", (c) => reject(new Error(`exited with ${c}: ${out.slice(-500)}`)));
});
server = spawn(process.execPath, ["--input-type=module", "-e", `const { start } = await import(${JSON.stringify(new URL("../server.js", import.meta.url).href)}); console.log("PORT=" + (await start(0)).port);`],
  { cwd: root, env: { ...process.env, QT_OFFLINE: "1", QT_DATA_DIR: path.join(work, "data"), MENO_WEB_MODE: "" }, stdio: ["ignore", "pipe", "pipe"] });
const base = `http://127.0.0.1:${(await firstLine(server, /PORT=(\d+)/))[1]}`;
const api = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json", "x-qt": "1" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status} ${(await r.text()).slice(0, 300)}`);
  return r.json();
};
const state = () => api("GET", "/api/v1/state");

// ---------- a broker whose clock is 3 hours ahead of UTC ----------
const SYMBOL = "MT5:XAUUSD", OFFSET = 3 * 3600;
const history = (step, count, skip = 0) => {
  const now = Math.floor(Date.now() / 1000) + OFFSET, last = now - (now % step);
  return Array.from({ length: count }, (_, i) => {
    const time = last - (count - 1 - i) * step, open = 2400 + 40 * Math.sin(time / step / 25), close = 2400 + 40 * Math.sin((time / step + 1) / 25);
    return { time, open, high: Math.max(open, close) + 1, low: Math.min(open, close) - 1, close, volume: 10 };
  }).slice(0, count - skip);
};
const sendBars = (tf, bars, extra) => api("POST", "/api/v1/bridge/bars", { symbol: "XAUUSD", tf, broker: "Demo", bars, ...extra });
const tick = async (mid, extra) => {
  const time = Math.floor(Date.now() / 1000) + OFFSET;
  for (const tf of ["1m", "1h", "1D"]) await api("POST", "/api/v1/bridge/tick", { symbol: "XAUUSD", tf, bid: mid - 0.1, ask: mid + 0.1, time, broker: "Demo", ...extra });
};
await sendBars("1m", history(60, 1200, 400)); // the last 400 minutes are missing
await sendBars("1h", history(3600, 1200));
await sendBars("1D", history(86400, 300));
await api("POST", "/api/v1/bridge/bars", { symbol: "EURUSD", tf: "1h", broker: "Other", bars: history(3600, 300) });
await api("PATCH", "/api/v1/state", { ops: [{ path: ["panes"], value: [{ symbol: SYMBOL, tf: "1h", type: "candles", indicators: [], compare: [] }] }] });

// ---------- the browser ----------
browser = spawn(browserBin, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-sandbox", "--remote-debugging-port=0", `--user-data-dir=${path.join(work, "browser")}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
ws = new WebSocket((await firstLine(browser, /DevTools listening on (ws:\S+)/))[1]);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let id = 0;
const waiting = new Map(), pageErrors = [], outside = new Set();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); }
  else if (m.method === "Runtime.exceptionThrown") pageErrors.push(m.params.exceptionDetails.exception?.description?.slice(0, 300) || m.params.exceptionDetails.text);
  else if (m.method === "Network.requestWillBeSent" && /^https?:/.test(m.params.request.url) && !m.params.request.url.startsWith(base)) outside.add(m.params.request.url);
};
const command = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  waiting.set(++id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
  ws.send(JSON.stringify({ id, method, params, sessionId }));
});
async function open() {
  const { targetId } = await command("Target.createTarget", { url: "about:blank", newWindow: true });
  const { sessionId } = await command("Target.attachToTarget", { targetId, flatten: true });
  const c = (method, params) => command(method, params, sessionId);
  for (const domain of ["Page", "Runtime", "Network"]) await c(`${domain}.enable`);
  await c("Emulation.setDeviceMetricsOverride", { width: 1300, height: 850, deviceScaleFactor: 1, mobile: false });
  await c("Page.navigate", { url: base + "/" });
  const run = async (expression) => {
    const r = await c("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`${expression.slice(0, 120)}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result.value;
  };
  await until(() => run("Boolean(window.app?.active?.bars?.length > 100)").catch(() => false), 30_000);
  return {
    run,
    last: () => run("(()=>{const b=app.active.bars.at(-1);return [b.time,b.open,b.high,b.low,b.close,b.volume]})()"),
    items: () => run("app.active.drawings.items.map(d=>d.id).sort().join()"),
    close: () => command("Target.closeTarget", { targetId }),
    shot: async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from((await c("Page.captureScreenshot", { format: "png" })).data, "base64")); } },
  };
}
const setTf = (t, tf) => t.run(`app.setTf('${tf}')`).then(() => until(() => t.run(`app.active.cfg.tf==='${tf}' && app.active.feedSnapshot?.feed?.tf==='${tf}' && app.active.bars.length>1`)));

const [a, b] = await Promise.all([open(), open()]);
ok("the page loads with a chart", (await a.run("app.active.bars.length")) > 100, `${await a.run("app.active.bars.length")} candles`);
ok("its own fonts are used", await a.run("Promise.all([document.fonts.load('500 14px \"Instrument Sans\"'),document.fonts.load('12px \"Fragment Mono\"')]).then(r=>r.every(f=>f.length>0))"));
await a.shot("chart");

// ---------- the broker's clock ----------
const hour = () => { const now = Math.floor(Date.now() / 1000); return now - (now % 3600); };
const line = (name, type = "trend") => `(()=>{const p=app.active,s=p.shown,n=s.length;return {id:'${name}',type:'${type}',points:[{time:s[n-60].time,price:s[n-60].low},{time:s[n-20].time,price:s[n-20].high}]}})()`;
await a.run(`(app.active.commitDrawing(${line("t1")}), app.saveQueue)`);
const anchor = () => a.run("app.active.drawings.items.find(d=>d.id==='t1').points[0].time");
const drawnAt = await anchor();
// The low of the candle that the drawing starts on, which is where it was drawn.
const onItsCandle = () => a.run("(()=>{const p=app.active.drawings.items.find(d=>d.id==='t1').points[0];return app.active.shown.find(b=>b.time===p.time)?.low===p.price})()");
ok("until its clock is known, broker time is shown as it is", (await a.last())[0] === hour() + OFFSET);
await until(() => b.items().then((x) => x === "t1"));
const c0 = await open(); // shows another chart while the clock is learned
await c0.run("app.setSymbol('MT5:EURUSD')");
await until(() => c0.run("app.active.feedSnapshot?.feed?.requested==='MT5:EURUSD'"));
await tick(2555.5, { utcOffset: OFFSET });
let ms = await until(async () => (await Promise.all([a.last(), b.last()])).every((x) => x[0] === hour() && Math.abs(x[4] - 2555.5) < 0.01));
ok("open charts move to the right time once the clock is known", ms >= 0, `${ms} ms, last candle ${new Date((await a.last())[0] * 1000).toISOString()}`);
ms = await until(async () => (await anchor()) !== drawnAt && (await onItsCandle()));
ok("their drawings move along", ms >= 0, `${ms} ms`);
ms = await until(async () => (await c0.run(`app.state.drawings['${SYMBOL}'][0].points[0].time`)) === (await anchor()));
ok("also in a window that shows another chart", ms >= 0, `${ms} ms`);
await c0.close();
ok("the feed details name the clock", /UTC\+3/.test(await a.run("app.active.feedSnapshot.clockNote || ''")));

// ---------- live prices ----------
await setTf(b, "4h"); // not sent by this bridge, so it is built from 1h
for (const p of [2560, 2540, 2550]) await tick(p);
ms = await until(async () => Math.abs((await b.last())[4] - 2550) < 0.01 && Math.abs((await a.last())[4] - 2550) < 0.01);
const live = await b.last(), h1 = (await api("GET", `/api/candles?symbol=${SYMBOL}&tf=1h&limit=10`)).candles.filter((x) => x.time >= live[0]);
const want = [live[0], h1[0].open, Math.max(...h1.map((x) => x.high)), Math.min(...h1.map((x) => x.low)), h1.at(-1).close, h1.reduce((v, x) => v + x.volume, 0)];
ok("the live 4h candle equals its 1h candles", ms >= 0 && live.every((x, i) => Math.abs(x - want[i]) < 1e-6), JSON.stringify(live));
ok("4h candles start when the broker's do", (live[0] + OFFSET) % 14400 === 0);

await setTf(b, "1m");
const missing = () => b.run("app.active.bars.filter((x,i,all)=>i&&x.time-all[i-1].time>60).length");
ok("a gap in the history shows as one", (await missing()) === 1);
await sendBars("1m", history(60, 1200), { utcOffset: OFFSET });
ms = await until(async () => (await missing()) === 0);
ok("resent history fills the gap in an open chart", ms >= 0, `${ms} ms`);
await sendBars("5m", history(300, 1200, 300));
await sendBars("5m", history(300, 3));
await setTf(b, "5m");
const missing5 = () => b.run("app.active.bars.filter((x,i,all)=>i&&x.time-all[i-1].time>300).length");
await b.run("app.active.onStreamEvent = () => {}, 1"); // as if its connection was just being set up
const before5 = await missing5();
await sendBars("5m", history(300, 1200));
await sleep(500);
const during5 = await missing5();
await b.run("(delete app.active.onStreamEvent, app.active.poll(app.active.feedSession))"); // the regular refresh
ok("also when the chart missed the news of it", before5 === 1 && during5 === 1 && (await missing5()) === 0, `${before5}, ${during5}, ${await missing5()}`);
await setTf(b, "1h");

// ---------- two windows ----------
ok("the other window shows the drawing", (await until(async () => (await b.items()) === "t1")) >= 0);
await Promise.all([a.run(`(app.active.commitDrawing(${line("t2")}), app.saveQueue)`), b.run(`(app.active.commitDrawing(${line("f1", "fib")}), app.saveQueue)`)]);
ms = await until(async () => (await Promise.all([a.items(), b.items()])).every((x) => x === "f1,t1,t2"));
ok("drawings made at the same moment appear in both windows", ms >= 0, `${ms} ms`);
ok("and are all stored", (await state()).drawings[SYMBOL].map((d) => d.id).sort().join() === "f1,t1,t2");
await b.run("app.settings.volume=!app.settings.volume; app.persist(true)");
ok("a setting changed in one window keeps the other's drawings", (await state()).drawings[SYMBOL].length === 3);

// ---------- drawing presets, through the real dialog ----------
await b.run("window.prompt=()=>'Mine'; app.active.selectDrawing(app.active.drawings.items.find(x=>x.id==='f1')); document.querySelector('[data-df=edit]').click()");
await until(() => b.run("Boolean(document.querySelector('[data-save-preset]'))"));
const form = "document.querySelector('[data-save-preset]').closest('form').elements", level = "document.querySelector('[data-fib-lv=\"0.618\"]')";
await b.run(`(()=>{const f=${form}; f.drawingOpacity.value='40'; f.drawingFontSize.value='20'; f.drawingBold.checked=true; f.drawingFibBg.checked=false; ${level}.value='#123456'; document.querySelector('[data-save-preset]').click()})()`);
await until(() => b.run("Boolean(document.querySelector('[data-apply-preset]'))"));
await b.run(`(()=>{const f=${form}; f.drawingOpacity.value='100'; f.drawingFontSize.value='12'; f.drawingBold.checked=false; f.drawingFibBg.checked=true; ${level}.value='#ffffff'; document.querySelector('[data-apply-preset]').click()})()`);
const preset = () => b.run(`(()=>{const f=${form}; return [f.drawingOpacity.value,f.drawingFontSize.value,f.drawingBold.checked,f.drawingFibBg.checked,${level}.value].join()})()`);
ok("a style preset restores every setting", (await until(async () => (await preset()) === "40,20,true,false,#123456", 5000)) >= 0, await preset());
await b.shot("preset");
await b.run("app.closeModal()");

// ---------- closing right after a change ----------
await a.run("app.settings.magnet='strong'; app.persist()");
await a.close();
ok("a change made just before closing is saved", (await until(async () => (await state()).settings.magnet === "strong", 5000)) >= 0);
const c = await open();
ok("a new window opens with everything", (await until(async () => (await c.items()) === "f1,t1,t2")) >= 0 && (await c.run("app.settings.magnet")) === "strong");
await c.shot("reopened");

ok("nothing was requested from other sites", !outside.size, [...outside].join(" "));
ok("no errors on the page", !pageErrors.length, pageErrors.join(" | "));
console.log(fails ? `\n${fails} FAILED` : "\nAll browser checks passed.");
await finish(fails ? 1 : 0);
