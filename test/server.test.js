import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import vm from 'node:vm';

process.env.QT_OFFLINE = '1';
process.env.QT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-test-'));
const { start } = await import('../server.js');
let server, base;
const H = { 'x-qt': '1', 'Content-Type': 'application/json' };

before(async () => { const s = await start(0 || 39000 + Math.floor(Math.random() * 1000)); server = s.server; base = `http://127.0.0.1:${s.port}`; });
after(() => server.close());

test('health and the app page load', async () => {
  const h = await (await fetch(`${base}/api/health`)).json();
  assert.equal(h.ok, true);
  const page = await (await fetch(`${base}/`)).text();
  assert.ok(page.includes('Meno Charts'));
  const lib = await fetch(`${base}/vendor/lightweight-charts.standalone.production.js`);
  assert.equal(lib.status, 200);
});

test('the page says so when the chart library is blocked or the file is opened directly', async () => {
  const page = await (await fetch(`${base}/`)).text();
  const script = page.match(/<script>([\s\S]*?LightweightCharts[\s\S]*?)<\/script>/)[1];
  const run = (window, protocol = 'http:') => {
    const added = [];
    const document = { createElement: () => ({ style: {} }), body: { appendChild: (el) => added.push(el) } };
    vm.runInNewContext(script, { window, document, location: { protocol } });
    return added;
  };
  assert.match(run({})[0].textContent, /ad blocker/);
  assert.equal(run({ LightweightCharts: {} }).length, 0);
  assert.match(run({}, 'file:')[0].textContent, /start\.command/);
});

test('candles come back sorted with OHLCV', async () => {
  const r = await (await fetch(`${base}/api/candles?symbol=BTCUSDT&tf=1W&limit=50`)).json();
  assert.equal(r.candles.length, 50);
  for (let i = 1; i < r.candles.length; i++) assert.ok(r.candles[i].time > r.candles[i - 1].time);
  assert.ok(['open', 'high', 'low', 'close', 'volume'].every((k) => k in r.candles[0]));
});

test('the chart endpoint and Data Sources screen serve identity and safe settings', async () => {
  const settings = await (await fetch(base + '/api/data-sources')).json();
  assert.equal(settings.routing.crypto, 'auto');
  assert.equal((await fetch(base + '/api/candles?symbol=XAUUSD&tf=4h&provider=deriv')).status, 200);
  assert.equal((await fetch(base + '/api/candles?symbol=EURUSD&tf=4h&provider=deriv')).status, 400);
  assert.equal((await fetch(base + '/api/candles?symbol=XAUUSD&tf=4h&provider=bogus')).status, 400);
  assert.equal(settings.providers.find((p) => p.id === 'oanda').configuration, 'Key required');
  const ui = await (await fetch(base + '/js/data-sources.js')).text();
  assert.match(ui, /Test Connection/);
  for (const [symbol, type] of [
    ['FX:EURUSD', 'forex'], ['FX:XAUUSD', 'spot-metal'],
    ['BINANCE:BTCUSDT', 'crypto-spot'], ['BINANCE:BTCUSDT.P', 'perpetual'],
  ]) {
    const url = base + '/api/candles?tf=1D&limit=20&chart=1&symbol=' + encodeURIComponent(symbol);
    const chart = await (await fetch(url)).json();
    assert.equal(chart.feed.requested, symbol);
    assert.equal(chart.feed.type, type);
    assert.equal(chart.feed.venue, 'fixture');
    assert.equal(chart.candles.length, 20);
  }
});

test('state round-trips', async () => {
  await fetch(`${base}/api/state`, { method: 'PUT', headers: H, body: JSON.stringify({ watchlists: { Main: ['BINANCE:BTCUSDT'] } }) });
  const s = await (await fetch(`${base}/api/state`)).json();
  assert.deepEqual(s.watchlists, { Main: ['BINANCE:BTCUSDT'] });
});

test('drawing images are stored separately and their references survive a chart reload', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jg1kAAAAASUVORK5CYII=', 'base64');
  const upload = (body, headers = H) => fetch(`${base}/api/drawing-image`, { method: 'POST', headers, body });
  assert.equal((await upload(png, {})).status, 403);
  assert.equal((await upload('<svg onload="alert(1)"/>')).status, 400);
  const saved = await upload(png);
  assert.equal(saved.status, 201);
  const { id } = await saved.json();
  assert.match(id, /^[a-f0-9]{64}$/);
  const file = await fetch(`${base}/api/drawing-image/${id}`);
  assert.equal(file.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), png);
  const symbol = 'BINANCE:BTCUSDT';
  const drawing = { id: 'image-test', type: 'image', image: id, points: [{ time: 1, price: 10 }, { time: 2, price: 20 }] };
  const persisted = await fetch(`${base}/api/state`, { method: 'PUT', headers: H, body: JSON.stringify({ drawings: { [symbol]: [drawing] } }) });
  assert.equal(persisted.status, 200);
  assert.deepEqual((await (await fetch(`${base}/api/state`)).json()).drawings[symbol], [drawing]);
});

test('alerts can be created, listed and deleted', async () => {
  const a = await (await fetch(`${base}/api/alerts`, { method: 'POST', headers: H, body: JSON.stringify({ symbol: 'BINANCE:BTCUSDT', tf: '1D', left: 'close', op: '>', right: 1 }) })).json();
  assert.ok(a.id);
  await fetch(`${base}/api/alerts/check`, { method: 'POST', headers: H });
  const log = await (await fetch(`${base}/api/alerts/log`)).json();
  assert.ok(log.some((e) => e.alertId === a.id), 'the alert fired');
  await fetch(`${base}/api/alerts/${a.id}`, { method: 'DELETE', headers: H });
  assert.equal((await (await fetch(`${base}/api/alerts`)).json()).length, 0);
});

test('a malformed custom indicator is refused on save and never replaces a working one', async () => {
  const save = (code) => fetch(`${base}/api/custom`, { method: 'POST', headers: H, body: JSON.stringify({ name: 'Test format check', code }) });
  const broken = "export default { name: 'Broken', calc: (bars) => ({ value: bars.slice(5).map((b) => b.close) }) };";
  const r1 = await save(broken);
  assert.equal(r1.status, 400);
  assert.match((await r1.json()).error, /calc\(\) returned 295 values, but there are 300 bars/);
  let list = await (await fetch(`${base}/api/custom`)).json();
  assert.ok(!list.some((c) => c.file === 'test-format-check.js'), 'a refused new file is not kept');
  const good = "export default { name: 'Fine', calc: (bars, p, ta) => ({ value: ta.source(bars) }) };";
  assert.equal((await save(good)).status, 200);
  assert.equal((await save(broken)).status, 400);
  const kept = await (await fetch(`${base}/custom/test-format-check.js`)).text();
  assert.equal(kept, good, 'the working version stays');
  list = await (await fetch(`${base}/api/custom`)).json();
  assert.equal(list.find((c) => c.file === 'test-format-check.js').error, null);
  await fetch(`${base}/api/custom/test-format-check.js`, { method: 'DELETE', headers: H });
});

test('POST /api/custom names Pine Script and accepts module.exports', async () => {
  const save = (code) => fetch(`${base}/api/custom`, { method: 'POST', headers: H, body: JSON.stringify({ name: 'Test paste kinds', code }) });
  const pine = await save('//@version=5\nindicator("My RSI")\nplot(ta.rsi(close, 14))');
  assert.equal(pine.status, 400);
  assert.match((await pine.json()).error, /This is Pine Script/);
  const cjs = await save("module.exports = { name: 'CJS', calc: (bars, p, ta) => ({ value: ta.source(bars) }) };");
  assert.equal(cjs.status, 200);
  await fetch(`${base}/api/custom/test-paste-kinds.js`, { method: 'DELETE', headers: H });
});

test('POST /api/backtest runs the tester on the server, with quant checks on request', async () => {
  const strategy = {
    indicators: { fast: { id: 'ema', params: { length: 9 } }, slow: { id: 'ema', params: { length: 21 } } },
    entryLong: [{ left: 'fast', op: 'crossesAbove', right: 'slow' }],
    exitLong: [{ left: 'fast', op: 'crossesBelow', right: 'slow' }],
  };
  const r = await (await fetch(`${base}/api/backtest`, { method: 'POST', headers: H, body: JSON.stringify({ symbol: 'BTCUSDT', tf: '1D', limit: 500, strategy, quantChecks: true }) })).json();
  assert.equal(r.symbol, 'BINANCE:BTCUSDT');
  assert.equal(r.bars, 500);
  assert.ok(r.stats.totalTrades > 0 && Number.isFinite(r.stats.netProfitPct));
  assert.equal(r.trades.length, r.stats.totalTrades);
  assert.ok(r.quantChecks.total >= 3 && r.quantChecks.gates.every((g) => typeof g.pass === 'boolean'));
  assert.equal(r.equity, undefined, 'equity only when asked for');
  const bad = await fetch(`${base}/api/backtest`, { method: 'POST', headers: H, body: JSON.stringify({ symbol: 'BTCUSDT', strategy: { entryLong: [{ left: 'nope', op: '>', right: 1 }] } }) });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /Unknown operand "nope"/);
  const noHeader = await fetch(`${base}/api/backtest`, { method: 'POST', body: '{}' });
  assert.equal(noHeader.status, 403);
  const inds = await (await fetch(`${base}/api/indicators`)).json();
  assert.ok(inds.some((d) => d.id === 'ema' && d.inputs.some((i) => i.key === 'length') && d.outputs.includes('value')));
});

test('writes without the app header are refused', async () => {
  const r = await fetch(`${base}/api/state`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 403);
});

test('a custom indicator file can be saved and loaded', async () => {
  const code = "export default { name: 'Double close', calc: (bars, p, ta) => ({ value: ta.source(bars).map((v) => v * 2) }) };";
  const r = await (await fetch(`${base}/api/custom`, { method: 'POST', headers: H, body: JSON.stringify({ name: 'Test double close', code }) })).json();
  assert.equal(r.ok, true);
  const list = await (await fetch(`${base}/api/custom`)).json();
  assert.ok(list.some((c) => c.file === 'test-double-close.js'));
  await fetch(`${base}/api/custom/test-double-close.js`, { method: 'DELETE', headers: H });
});

test('screener and scan work', async () => {
  const rows = await (await fetch(`${base}/api/screener?universe=crypto`)).json();
  assert.ok(rows.length > 0);
  const scan = await (await fetch(`${base}/api/scan`, { method: 'POST', headers: H, body: JSON.stringify({ symbols: ['BTCUSDT'], tf: '1D', indicators: { rsi: { id: 'rsi', params: { length: 14 } } }, rules: [{ left: 'rsi', op: '>', right: 0 }] }) })).json();
  assert.equal(scan[0].pass, true);
});

// ---- regressions from the API fuzz (Oct 2026) ----
const status = async (url, init) => (await fetch(`${base}${url}`, init)).status;

test('client mistakes get a 400, not a 500', async () => {
  assert.equal(await status('/api/candles?symbol=&tf=1D'), 400);
  assert.equal(await status('/api/candles?symbol=BTCUSDT&tf=banana'), 400);
  assert.equal(await status('/api/resolve?symbol='), 400);
  assert.equal(await status('/%E0%A4%A'), 400);
  assert.equal(await status('/api/state', { method: 'PUT', headers: H, body: 'not json' }), 400);
  assert.equal(await status('/api/state', { method: 'PUT', headers: H, body: '[1,2]' }), 400);
  assert.equal(await status('/api/scan', { method: 'POST', headers: H, body: '{"symbols":5,"rules":"x"}' }), 400);
  assert.equal(await status('/api/webhook-test', { method: 'POST', headers: H, body: '{"url":"notaurl"}' }), 400);
});

test('symbols that could reshape an upstream URL are refused', async () => {
  for (const s of ['BINANCE:BTC&interval=1m', 'US:../../admin', ':::', 'A B?C', 'x'.repeat(80)])
    assert.equal(await status(`/api/candles?symbol=${encodeURIComponent(s)}&tf=1D`), 400, s);
  for (const s of ['BTCUSDT', 'EUR/USD', '^FTSE', 'YAHOO:GC=F', 'VOD.L', 'BRK-B'])
    assert.equal(await status(`/api/resolve?symbol=${encodeURIComponent(s)}`), 200, s);
});

test('an opaque Origin is refused with 403, not a crash', async () => {
  assert.equal(await status('/api/state', { method: 'PUT', headers: { ...H, Origin: 'null' }, body: '{}' }), 403);
});

test('alerts with a bad operator, operand or body are refused up front', async () => {
  const post = (b) => status('/api/alerts', { method: 'POST', headers: H, body: JSON.stringify(b) });
  assert.equal(await post('x'), 400);
  assert.equal(await post({ symbol: 'BTCUSDT', right: 1, op: 'bogus' }), 400);
  assert.equal(await post({ symbol: 'BTCUSDT', right: 1, op: '>', left: 'nope' }), 400);
  assert.equal(await post({ symbol: 'BTCUSDT', op: '>', left: 'rsi', right: 70, indicators: { rsi: { id: 'rsi', params: { length: 14 } } } }), 200);
  assert.equal(await status('/api/alerts/doesnotexist', { method: 'PATCH', headers: H, body: '{}' }), 404);
  for (const a of await (await fetch(`${base}/api/alerts`)).json()) await fetch(`${base}/api/alerts/${a.id}`, { method: 'DELETE', headers: H });
});

test('a "once" alert fires once even when checks overlap', async () => {
  const a = await (await fetch(`${base}/api/alerts`, { method: 'POST', headers: H, body: JSON.stringify({ symbol: 'BINANCE:BTCUSDT', tf: '1D', left: 'close', op: '>', right: 1 }) })).json();
  await Promise.all(Array.from({ length: 5 }, () => fetch(`${base}/api/alerts/check`, { method: 'POST', headers: H })));
  const log = await (await fetch(`${base}/api/alerts/log`)).json();
  assert.equal(log.filter((e) => e.alertId === a.id).length, 1);
  await fetch(`${base}/api/alerts/${a.id}`, { method: 'DELETE', headers: H });
});

test('static files cannot escape their folder', async () => {
  for (const u of ['/..%2F..%2Fserver.js', '/custom/..%2Fserver.js', '/custom/..%2F..%2F..%2Fetc%2Fpasswd', '/..%5cserver.js'])
    assert.ok([403, 404].includes(await status(u)), u);
});

test('POST /api/shutdown stops a running copy (used by the installer to update)', async () => {
  const { spawn } = await import('node:child_process');
  const port = 41000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, ['server.js'], { cwd: new URL('..', import.meta.url), env: { ...process.env, PORT: String(port), QT_OFFLINE: '1' }, stdio: 'pipe' });
  const exited = new Promise((r) => child.on('exit', r));
  // Deadlines, not a fixed number of polls: on a busy machine the copy can take several seconds to start.
  const within = (ms, p, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`${what} took over ${ms / 1000}s`)), ms).unref())]);
  try {
    let out = '';
    const actual = await within(30000, new Promise((ok, no) => {
      child.stdout.on('data', (d) => { out += d; const m = /localhost:(\d+)/.exec(out); if (m) ok(Number(m[1])); });
      exited.then((code) => no(new Error(`the copy exited (${code}) before it started:\n${out}`)));
    }), 'starting the copy');
    assert.equal((await fetch(`http://127.0.0.1:${actual}/api/shutdown`, { method: 'POST' })).status, 403, 'needs the app header');
    assert.equal((await fetch(`http://127.0.0.1:${actual}/api/shutdown`, { method: 'POST', headers: { 'x-qt': '1' } })).status, 200);
    assert.equal(await within(10000, exited, 'shutting down'), 0);
  } finally {
    // Always stop it: a copy left running keeps this test file's process alive, and the whole run hangs.
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
});

test('slash notation: pairs stay pairs, two symbols make a ratio', async () => {
  const r = async (s) => (await (await fetch(`${base}/api/resolve?symbol=${encodeURIComponent(s)}`)).json()).id;
  assert.equal(await r('BTC/USDT'), 'BINANCE:BTCUSDT');
  assert.equal(await r('EUR/USD'), 'FX:EURUSD');
  assert.equal(await r('BTCUSDT/ETHUSDT'), 'SPREAD:BINANCE:BTCUSDT / BINANCE:ETHUSDT');
  const sp = await (await fetch(`${base}/api/candles?symbol=${encodeURIComponent('BTCUSDT/ETHUSDT')}&tf=1D&limit=20`)).json();
  assert.equal(sp.candles.length, 20);
  assert.ok(Math.abs(sp.candles.at(-1).close - 1) < 1e-9, 'offline fixture serves the same bars for both sides');
});

test('a watchlist alert checks every symbol on the list, once each', async () => {
  await fetch(`${base}/api/state`, { method: 'PUT', headers: H, body: JSON.stringify({ watchlists: { Crypto: ['BINANCE:BTCUSDT', 'BINANCE:ETHUSDT'] } }) });
  const a = await (await fetch(`${base}/api/alerts`, { method: 'POST', headers: H, body: JSON.stringify({ watchlist: 'Crypto', tf: '1D', left: 'close', op: '>', right: 0 }) })).json();
  assert.equal(a.watchlist, 'Crypto');
  await fetch(`${base}/api/alerts/check`, { method: 'POST', headers: H });
  await fetch(`${base}/api/alerts/check`, { method: 'POST', headers: H });
  const fired = (await (await fetch(`${base}/api/alerts/log`)).json()).filter((e) => e.alertId === a.id);
  assert.deepEqual(fired.map((e) => e.symbol).sort(), ['BINANCE:BTCUSDT', 'BINANCE:ETHUSDT']);
  assert.ok(fired.every((e) => e.text.includes(e.symbol)), 'each message names its symbol');
  const none = await fetch(`${base}/api/alerts`, { method: 'POST', headers: H, body: JSON.stringify({ tf: '1D', left: 'close', op: '>', right: 0 }) });
  assert.equal(none.status, 400);
  await fetch(`${base}/api/alerts/${a.id}`, { method: 'DELETE', headers: H });
});

test('multi-condition alerts: all must hold, or any, and five at most', async () => {
  const mk = async (body) => fetch(`${base}/api/alerts`, { method: 'POST', headers: H, body: JSON.stringify({ symbol: 'BTCUSDT', tf: '1D', trigger: 'once', ...body }) });
  const all = await (await mk({ conditions: [{ left: 'close', op: '>', right: 1 }, { left: 'close', op: '<', right: 1 }], match: 'all' })).json();
  const any = await (await mk({ conditions: [{ left: 'close', op: '>', right: 1 }, { left: 'close', op: '<', right: 1 }], match: 'any' })).json();
  const line = await (await mk({ conditions: [{ left: 'close', op: '>', right: { line: { t1: 0, p1: 1, t2: 1, p2: 1, extend: 'right' } } }] })).json();
  await fetch(`${base}/api/alerts/check`, { method: 'POST', headers: H });
  const log = await (await fetch(`${base}/api/alerts/log`)).json();
  assert.ok(!log.some((e) => e.alertId === all.id), 'all: one false condition blocks it');
  assert.ok(log.some((e) => e.alertId === any.id), 'any: one true condition fires it');
  assert.ok(log.some((e) => e.alertId === line.id), 'a drawn line works as a condition');
  const six = await mk({ conditions: Array.from({ length: 6 }, () => ({ left: 'close', op: '>', right: 1 })) });
  assert.equal(six.status, 400);
  for (const a of [all, any, line]) await fetch(`${base}/api/alerts/${a.id}`, { method: 'DELETE', headers: H });
});

test('static assets return ETag and 304 Not Modified for fast reopen caching', async () => {
  const first = await fetch(`${base}/js/app.js`);
  assert.equal(first.status, 200);
  const etag = first.headers.get('etag');
  assert.ok(etag && etag.startsWith('W/"'), 'weak ETag present');
  const second = await fetch(`${base}/js/app.js`, { headers: { 'If-None-Match': etag } });
  assert.equal(second.status, 304);
  assert.equal(await second.text(), '');
});

test('WebSocket server enforces RFC 6455 masking and cumulative 64KB fragmented frame cap', async () => {
  const net = await import('node:net');
  const { randomBytes } = await import('node:crypto');
  const port = Number(new URL(base).port);

  const openRawWs = () => new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
      const key = randomBytes(16).toString('base64');
      sock.write(
        `GET /api/v1/ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
    });
    let head = '';
    const onData = (chunk) => {
      head += chunk.toString('latin1');
      if (head.includes('\r\n\r\n')) {
        sock.off('data', onData);
        if (!head.startsWith('HTTP/1.1 101')) return reject(new Error(head));
        resolve(sock);
      }
    };
    sock.on('data', onData);
    sock.once('error', reject);
  });

  const makeMaskedFrame = (fin, opcode, payload) => {
    const mask = randomBytes(4);
    const len = payload.length;
    const hdr = len < 126
      ? Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | len])
      : Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | 126, (len >> 8) & 0xff, len & 0xff]);
    const masked = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i & 3];
    return Buffer.concat([hdr, mask, masked]);
  };

  const waitCloseCode = (sock) => new Promise((resolve) => {
    let code = null;
    sock.on('data', (buf) => {
      if (buf.length >= 4 && (buf[0] & 0x0f) === 0x8) code = buf.readUInt16BE(2);
    });
    sock.once('close', () => resolve(code));
  });

  // 1) Unmasked client frame must be rejected with 1002
  const s1 = await openRawWs();
  const c1 = waitCloseCode(s1);
  s1.write(Buffer.from([0x81, 0x02, 0x7b, 0x7d])); // unmasked "{}"
  assert.equal(await c1, 1002);

  // 2) Fragmented frames exceeding 64KB total must be rejected with 1009
  const s2 = await openRawWs();
  const c2 = waitCloseCode(s2);
  const chunk40k = Buffer.alloc(40 * 1024, 0x61);
  s2.write(makeMaskedFrame(false, 0x1, chunk40k));
  s2.write(makeMaskedFrame(false, 0x0, chunk40k));
  assert.equal(await c2, 1009);
});
