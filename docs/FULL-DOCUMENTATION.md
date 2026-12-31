# Meno Charts — Complete User, Trader & Deployment Documentation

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

| Capability | Windows Desktop (Standard & MT5) | Web Edition (`MENO_WEB_MODE=1`) | Limited preview (`MENO_LIMITED_TEST=1`) |
| --- | --- | --- | --- |
| **Chart Panes** | 1–16 panes + full sync | 1–16 panes + full sync | **Up to 2 panes** |
| **Indicators per Chart** | **Up to 10 per chart** | **Up to 10 per chart** | **Up to 3 per chart** |
| **Loaded History** | Up to **50,000** bars + SQLite infinite scroll-back | Up to **5,000** bars | Up to **1,500** bars (scroll-back disabled) |
| **Live Streaming** | Yes (Binance, Deriv, Biquote WS) | Yes | Yes (capped at 4 streams / 2 sockets per IP) |
| **All 75 Drawing Tools + Pro R:R Sizing** | Yes | Yes | Yes |
| **FXReplay Bar Replay + Session Jumps** | Yes | Yes | Yes |
| **Strategy Tester, Optimizer, Portfolio & Scanner** | Yes | Enabled | **Disabled (`403`)** |
| **CSV Data Export** | Yes | Yes | **Disabled** |
| **Custom JS Indicators & Local MT5 Bridge** | Yes (full local files) | Disabled (`403`) | Disabled (`403`) |
| **Server Alerts & Webhooks** | Yes (SQLite + SSRF-safe webhooks) | Disabled (`403`) | Disabled (`403`) |
| **User Data Storage** | Local SQLite (`meno-state.db`) | Visitor browser `localStorage` | Visitor browser `localStorage` |
| **Anti-Bypass Protection** | Local 127.0.0.1 isolation | Host/origin allowlist + rate limits | Host/origin allowlist + rate limits |

---

## 2. Installation & Deployment

### A. Windows Desktop Software (Recommended for Traders)
Files are on the [latest release](https://github.com/menogt/MenoCharts/releases/latest) page. `<edition>` is `Standard` or `MT5`; both can be installed and open at the same time.
1. **Installer (`MenoCharts-<edition>-Setup-<version>-x64.exe`):**
   - Double-click it and click **Install & Launch**. It installs for your Windows account in `%LOCALAPPDATA%\Programs\Meno Charts` (or `Meno Charts MT5`) and adds Start Menu and Desktop shortcuts. Run a newer one to upgrade.
   - Add `/S` to install without a window:
     ```bat
     MenoCharts-Standard-Setup-<version>-x64.exe /S
     ```
   - Personal charts, watchlists, drawings, alerts, templates, and SQLite market cache live safely in `%LOCALAPPDATA%\Meno Charts\data` (or `Meno Charts MT5\data`) and are preserved across upgrades and uninstalls.
   - Uninstall from **Windows Settings → Apps → Installed apps**, or run `uninstall.cmd` in the install folder.
2. **Portable Bundle (`MenoCharts-<edition>-Portable-<version>-x64.zip`):**
   - Extract anywhere and double-click **`Meno Charts.exe`** (or **`Meno Charts MT5.exe`**). It opens in its own window and uses the same data folder as the installed app.

### B. Limited Preview for Testers
`MENO_LIMITED_TEST=1` runs Web Mode with fewer panes, indicators and bars. It can ask for a passcode and stop working on a date:
```powershell
$env:MENO_LIMITED_TEST="1"
$env:MENO_TEST_PASSCODE="your-secret-tester-code"
$env:MENO_TEST_EXPIRES="2030-12-31T23:59:59Z"
$env:PORT="3799"
node server.js
```
To share it from your own PC, run `cloudflared tunnel --url http://127.0.0.1:3799` and set `TRUST_PROXY=1`, so visitors are told apart.

### C. Public Web Edition (`MenoCharts-Standard-Web-<version>.zip`)
Includes `start-web.js`, `Dockerfile`, `render.yaml`, `.env.example`, and `DEPLOY-WEB.md` with `MENO_WEB_MODE=1` active by default.

### D. Running From Source
Requires Node.js `>= 22.5`, zero `npm install` needed:
```bash
node server.js --open
npm test               # Full test suite (security, engine, FXReplay, UI math)
npm run test:browser   # The real page in Edge or Chrome, with simulated MT5 data
npm run build:releases # Build the Standard & MT5 Setup.exe and Portable.zip, and the Web.zip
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
Or attach the `MenoChartsBridge.mq5` Expert Advisor, which needs no Python. Chart the pushed feed inside Meno Charts as **`MT5:XAUUSD`**.

- **Times:** brokers run MetaTrader on their own clock, often UTC+2 in winter and UTC+3 in summer. Meno Charts learns your broker's offset from the bridge or its live ticks and shows the right time, so MT5 charts line up with other feeds, sessions and the economic calendar. 4h and daily candles keep your broker's boundaries. Click the feed badge to see the clock in use.
- **Gaps:** both bridges send history again after Meno Charts or MetaTrader was closed or lost its connection, and replace just-closed candles with the broker's own once a minute. Leave them running.
- **Upgrading from 1.6.3 or older:** download the EA again from the **MT5 Bridge** window, replace the old file and compile it. The old one keeps working, without filling gaps.
- **Access token (optional):** set `MENO_BRIDGE_TOKEN=secret` on the server, and `InpBridgeToken` in the EA or `--token secret` for the script.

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
| `TRUST_PROXY` | How many proxies of yours are in front (`1` for just Nginx, Caddy or a tunnel; `2` for Cloudflare then Nginx). Visitors are then told apart by the address that proxy saw in `X-Forwarded-For`. Leave it unset without a proxy. Nginx needs a setting for this, see below |
| `CLIENT_IP_HEADER` | With `TRUST_PROXY`: take the visitor's address from this header instead, such as `cf-connecting-ip`. Only use one that your proxy always sets itself, and make sure the server can't be reached around that proxy |
| `MENO_BRIDGE_TOKEN` | Optional secret required on `POST /api/v1/bridge/*` |
| `ALPACA_KEY_ID`, `ALPACA_SECRET_KEY`, `POLYGON_API_KEY`, `OANDA_TOKEN` | Optional server-side API keys (never sent to browsers) |

**Nginx** passes on whatever `X-Forwarded-For` a visitor sends unless it is told to add the address it saw. Without the last line below, visitors can get around the request limit, and honest ones share a single limit:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

Caddy and Cloudflare tunnels add the address by themselves.

The web package reads these variables from a `.env` file next to `start-web.js` as well. From source, use `node --env-file=.env server.js`; with Docker, `docker run --env-file .env`.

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
