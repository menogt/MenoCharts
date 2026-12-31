<div align="center">

<img src="public/brand/meno-logo-full.png" alt="Meno Charts Logo" height="84" />

# Meno Charts

**Open-source multi-pane financial charting & MetaTrader 5 terminal — zero npm dependencies.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.5-089981.svg)](https://nodejs.org)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-2962ff.svg)](package.json)
[![Studio](https://img.shields.io/badge/Studio-menopixels.studio-f5b301.svg)](https://menopixels.studio)
[![YouTube](https://img.shields.io/badge/YouTube-Subscribe%20%40meno6767-ff4757.svg)](https://www.youtube.com/@meno6767?sub_confirmation=1)

[Star this Repo](https://github.com/menogt/MenoCharts) · [Website (menopixels.studio)](https://menopixels.studio) · [Subscribe on YouTube](https://www.youtube.com/@meno6767?sub_confirmation=1) · [Full Documentation](docs/FULL-DOCUMENTATION.md)

</div>

---

## Two Software Editions

Meno Charts ships as **two standalone desktop applications** (plus a deployable Web Edition) that share the same zero-dependency engine and let you **switch live between Standard APIs and your local MetaTrader 5 terminal anytime** from the topbar (`APIs` ↔ `MT5 Bridge`):

| Edition | Default Feed Mode | Best For | Installer / Package |
| --- | --- | --- | --- |
| **Meno Charts Standard Edition** | Standard APIs (Crypto, FX, Stocks, Screener, Heatmap) — switchable to MT5 | Crypto, multi-asset research, web self-hosting & all-market charting | `MenoCharts-Standard-Setup-<version>-x64.exe` / `MenoCharts-Standard-Web-<version>.zip` |
| **Meno Charts MT5 Bridge Edition** | Local MetaTrader 5 Bridge (`MT5:XAUUSD`, broker-exact FX/Metals) — switchable to APIs | Forex & Gold (`XAU/USD`) traders wanting exact broker candles & live spreads at \$0 cost | `MenoCharts-MT5-Setup-<version>-x64.exe` / `MenoCharts-MT5-Portable-<version>-x64.zip` |

Download either from the [latest release](https://github.com/menogt/MenoCharts/releases/latest). They install side by side (`Programs\Meno Charts` and `Programs\Meno Charts MT5`), keep separate data, and can be open at the same time.

---

## Highlights

- **Rich Drawing Customizations & Quick-Style Toolbar:**
  - Floating Quick-Style Toolbar above any selected drawing: **16-color curated trader swatches**, custom hex & color picker, independent **Stroke Color + Opacity (`10–100%`)**, **Fill / Badge Color + Opacity (`0–85%`)**, **Width (`1–4px`)**, **Line Style (`solid / dashed / dotted`)**, **Copy / Duplicate**, **Lock**, **Settings**, and **Delete**.
  - Upgraded Drawing Settings modal with real-time live preview, custom **Text Color / Font Size / Bold / Custom Label** annotations on lines/boxes/channels, saved **Style Presets**, and **"Set as Default for Tool"**.
- **Switchable MetaTrader 5 Bridge (`examples/mt5`):**
  - **Option 1 — Zero-Python MQL5 EA (`MenoChartsBridge.mq5`):** Download directly inside the app's **MT5 Bridge** modal, attach to any MT5 chart, and stream broker OHLC bars & live bid/ask ticks with no Python install.
  - **Option 2 — 1-Click Python Bridge (`meno_mt5_bridge.py`):** Start/stop locally from inside the UI and monitor live connection logs.
- **Professional Technical Suite:**
  - **15 chart types** (Candles, Heikin Ashi, Renko, Kagi, Point & Figure, Range Bars, Line Break)
  - **90+ built-in technical indicators** + custom JavaScript indicator plugins + up to 10 indicators per pane
  - **75+ drawing tools** including Fibonacci, Elliott Wave detection, Volume Profiles (VPVR, SVP, FRVP), and Pro Long/Short R:R position sizing
  - **Bar Replay & Prop-Firm Journal**, **Strategy Tester** (walk-forward, Monte Carlo, PBO, PSR), **Screener**, **Heatmap**, **SQLite persistence**, and **multiplexed RFC 6455 WebSocket streams**
- **Web Compliance Guard (`MENO_SAFE_WEB_FEEDS=1`):**
  - Optional environment switch for public web deployments that disables third-party scraped endpoints (`Yahoo`, `Nasdaq`, `Forex Factory`) so you control how public market feeds are sourced.

---

## Quick Start (From Source)

Requires **Node.js 22.5+** (built-in `node:sqlite`). Zero `npm install` needed!

```bash
git clone https://github.com/menogt/MenoCharts.git
cd MenoCharts
npm start
```

### Other Useful Commands

```bash
npm test              # Run full automated test suite
npm run test:browser  # Check the real page in Edge or Chrome
npm run doctor        # Check reachable market feeds from your connection
npm run build:releases # Build Standard + MT5 Setup EXEs, Portable ZIPs & Web ZIP
```

---

## Connecting MetaTrader 5 (Zero Cost)

1. Open **Meno Charts** (or **Meno Charts MT5**) on Windows.
2. Click the **`APIs` / `MT5 Bridge`** button in the topbar.
3. Choose **Option 1 (Zero-Python MQL5 EA)**:
   - Click **Download MenoChartsBridge.mq5** (or copy from [examples/mt5/MenoChartsBridge.mq5](examples/mt5/MenoChartsBridge.mq5)) to `MT5 → MQL5 → Experts`.
   - In MetaTrader 5 (`Tools → Options → Expert Advisors`), allow WebRequest for `http://127.0.0.1:3777` (or `3778` for MT5 Edition).
   - Compile (`F7`), drag onto an `XAUUSD` chart, and open **`MT5:XAUUSD`**.
   - Leave it attached: gaps fill themselves after Meno Charts or MetaTrader was closed, and candle times are converted from your broker's time zone.
   - *(Or use **Option 2** right inside the modal to start `examples/mt5/meno_mt5_bridge.py` in 1 click.)*

---

## Support the Project

If Meno Charts saves you money or improves your trading workflow:
- ⭐ **[Star this repository on GitHub](https://github.com/menogt/MenoCharts)**
- ▶ **[Subscribe to @meno6767 on YouTube](https://www.youtube.com/@meno6767?sub_confirmation=1)**
- 🌐 **Visit [menopixels.studio](https://menopixels.studio)**

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md)!

---

## Code Signing Policy

Official Windows release installers built by GitHub Actions (`.github/workflows/release.yml`) are configured for free open-source code signing through **SignPath.io**, using a certificate by the **SignPath Foundation** (see [docs/CODE-SIGNING-SIGNPATH.md](docs/CODE-SIGNING-SIGNPATH.md)).

- **Team & Approvers:** Releases are built automatically on GitHub-hosted `windows-latest` runners from tagged commits on `main` and reviewed/approved by repository maintainer **Menaka (`@menogt`)**.
- **Privacy Policy:** Meno Charts runs locally on your machine and does not transmit telemetry, analytics, drawings, watchlists, or broker credentials to Meno Pixels or any third party. Network traffic goes strictly to the market-data providers or local MetaTrader 5 bridge you choose to enable.

---

## License & Attributions

- **Meno Charts** is open-source under the **[MIT License](LICENSE)** — Copyright &copy; 2026 **Menaka / Meno Pixels** (`https://menopixels.studio`), derived from open-source MIT foundations (Copyright &copy; 2026 Lewis Jackson).
- Uses **TradingView Lightweight Charts&trade;** (`Apache License 2.0`) — Copyright &copy; 2026 TradingView, Inc. ([https://www.tradingview.com/](https://www.tradingview.com/)). See [NOTICE](NOTICE) and [public/vendor/lightweight-charts.LICENSE](public/vendor/lightweight-charts.LICENSE).
- Meno Charts is an independent open-source project by Meno Pixels and is not affiliated with or endorsed by TradingView, Inc.
- Market feeds remain subject to each exchange/provider/broker's terms. Nothing in this software constitutes financial advice.
