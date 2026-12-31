// Runs examples/mt5/meno_mt5_bridge.py itself against a real server. Skipped where Python isn't installed.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "meno-py-"));
process.env.QT_DATA_DIR = path.join(temp, "data");
process.env.QT_OFFLINE = "1";
process.env.MENO_BRIDGE_TOKEN = "secret";
const { start } = await import("../server.js");
const { server, port } = await start(0);
test.after(() => { server.closeAllConnections?.(); server.close(); });

const python = ["python3", "python"].find((cmd) => String(spawnSync(cmd, ["-c", "print(41 + 1)"], { timeout: 20_000 }).stdout).trim() === "42");
const skip = python ? false : "Python isn't installed";
const stateFile = path.join(temp, "state.json");
const mt5 = (state) => fs.writeFileSync(stateFile, JSON.stringify({ open: true, connected: true, history: 600, ...state }));
const until = async (check, what) => {
  for (let i = 0; i < 400; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`timed out: ${what}`);
};

function bridge(t, ...args) {
  const child = spawn(python, ["-u", path.join(import.meta.dirname, "fixtures", "mt5-python", "drive.py"), "--url", `http://127.0.0.1:${port}`, "--interval", "0.05", ...args], {
    env: { ...process.env, MT5_STATE: stateFile, BRIDGE_DIR: path.join(import.meta.dirname, "..", "examples", "mt5"), PYTHONDONTWRITEBYTECODE: "1", PYTHONIOENCODING: "utf-8" },
  });
  t.after(() => child.kill());
  const run = { log: "", count: (text) => run.log.split(text).length - 1 };
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => { run.log += d; });
  return run;
}
const stored = async (tf) => (await (await fetch(`http://127.0.0.1:${port}/api/v1/candles?symbol=MT5:EURUSD&tf=${tf}&limit=3000`)).json()).candles?.length || 0;

test("history that MetaTrader is still downloading arrives later, and again after MetaTrader was closed", { skip }, async (t) => {
  mt5({ history: 0 });
  const run = bridge(t, "--symbols", "EURUSD", "--tfs", "1m,1h", "--bars", "600", "--token", "secret");
  await until(async () => (await stored("1m")) >= 1, "live ticks arrive without history");
  assert.equal(run.count("[ok]"), 0);
  mt5({ history: 200 });
  await until(async () => (await stored("1h")) >= 200, "the part that is there");
  mt5({});
  await until(() => run.log.includes("Streaming live ticks"), "the whole history");
  assert.ok((await stored("1m")) >= 600 && (await stored("1h")) >= 600);

  const before = run.count("Pushed 600 bars");
  mt5({ open: false });
  await until(() => run.log.includes("MetaTrader was closed"), "noticing that MetaTrader was closed");
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(run.count("Pushed 600 bars"), before);
  mt5({ connected: false });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(run.count("Pushed 600 bars"), before, "not before it is connected to the broker");
  mt5({});
  await until(() => run.count("Pushed 600 bars") === before + 2, "history after reopening");
  assert.equal(run.count("MetaTrader was closed"), 1);
  assert.ok(!run.log.includes("OPENED A CLOSED METATRADER"), "a MetaTrader that the user closed stays closed");
  assert.ok(!/Traceback|\[warn\]/.test(run.log), run.log);
});

test("a wrong token is reported as one, also with a long history", { skip }, async (t) => {
  mt5({ history: 20_000 });
  const run = bridge(t, "--symbols", "GBPUSD", "--tfs", "1m", "--bars", "20000", "--token", "wrong");
  await until(() => run.log.includes("[warn]"), "a warning");
  assert.match(run.log, /refused GBPUSD \(1m\): HTTP 401/);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(!run.log.includes("Can't reach"), run.log);
});
