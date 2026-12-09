// Switchable Feed Mode (Standard APIs vs Local MetaTrader 5 Bridge) & 1-Click Connect UI.
import { api, esc } from "./api.js";
import { DEFAULT_FEED_MODE, EDITION_LABEL } from "./edition.js";

export function activeFeedMode(app) {
  return app?.settings?.feedMode || app?.defaultFeedMode || DEFAULT_FEED_MODE || "api";
}

export function syncMt5TopbarBadge(app, liveCount = null) {
  const btn = document.getElementById("mt5Btn");
  const label = document.getElementById("mt5ModeLabel");
  if (!btn || !label) return;
  const mode = activeFeedMode(app);
  btn.classList.toggle("mt5-active", mode === "mt5");
  if (typeof liveCount === "number") btn.classList.toggle("mt5-live", liveCount > 0);
  label.textContent = mode === "mt5" ? "MT5 Bridge" : "APIs";
  btn.title = mode === "mt5"
    ? "Feed mode: Local MetaTrader 5 Bridge (click to switch to Standard APIs or configure MT5)"
    : "Feed mode: Standard APIs (click to switch to Local MetaTrader 5 Bridge)";
}

export async function refreshMt5BadgeStatus(app) {
  try {
    const st = await api.get("/api/v1/bridge/status");
    const count = Array.isArray(st?.symbols) ? st.symbols.length : 0;
    const running = Boolean(st?.process?.running);
    syncMt5TopbarBadge(app, running ? Math.max(1, count) : count);
    return st;
  } catch {
    syncMt5TopbarBadge(app);
    return null;
  }
}

export async function openMt5BridgeModal(app) {
  const curMode = activeFeedMode(app);
  const edLabel = app.editionLabel || EDITION_LABEL || "Standard Edition";
  const serverOrigin = window.location.origin;

  const card = app.modal(
    "MetaTrader 5 Bridge & Feed Switcher",
    `<div class="mt5-modal">
      <div class="mt5-switch-bar">
        <div>
          <strong>Data Feed Mode</strong>
          <span class="hint-text">Edition default: <b>${esc(edLabel)}</b> — switch between Standard APIs and your broker's MT5 terminal anytime.</span>
        </div>
        <div class="mt5-seg" role="group" aria-label="Data feed mode">
          <button type="button" data-mode="api" class="${curMode === "api" ? "active" : ""}">Standard APIs</button>
          <button type="button" data-mode="mt5" class="${curMode === "mt5" ? "active" : ""}">MT5 Bridge</button>
        </div>
      </div>

      <div class="mt5-quick-row">
        <input id="mt5QuickSym" class="in" value="XAUUSD" placeholder="MT5 symbol (e.g., XAUUSD, EURUSD, GOLD)" style="flex:1;min-width:140px">
        <button type="button" id="mt5OpenSymBtn" class="btn primary">Open MT5 Chart</button>
        <button type="button" id="mt5BackApiBtn" class="btn">Back to FX:XAUUSD (API)</button>
      </div>

      <div class="mt5-live-box">
        <div class="mt5-box-head">
          <strong>Streamed MT5 Symbols</strong>
          <span id="mt5StatusPill" class="mt5-pill">Checking…</span>
        </div>
        <div id="mt5SymList" class="mt5-sym-list"></div>
      </div>

      <div id="mt5WebWarn" class="hint-text mt5-web-warn" hidden>
        You are viewing Web Edition (hosted remotely). MT5 connects locally on Windows — install <b>Meno Charts MT5 Bridge Edition</b> from GitHub Releases or download the MQL5 EA below for local use.
      </div>

      <div class="mt5-tabs" role="tablist">
        <button type="button" class="mt5-tab active" data-mt5-tab="ea">Option 1: Zero-Python MQL5 EA (Easiest)</button>
        <button type="button" class="mt5-tab" data-mt5-tab="py">Option 2: 1-Click Python Bridge</button>
      </div>

      <div class="mt5-pane" data-mt5-pane="ea">
        <p class="hint-text">Stream live candles &amp; bid/ask straight out of MetaTrader 5 using <b>MenoChartsBridge.mq5</b> — no Python installation needed.</p>
        <ol class="mt5-steps">
          <li>Download <a class="btn small primary" href="/api/v1/bridge/ea" download="MenoChartsBridge.mq5">Download MenoChartsBridge.mq5</a> and copy it to <code>MT5 → File → Open Data Folder → MQL5 → Experts</code>.</li>
          <li>In MT5 open <code>Tools → Options → Expert Advisors</code>, enable <b>Allow WebRequest for listed URL</b>, and add <code>${esc(serverOrigin)}</code>.</li>
          <li>Compile in MetaEditor (<code>F7</code>), drag onto an <code>XAUUSD</code> chart, enable <b>Algo Trading</b>, then click <b>Open MT5 Chart</b> above.</li>
        </ol>
      </div>

      <div class="mt5-pane" data-mt5-pane="py" hidden>
        <div class="mt5-py-controls">
          <label class="field" style="flex:1">Symbols (comma-separated)
            <input id="mt5PySyms" class="in" value="XAUUSD,EURUSD,GBPUSD">
          </label>
          <button type="button" id="mt5StartBtn" class="btn primary">Start Bridge</button>
          <button type="button" id="mt5StopBtn" class="btn">Stop</button>
        </div>
        <p class="hint-text">Requires Python 3 with <code>pip install MetaTrader5</code> and MetaTrader 5 logged into your broker on this PC.</p>
        <pre id="mt5Logs" class="mt5-logs">Waiting for bridge status…</pre>
      </div>
    </div>`,
    {
      wide: true,
      foot: `<button type="button" class="btn" id="mt5RefreshBtn">Refresh</button><button type="button" class="btn primary" id="mt5DoneBtn">Done</button>`,
    },
  );

  const $m = (sel) => card.querySelector(sel);
  const segBtns = [...card.querySelectorAll(".mt5-seg [data-mode]")];
  const tabBtns = [...card.querySelectorAll(".mt5-tab")];
  const panes = [...card.querySelectorAll(".mt5-pane")];

  const applyFeedMode = (mode) => {
    app.settings.feedMode = mode;
    segBtns.forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
    syncMt5TopbarBadge(app);
    app.persist();
  };

  segBtns.forEach((b) => {
    b.onclick = () => {
      const mode = b.dataset.mode;
      applyFeedMode(mode);
      if (mode === "mt5" && app.active && !String(app.active.cfg.symbol || "").startsWith("MT5:")) {
        app.toast("Switched to MT5 Bridge mode. Click 'Open MT5 Chart' to load MT5:XAUUSD.");
      } else if (mode === "api" && app.active && String(app.active.cfg.symbol || "").startsWith("MT5:")) {
        const clean = app.active.cfg.symbol.replace(/^MT5:/, "");
        app.setSymbol(clean === "XAUUSD" ? "FX:XAUUSD" : clean);
      }
    };
  });

  tabBtns.forEach((t) => {
    t.onclick = () => {
      const target = t.dataset.mt5Tab;
      tabBtns.forEach((x) => x.classList.toggle("active", x === t));
      panes.forEach((p) => { p.hidden = p.dataset.mt5Pane !== target; });
    };
  });

  $m("#mt5OpenSymBtn").onclick = () => {
    const raw = ($m("#mt5QuickSym").value || "XAUUSD").trim().toUpperCase().replace(/^MT5:/, "");
    if (!raw) return;
    applyFeedMode("mt5");
    app.closeModal();
    app.setSymbol(`MT5:${raw}`);
  };

  $m("#mt5BackApiBtn").onclick = () => {
    applyFeedMode("api");
    app.closeModal();
    app.setSymbol("FX:XAUUSD");
  };

  const renderStatus = async () => {
    try {
      const st = await api.get("/api/v1/bridge/status");
      const webBlocked = Boolean(st.webMode || st.limitedTest);
      $m("#mt5WebWarn").hidden = !webBlocked;
      $m("#mt5StartBtn").disabled = webBlocked || Boolean(st.process?.running);
      $m("#mt5StopBtn").disabled = webBlocked || !st.process?.running;

      const syms = Array.isArray(st.symbols) ? st.symbols : [];
      const running = Boolean(st.process?.running);
      const pill = $m("#mt5StatusPill");
      pill.textContent = running
        ? `Python Bridge Running (PID ${st.process.pid})`
        : syms.length
          ? `${syms.length} Active Feed${syms.length === 1 ? "" : "s"}`
          : "Standby";
      pill.className = `mt5-pill ${running || syms.length ? "ok" : ""}`;
      syncMt5TopbarBadge(app, running ? Math.max(1, syms.length) : syms.length);

      const listEl = $m("#mt5SymList");
      const uniqueSyms = [...new Map(syms.map((s) => [s.symbol, s])).values()];
      if (!uniqueSyms.length) {
        listEl.innerHTML = '<span class="hint-text">No MT5 symbols ingested yet. Attach MenoChartsBridge.mq5 or start the Python bridge below.</span>';
      } else {
        listEl.innerHTML = uniqueSyms.map((s) => `
          <button type="button" class="mt5-sym-chip" data-open-mt5="${esc(s.symbol)}">
            <b>${esc(s.symbol)}</b>
            <small>${esc(s.venue || "MT5")}</small>
          </button>`).join("");
        listEl.querySelectorAll("[data-open-mt5]").forEach((chip) => {
          chip.onclick = () => {
            applyFeedMode("mt5");
            app.closeModal();
            app.setSymbol(chip.dataset.openMt5);
          };
        });
      }

      const logLines = st.process?.logs?.length
        ? st.process.logs.join("\n")
        : st.process?.lastError || "Idle. Enter symbols above and click Start Bridge.";
      $m("#mt5Logs").textContent = logLines;
    } catch (err) {
      $m("#mt5StatusPill").textContent = "Unavailable";
      $m("#mt5Logs").textContent = err.message || "Could not query MT5 status.";
    }
  };

  $m("#mt5StartBtn").onclick = async () => {
    const syms = $m("#mt5PySyms").value;
    $m("#mt5StartBtn").disabled = true;
    try {
      await api.post("/api/v1/bridge/start", { symbols: syms });
      applyFeedMode("mt5");
      await renderStatus();
    } catch (err) {
      app.toast(err.message || "Could not start MT5 bridge.", "err");
      await renderStatus();
    }
  };

  $m("#mt5StopBtn").onclick = async () => {
    try {
      await api.post("/api/v1/bridge/stop", {});
      await renderStatus();
    } catch (err) {
      app.toast(err.message || "Could not stop MT5 bridge.", "err");
    }
  };

  $m("#mt5RefreshBtn").onclick = () => renderStatus();
  $m("#mt5DoneBtn").onclick = () => app.closeModal();

  await renderStatus();
  const poll = setInterval(() => {
    if (!card.isConnected) return clearInterval(poll);
    renderStatus();
  }, 2500);
  app.onModalClose = () => clearInterval(poll);
}
