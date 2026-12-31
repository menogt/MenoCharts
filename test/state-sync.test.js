import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyOps, diffState, plain, validateOps } from "../public/lib/state-sync.js";

globalThis.window = { LightweightCharts: { PriceScaleMode: { Normal: 0, Logarithmic: 1, Percentage: 2, IndexedTo100: 3 } } };
const { App } = await import("../public/js/app.js");
const { Workspaces } = await import("../public/lib/workspaces.js");
globalThis.document = { documentElement: { dataset: {} }, querySelector: () => ({ classList: { contains: () => true } }) };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meno-sync-"));
process.env.QT_DATA_DIR = dir;
process.env.QT_OFFLINE = "1";
const { start } = await import("../server.js");
const { server, port } = await start(0);
const base = `http://127.0.0.1:${port}`;
const realFetch = globalThis.fetch;
let requests = [];
globalThis.fetch = (url, opts) => {
  requests.push({ url: String(url), ...opts });
  return realFetch(String(url).startsWith("/") ? base + url : url, opts);
};
test.after(() => {
  globalThis.fetch = realFetch;
  server.closeAllConnections?.();
  server.close();
});

const H = { "Content-Type": "application/json", "x-qt": "1" };
const stored = async () => (await realFetch(`${base}/api/v1/state`)).json();
const ETH = "BINANCE:ETHUSDT", BTC = "BINANCE:BTCUSDT";
const line = (id, price = 1) => ({ id, type: "hline", points: [{ time: 1, price }] });
const ids = (list) => (list || []).map((d) => d.id);

async function reset(state = {}) {
  const now = await stored();
  const ops = [...Object.keys(now).map((k) => ({ path: [k], remove: true })), ...Object.entries(state).map(([k, value]) => ({ path: [k], value }))];
  if (ops.length) assert.equal((await realFetch(`${base}/api/v1/state`, { method: "PATCH", headers: H, body: JSON.stringify({ ops }) })).status, 200);
  requests = [];
}

// A window as App.init() leaves it, without the page around it.
async function openWindow() {
  const app = new App();
  app.toasts = [];
  app.toast = (m) => app.toasts.push(m);
  app.state = { layout: "1", panes: [{ symbol: BTC, tf: "1D" }], active: 0, drawings: {}, watchlists: { Main: [BTC] }, settings: { theme: "dark" }, workspaces: [], ...(await stored()) };
  app.settings = app.state.settings;
  app.synced = plain(app.state);
  app.panes = [{ cfg: app.state.panes[0], drawings: { items: [], setItems(items) { this.items = items; } } }];
  app.active = app.panes[0];
  app.workspaces = new Workspaces(app.state, () => app.captureWorkspace(), (snapshot) => { Object.assign(app.state, snapshot); app.settings = app.state.settings; });
  app.draw = (symbol, ...items) => { app.saveDrawings(symbol, [...app.getDrawings(symbol), ...items]); return app.saveQueue; };
  app.save = () => app.persist(true);
  return app;
}

test("edits turn any state into any other, and the server accepts them", () => {
  let seed = 11;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const drawings = () => Object.fromEntries(["A", "B", "C"].filter(() => rnd(3)).map((s) => [s,
    ["1", "2", "3", "4"].filter(() => rnd(3)).sort(() => rnd(3) - 1).map((id) => line(id, rnd(3)))]));
  const settings = () => ({ theme: ["dark", "light"][rnd(2)], ...(rnd(2) ? { favBar: { open: !!rnd(2), dock: "left" } } : {}), tools: Array(rnd(3)).fill("x") });
  const state = () => ({
    layout: String(rnd(4)), drawings: drawings(), settings: settings(), paper: rnd(2) ? { cash: rnd(9) } : null,
    ...(rnd(2) ? { watchlists: { Main: Array(rnd(3)).fill(BTC), ...(rnd(2) ? { Alt: [] } : {}) } } : {}),
    workspaces: ["x", "y"].filter(() => rnd(3)).map((id) => ({ id, name: `n${rnd(2)}`, snapshot: { layout: "1", drawings: drawings(), settings: settings() } })),
  });
  for (let i = 0; i < 800; i++) {
    const from = state(), to = state(), before = plain(from);
    const ops = validateOps(plain(diffState(from, to)));
    assert.deepEqual(from, before, "diffing must not change its input");
    assert.deepEqual(applyOps(plain(from), ops), to);
  }
  assert.deepEqual(diffState(state.a = state(), plain(state.a)), []);
});

test("a window that saves something unrelated keeps the drawings another window made", async () => {
  await reset();
  const a = await openWindow(), b = await openWindow();
  await a.draw(ETH, line("a1"));
  b.settings.volume = false;
  await b.save();
  const s = await stored();
  assert.deepEqual(ids(s.drawings[ETH]), ["a1"]);
  assert.equal(s.settings.volume, false);
});

test("two windows drawing on the same symbol keep both drawings, and deletes only delete what was deleted", async () => {
  await reset({ drawings: { [ETH]: [line("old")] } });
  const a = await openWindow(), b = await openWindow();
  await Promise.all([a.draw(ETH, line("a1")), b.draw(ETH, line("b1")), b.draw(BTC, line("b2"))]);
  let s = await stored();
  assert.deepEqual(ids(s.drawings[ETH]).sort(), ["a1", "b1", "old"]);
  assert.deepEqual(ids(s.drawings[BTC]), ["b2"]);
  b.saveDrawings(ETH, b.getDrawings(ETH).filter((d) => d.id !== "old"));
  await b.saveQueue;
  assert.deepEqual(ids((await stored()).drawings[ETH]).sort(), ["a1", "b1"]);
});

test("watchlists, settings, strategies and paper trades from two windows are all kept", async () => {
  await reset({ watchlists: { Main: [BTC] }, settings: { theme: "dark" }, strategies: {}, paper: null });
  const a = await openWindow(), b = await openWindow();
  a.state.watchlists.Gold = ["FX:XAUUSD"];
  a.settings.theme = "light";
  a.state.paper = { cash: 5 };
  await a.save();
  b.state.watchlists.Main.push(ETH);
  b.settings.magnet = "weak";
  b.state.strategies.s1 = { entryLong: [] };
  await b.save();
  const s = await stored();
  assert.deepEqual(s.watchlists, { Main: [BTC, ETH], Gold: ["FX:XAUUSD"] });
  assert.deepEqual(s.settings, { theme: "light", magnet: "weak" });
  assert.deepEqual(s.paper, { cash: 5 });
  assert.deepEqual(s.strategies, { s1: { entryLong: [] } });
});

test("a window takes over other windows' changes, keeps its own unsaved ones, and its undo can't remove theirs", async () => {
  await reset({ drawings: { [ETH]: [line("old", 1)] } });
  const a = await openWindow(), b = await openWindow();
  const shown = [];
  b.panes = [{ cfg: { symbol: ETH, tf: "1D" }, drawings: { items: [], setItems(items) { shown.push(ids(items)); this.items = items; } } }];
  await b.draw(ETH, line("b1"));
  await a.draw(ETH, line("a1"));
  a.saveDrawings(ETH, a.getDrawings(ETH).filter((d) => d.id !== "old"));
  a.state.watchlists.Gold = [];
  await a.save();
  b.state.drawings[BTC] = [line("unsaved")];
  await b.mergeRemote();
  assert.deepEqual(shown.at(-1).sort(), ["a1", "b1"], "the open chart shows the other window's drawing");
  assert.deepEqual(ids(b.getDrawings(BTC)), ["unsaved"]);
  assert.ok(b.state.watchlists.Gold);
  b.active = b.panes[0];
  assert.equal(b.undoDrawings("undo"), false);
  await b.save();
  const s = await stored();
  assert.deepEqual(ids(s.drawings[ETH]).sort(), ["a1", "b1"]);
  assert.deepEqual(ids(s.drawings[BTC]), ["unsaved"]);
});

test("windows in different workspaces never mix or lose each other's drawings", async () => {
  await reset();
  const a = await openWindow();
  await a.draw(ETH, line("shared"));
  a.workspaces.create("gold", "Gold");
  await a.save();
  a.workspaces.create("silver", "Silver");
  await a.save();
  const b = await openWindow();
  b.workspaces.reopen("gold");
  await b.save();
  await b.draw(ETH, line("g1"));
  await a.draw(ETH, line("s1"));
  await a.mergeRemote();
  await b.mergeRemote();
  await b.draw(ETH, line("g2"));
  await a.draw(ETH, line("s2"));
  const s = await stored();
  const saved = Object.fromEntries(s.workspaces.map((w) => [w.id, ids(w.snapshot.drawings[ETH])]));
  assert.deepEqual(saved, { gold: ["shared", "g1", "g2"], silver: ["shared", "s1", "s2"] });
  assert.equal(s.activeWorkspace, "silver", "the window used last decides what opens next");
  assert.deepEqual(ids(s.drawings[ETH]), saved.silver);
  assert.deepEqual([...a.toasts, ...b.toasts], []);
});

test("opening a workspace in one window keeps drawings another window made outside any workspace", async () => {
  await reset();
  const a = await openWindow(), b = await openWindow();
  a.workspaces.create("gold", "Gold");
  await a.save();
  await b.draw(ETH, line("loose"));
  await a.draw(ETH, line("g1"));
  assert.deepEqual(ids((await stored()).drawings[ETH]).sort(), ["g1", "loose"]);
});

test("closing the page sends small changes with keepalive and saves large ones on the next start", async () => {
  await reset();
  const items = new Map();
  globalThis.localStorage = new Proxy({}, {
    get: (_, k) => ({ getItem: (key) => items.get(key) ?? null, setItem: (key, v) => items.set(key, v), removeItem: (key) => items.delete(key) })[k],
    ownKeys: () => [...items.keys()],
    getOwnPropertyDescriptor: (_, k) => ({ value: items.get(k), enumerable: true, configurable: true }),
  });
  try {
    const big = Array.from({ length: 1500 }, (_, i) => line(`big${i}`, i));
    await reset({ drawings: { [BTC]: big } });
    const a = await openWindow();
    a.state.drawings[ETH] = [line("last")];
    a.saveOnLeave();
    a.saveOnLeave();
    const sent = requests.filter((r) => r.keepalive);
    assert.equal(sent.length, 1, "beforeunload and pagehide must not save twice");
    assert.ok(sent[0].body.length < 2000, `only the change is sent, not the whole state (${sent[0].body.length} bytes)`);
    for (let i = 0; i < 40 && !(await stored()).drawings[ETH]; i++) await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual(ids((await stored()).drawings[ETH]), ["last"]);
    assert.equal(items.size, 0);

    const b = await openWindow();
    b.state.drawings["US:AAPL"] = big;
    requests = [];
    b.saveOnLeave();
    assert.equal(requests.length, 0, "too large for a closing page");
    assert.equal(items.size, 1);
    const c = new App();
    await c.sendUnsaved();
    assert.equal((await stored()).drawings["US:AAPL"].length, big.length);
    assert.deepEqual(ids((await stored()).drawings[ETH]), ["last"]);
    assert.equal(items.size, 0);
  } finally { delete globalThis.localStorage; }
});

test("a failed save is retried with the next one", async () => {
  await reset();
  const a = await openWindow();
  const write = a.writeOps;
  a.writeOps = async () => { throw new Error("offline"); };
  await a.draw(ETH, line("a1"));
  assert.match(a.toasts[0], /offline/);
  a.writeOps = write;
  a.settings.volume = true;
  await a.save();
  assert.deepEqual(ids((await stored()).drawings[ETH]), ["a1"]);
});

test("the state endpoint refuses malformed edits and changes nothing", async () => {
  await reset({ layout: "4" });
  const patch = (body) => realFetch(`${base}/api/v1/state`, { method: "PATCH", headers: H, body: JSON.stringify(body) });
  for (const ops of [undefined, {}, [{}], [{ path: [] , value: 1 }], [{ path: ["layout"] }], [{ path: ["layout"], value: "2", remove: true }],
    [{ path: [{ id: "x" }], value: 1 }], [{ path: ["settings", "__proto__", "x"], value: 1 }], [{ path: ["layout"], value: "9" }, { path: "layout", value: 1 }]])
    assert.equal((await patch({ ops })).status, 400, JSON.stringify(ops));
  const conflict = await patch({ ops: [{ path: ["layout"], value: "9" }], workspace: "elsewhere" });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).workspace, null);
  assert.deepEqual(await stored(), { layout: "4" });
  assert.equal((await realFetch(`${base}/api/v1/state`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 403);
});

test("drawing style presets keep every style the settings dialog can set", async () => {
  const style = { color: "#ff0000", width: 2, lineStyle: "dashed", opacity: 0.4, fillColor: "#00ff00", fillOpacity: 0.2, textColor: "#ffffff", fontSize: 14, bold: true,
    extendLeft: true, extendRight: false, fibColorMode: "multi", fibBackground: false, levels: [0, 0.618, 1], levelColors: { "0.618": "#123456" } };
  const save = async (s) => (await realFetch(`${base}/api/v1/drawing-presets`, { method: "POST", headers: H, body: JSON.stringify({ name: "Mine", style: s }) })).json();
  const { id } = await save(style);
  const list = await (await realFetch(`${base}/api/v1/drawing-presets`)).json();
  assert.deepEqual(list.find((p) => p.id === id).style, style);
  const odd = await save({ color: "red", opacity: 9, fillOpacity: -1, fontSize: 900, textColor: "javascript:1", fibColorMode: "x", levelColors: { a: "#123456", 1: "url(x)" } });
  assert.deepEqual(odd.style, { opacity: 1, fillOpacity: 0, fontSize: 28 });
});
