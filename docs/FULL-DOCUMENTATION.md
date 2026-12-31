# Meno Charts v1.5.0 — Complete User, Trader & Deployment Documentation

**Meno Charts** by **Menaka / Meno Pixels** (`https://menopixels.studio`) is an open-source (MIT), zero-dependency multi-pane market charting, XAU/USD & Forex analysis, Bar Replay, strategy testing, and MetaTrader 5 terminal built on Node.js (`>= 22.5`), `node:sqlite`, RFC 6455 WebSockets, and Lightweight Charts (Apache 2.0).

---

## Table of Contents
1. [Editions Comparison](#1-editions-comparison)
2. [Installation & Deployment](#2-installation--deployment)
3. [Interface & Navigation Guide](#3-interface--navigation-guide)
4. [Keyboard Shortcuts & Custom Hotkeys](#4-keyboard-shortcuts--custom-hotkeys)
5. [XAU/USD, Forex & Multi-Market Data Feeds](#5-xauusd-forex--multi-market-data-feeds)
6. [Pro Drawing Tools, Magnet & Sizing Calculator](#6-pro-drawing-tools-magnet--sizing-calculator)
7. [Indicators, Templates & Live Orderflow (DOM / CVD)](#7-indicators-templates--live-orderflow-dom--cvd)
8. [FXReplay-Grade Bar Replay & Prop-Firm Journal](#8-fxreplay-grade-bar-replay--prop-firm-journal)
9. [Strategy Tester, Quant Checks & Alerts](#9-strategy-tester-quant-checks--alerts)
10. [Local MetaTrader 5 (MT5) Bridge](#10-local-metatrader-5-mt5-bridge)
11. [Security Architecture & Environment Variables](#11-security-architecture--environment-variables)
12. [API Reference (`/api/v1/*` & WebSocket)](#12-api-reference-apiv1--websocket)

---

## 1. Editions Comparison

| Capability | Full Windows Desktop (`MenoCharts-Setup`) | Full Web Edition (`MenoCharts-Web`) | Sealed Demo (`Demo-Setup` & `Demo-Web`) |
| --- | --- | --- | --- |
| **Chart Panes** | 1–16 panes + full sync | 1–16 panes + full sync | **Up to 2 panes** |
| **Indicators per Chart** | **Up to 10 per chart** | **Up to 10 per chart** | **Up to 3 per chart** |
| **Loaded History** | Up to **50,000** bars + SQLite infinite scroll-back | Up to **5,000** bars | Up to **1,500** bars (scroll-back disabled) |
| **Live Streaming** | Yes (Binance, Deriv, Biquote WS) | Yes | Yes (capped at 4 streams / 2 sockets per IP) |
| **All 75 Drawing Tools + Pro R:R Sizing** | Yes | Yes | Yes |
| **FXReplay Bar Replay + Session Jumps** | Yes | Yes | Yes |
| **Strategy Tester, Optimizer, Portfolio & Scanner** | Yes | Enabled | **Disabled (`403` + stubbed modules)** |
| **CSV Data Export** | Yes | Yes | **Disabled** |
| **Custom JS Indicators & Local MT5 Bridge** | Yes (full local files) | Disabled (`403`) | Disabled (`403`) |
| **Server Alerts & Webhooks** | Yes (SQLite + SSRF-safe webhooks) | Disabled (`403`) | Disabled (`403`) |
| **User Data Storage** | Local SQLite (`meno-state.db`) | Visitor browser `localStorage` | Local SQLite (Desktop Demo) / Browser (Web Demo) |
| **Anti-Bypass Protection** | Local 127.0.0.1 isolation | Host/origin allowlist + rate limits | **Compile-time `SEALED_DEMO` + Desktop SHA-256 launcher verification** |

---

## 2. Installation & Deployment

### A. Full Windows Desktop Software (`v1.4.0`, Recommended for Traders)
1. **Installer Wizard (`MenoCharts-Setup-1.4.0-x64.exe`):**
   - Double-click `MenoCharts-Setup-1.4.0-x64.exe`, choose your install folder (default `%LOCALAPPDATA%\Programs\Meno Charts`), select Start Menu / Desktop shortcuts, and click **Install**.
   - Supports silent enterprise installation:
     ```bat
     MenoCharts-Setup-1.4.0-x64.exe /S /D="C:\Apps\Meno Charts"
     ```
   - Personal charts, watchlists, drawings, alerts, templates, and SQLite market cache live safely in `%LOCALAPPDATA%\Meno Charts\data` and are preserved across upgrades or uninstalls (`Uninstall-MenoCharts.cmd`).
2. **Portable Bundle (`MenoCharts-Portable-1.4.0-x64.zip`):**
   - Extract anywhere and double-click **`Meno Charts.exe`** (tray icon opens automatically in your browser; double-click tray icon to reopen, right-click to exit).

### B. Sealed Demo Edition (`Demo-Setup` Desktop & `Demo-Web`)
Both Demo packages are compile-time sealed (`SEALED_DEMO = true`, `DEMO_LOCKED = true`, Strategy Tester & Quant math stubbed, Custom JS & MT5 excluded) and cannot be unlocked by changing environment variables:
- **Demo Windows Installer (`MenoCharts-Demo-Setup-1.4.0-x64.exe`) / Portable (`MenoCharts-Demo-Portable-1.4.0-x64.zip`):**
  - Verifies SHA-256 hashes of all critical server, engine, and UI files on every launch before booting Node.js; refuses to start if tampered with.
- **Demo Web (`MenoCharts-Demo-Web-1.4.0.zip` / `dist/meno-charts-demo-web/`):**
  - **Optional Passcode & Auto-Expiration + Brute-Force Protection:**
    ```env
    MENO_TEST_PASSCODE=your-secret-tester-code
    MENO_TEST_EXPIRES=2026-12-31T23:59:59Z
    ```
  - **Quick Tunnel from Your PC (Zero Hosting Cost):**
    ```powershell
    cd dist\meno-charts-demo-web
    $env:MENO_TEST_PASSCODE="demo2026"
    $env:PORT="3799"
    node start-demo.js
    ```
    Then share `cloudflared tunnel --url http://127.0.0.1:3799` — visitors must enter `demo2026` to unlock.

### C. Full Public Web Edition (`dist/MenoCharts-Web-1.4.0.zip`)
Includes `start-web.js`, `Dockerfile`, `render.yaml`, `.env.example`, and `DEPLOY-WEB.md` with `MENO_WEB_MODE=1` active by default.

### D. Running From Source
Requires Node.js `>= 22.5`, zero `npm install` needed:
```bash
node server.js --open
npm test               # Full test suite (security, engine, FXReplay, UI math)
npm run build:releases # Build Full & Demo Setup.exe, Portable.zip, and Web.zip packages
```

---

## 3. Interface & Navigation Guide

### Top Bar Controls
- **Brand & Preview Badge:** Left logo (`Meno`); when running in Limited Preview, shows **`PREVIEW`** to inspect limits.
- **Symbol Search (`#symbolBtn`):** Click or simply start typing any letter/digit anywhere on the chart. Supports synthetic spreads/ratios (`BTCUSDT/ETHUSDT`, `XAUUSD/XAGUSD`).
- **Timeframes (`1m 5m 15m 1h 4h 1D 1W` + custom box):** Enter any custom timeframe such as `7m`, `2h`, `3D`, `2W`, `3M`. Switching timeframes **preserves your inspected historical date** instead of jumping back to live!
- **Chart Type (`15` types):** Candles, Hollow Candles, Bars, Heikin Ashi, Line, Line with Markers, Step, Area, Baseline, Columns, Renko, Line Break, Range Bars, Kagi, Point & Figure.
- **Analysis Buttons:** **Indicators**, **Compare**, **Replay**, **Alert**.
- **Layout & Sync Popover (`#layoutMenuBtn`):** Switch `1 / 2 Side / 2 Stack / 3 / 4 / 6 / 8 / 16` charts plus toggle **Sync Symbol**, **Sync Interval**, and **Sync Crosshair**.
- **Workspaces:** Save/rename/duplicate complete named workspace snapshots (`meno-state.db`).
- **Right Utility Cluster:**
  - **`Log` cycler:** Cycles **Normal → Log (`Alt+L`) → Percentage (`%`) → Indexed (`100`)**.
  - **Lock Workspace (`Alt+K`):** Locks pane dividers and drawings against accidental drags during news spikes.
  - **Zen Mode (`Alt+Z`):** Hides top/side/bottom toolbars for full-screen price action (`Exit Zen` top-right).
  - **More (`⋯`) menu:** **Download PNG**, **Export CSV**, **Go to Date (`Alt+G`)**, **Keyboard Shortcuts**, and **Help & Docs**.
  - **Settings**, **Dark/Light Theme**, **Sidebar Toggle (`Alt+W`)**, and **Provider Status LED**.

---

## 4. Keyboard Shortcuts & Custom Hotkeys

Open **Settings → Hotkeys** (or **⋯ → Keyboard Shortcuts**) to rebind any shortcut:

| Action | Default Key | Action | Default Key |
| --- | --- | --- | --- |
| Zen / Focus Mode | `Alt+Z` | Trendline | `Alt+T` |
| Toggle Right Sidebar | `Alt+W` | Horizontal Line | `Alt+H` |
| Toggle Bottom Panel | `Alt+B` | Horizontal Ray | `Alt+J` |
| Hide Drawings Only (keep orders/alerts) | `Alt+D` | Vertical Line | `Alt+V` |
| Lock / Unlock Workspace | `Alt+K` | Crossline | `Alt+C` |
| Cycle Previous / Next Timeframe | `[` / `]` | Fib Retracement | `Alt+F` |
| Invert Price Scale | `Alt+I` | Rectangle | `Alt+Shift+R` |
| Toggle Logarithmic Scale | `Alt+L` | Select Chart Pane 1–16 | `Alt+1..8`, `Alt+Shift+1..8` |
| Go to Date | `Alt+G` | Undo / Redo Drawing | `Ctrl+Z` / `Ctrl+Y` |
| Replay Step Back / Forward / Play | `Shift+←` / `Shift+→` / `Shift+Space` | Cancel / Clear Selection | `Esc` |

---

## 5. XAU/USD, Forex & Multi-Market Data Feeds

- **Zero Cross-Feed Candle Stitching:** Every dataset is strictly keyed by `(symbol, tf, route, extended)` in SQLite `meno-market.db`. Futures (`GC=F`) and crypto tokens (`PAXG`) are never mixed into spot `XAUUSD`.
- **Per-Pane Spot Metals Switcher:** On `FX:XAUUSD` or `FX:XAGUSD`, click the **feed badge** under the OHLC legend to switch per pane between **Automatic**, **Deriv** (deep history + live WS), **Biquote** (MT5-style OTC mid + SignalR live ticks), **OANDA** (with free practice/live token), or Settings default.
- **US Stocks:** Routed via `Auto / Alpaca / Polygon / Yahoo / Nasdaq` (**Settings → Data Sources**), with Extended Hours (`ETH`) support.
- **Sessions & Calendar:** Enable **Settings → Session breaks → FX / Gold sessions (Asia · London · NY)** plus **Bid / Ask price lines**. Holiday & early-close reasons appear when clicking any chart's feed badge.
- **Infinite Scroll-Back:** Drag/pan left past the oldest candle to backfill from local SQLite and then upstream seamlessly.

---

## 6. Pro Drawing Tools, Magnet & Sizing Calculator

- **6 Categorized Drawbar Slots:** Click any category icon on the left rail for your last-used tool, or click its **`›`** corner arrow (or right-click) to open that category's menu (`Lines & Channels`, `Fib & Gann`, `Elliott Wave`, `Positions, Volume & Measure`, `Shapes, Arrows & Brushes`, `Text & Annotations`). Click the magnifying glass to search all **75 tools**.
- **Floating / Dockable Favorites Bar:** Click the **Star** utility icon on the drawbar to toggle `#favBar` (dock Vertical-Left or Horizontal-Bottom, or collapse to a pill).
- **Magnet Mode (`Off` → `Weak 18px` → `Strong OHLC`):** Hold `Ctrl`/`Cmd` anytime to temporarily force OHLC snap; hold `Shift` for 45° angle lock.
- **Pro Long / Short Position Tool:** Select any placed Long/Short box and click **Edit (pencil)**:
  - **Built-in Lot-Size Calculator:** Displays exact lots (`0.20 lots` for `XAUUSD` / Forex or units for crypto) from **Account ($)**, **Risk (%)**, and optional **Spread buffer (pips)**.
  - **Lock R:R Ratio (`[LOCK]`):** Dragging Stop Loss automatically scales Take Profit to keep your target R:R exact.
  - **R-Multiples (`1R`, `2R`, `3R`):** Optional partial target lines inside the profit box.
  - **Snap Entry to Live Price** & **Save as Default**.
- **Per-Timeframe Visibility, Custom Fib Levels & Extend Left/Right:** Configured in Drawing Settings alongside SQLite **Drawing Style Presets**.

---

## 7. Indicators, Templates & Live Orderflow (DOM / CVD)

- **80+ Built-in Indicators + CVD:** Including **Cumulative Volume Delta (`CVD`)**, Anchored VWAP, Session & Fixed-Range Volume Profiles, SMC/ICT concepts, and Auto Elliott Wave.
- **Left Price Scale for Overlays:** Indicator gear icon → **Price scale → Left (independent)**.
- **Indicator Templates:** Save multi-indicator stacks cleanly and apply in one click inside the Indicators modal (SQLite on Desktop; `localStorage` on Web).
- **Live Crypto DOM Tab:** Right sidebar → **DOM** for real-time bids, asks, cumulative depth bars, spread (bps), and book imbalance on Binance Spot/Futures, Bybit, and Coinbase.

---

## 8. FXReplay-Grade Bar Replay & Prop-Firm Journal

1. Click **Replay** in the topbar and click any historical candle.
2. Step with **`Shift+←` / `Shift+→`**, toggle play with **`Shift+Space`**, or jump directly to the next **`Asia` (00:00 UTC)**, **`London` (08:00 UTC)**, or **`NY` (13:00 UTC)** session open in 1 click.
3. Toggle **Sync** on multi-pane layouts so H4/H1/M15 step in lockstep; changing timeframe while in Replay keeps your exact replay timestamp!
4. Click **`Buy`** / **`Sell`** on the Replay bar (or **`Replay journal`** bottom tab) to place Market/Limit/Stop orders, move stops to Break-Even (**BE**), export CSV journals, inspect **Session Breakdown (Asia/London/NY)**, and track **Prop-Firm Challenge Rules** (Profit Target, Daily Loss Limit, Max Drawdown → `ACTIVE` / `PASSED` / `BREACHED`).

---

## 9. Strategy Tester, Quant Checks & Alerts

- **Strategy Tester (Bottom Panel):** Visual rule builder with PSR, PBO, Monte Carlo, Walk-Forward, and Bar Magnifier verification.
- **SQLite Alerts:** Supports multi-condition alerts (up to 5 rules), drawn-line crossings, whole-watchlist alerts, folder **Tags**, search filtering, bulk **Pause / Resume**, browser sound/Desktop notifications, and **SSRF-protected webhooks** (Discord, Slack, Telegram, custom HTTPS).

---

## 10. Local MetaTrader 5 (MT5) Bridge

Stream your exact broker's XAU/USD or FX candles and live ticks into Desktop Meno Charts:
```bash
pip install MetaTrader5
python examples/mt5/meno_mt5_bridge.py --symbols XAUUSD,EURUSD,GBPUSD --url http://127.0.0.1:3777
```
Optional auth token: set `MENO_BRIDGE_TOKEN=secret` on the server and pass `x-meno-bridge-token: secret` from your bridge script. Chart the pushed feed inside Meno Charts as **`MT5:XAUUSD`**.

---

## 11. Security Architecture & Environment Variables

- **Strict Same-Origin + Custom Header (`x-qt: 1`):** Protects local desktop state against cross-site request forgery.
- **Strict SHA-256 CSP & Security Headers:** `Content-Security-Policy` (no `unsafe-inline` scripts), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.
- **XSS Sanitization:** All toast notifications render via `textContent`; third-party news URLs validate `http:`/`https:`; custom colors validate hex/rgb patterns.
- **SSRF Protection:** Webhook validation blocks private/loopback/link-local/metadata IPs (IPv4 & IPv6), checks resolved DNS records, and disables HTTP redirects (`redirect: "error"`).

### Environment Variables Reference

| Variable | Purpose |
| --- | --- |
| `PORT` / `HOST` | HTTP/WS listen port (default `3777`) and host (default `127.0.0.1`) |
| `QT_DATA_DIR` / `QT_CUSTOM_DIR` | Override location of SQLite DBs & custom indicator JS files |
| `MENO_WEB_MODE=1` | Full public website mode (visitor `localStorage`, strict `403` isolation, rate limit) |
| `MENO_LIMITED_TEST=1` | Evaluation test preview (enables Web Mode + `2` panes, `3` indicators, `1500` bars, no backtest/CSV) |
| `MENO_TEST_PASSCODE` | Optional shared passcode screen (`HttpOnly` HMAC cookie) in Limited Test Mode |
| `MENO_TEST_EXPIRES` | Optional ISO date or Unix timestamp when a Limited Test link expires (`HTTP 410`) |
| `ALLOWED_HOSTS` / `ALLOWED_ORIGINS` | Comma-separated domain allowlists (supports `*.domain.com`) for Web deployments |
| `TRUST_PROXY=1` | Read `X-Forwarded-For` IP cleanly behind Nginx / Cloudflare / Render |
| `MENO_BRIDGE_TOKEN` | Optional secret required on `POST /api/v1/bridge/*` |
| `ALPACA_KEY_ID`, `ALPACA_SECRET_KEY`, `POLYGON_API_KEY`, `OANDA_TOKEN` | Optional server-side API keys (never sent to browsers) |

---

## 12. API Reference (`/api/v1/*` & WebSocket)

See also [docs/meno-engine.md](meno-engine.md) for concise schema payloads:
- `GET /api/v1/health`, `GET /api/v1/candles`, `GET /api/v1/sessions`, `GET /api/v1/orderbook`
- `GET /api/v1/providers`, `PUT /api/v1/providers/routing`, `POST /api/v1/providers/:id/test`
- `GET/PUT/PATCH /api/v1/state`, `GET/POST/DELETE /api/v1/templates`, `GET/POST/DELETE /api/v1/drawing-presets`
- `GET/POST/PATCH/DELETE /api/v1/alerts`, `GET /api/v1/alerts/log`, `POST /api/v1/alerts/check`
- `POST /api/v1/backtest/optimize`, `POST /api/v1/backtest/portfolio`
- `GET /api/v1/bridge/symbols`, `POST /api/v1/bridge/bars`, `POST /api/v1/bridge/tick`
- `WS /api/v1/ws` (multiplexed subscribe/unsubscribe + server bar/status/alert events)
