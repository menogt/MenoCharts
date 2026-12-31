# Privacy Policy — Meno Charts

**Effective Date:** December 31, 2026  
**Maintainer:** Menaka / Meno Pixels (`https://menopixels.studio`)  
**Repository:** `https://github.com/menogt/MenoCharts`

## 1. Local-First Design (No Telemetry)

**Meno Charts** is an open-source, local-first charting and market analysis desktop application. Meno Charts **does not collect, store, sell, or transmit personal data, usage analytics, crash telemetry, watchlists, drawings, strategies, or broker credentials** to Meno Pixels or any analytics service.

## 2. Data Stored Locally on Your Device

When you run Meno Charts Desktop on Windows, the following data is stored **strictly on your own computer** under `%LOCALAPPDATA%\Meno Charts\` (or `%LOCALAPPDATA%\Meno Charts MT5\`):

- **Workspaces, watchlists, drawings, alerts, and preferences:** Stored locally in SQLite (`data/meno-state.db`).
- **Cached market candles:** Stored locally in SQLite (`data/meno-market.db`) for faster chart reopening.
- **Window layout & WebView2 cache:** Stored locally in `window-state.txt` and `webview2-data/`.
- **Optional user-supplied API keys** (e.g., Alpaca, Polygon/Massive, OANDA): Stored locally in `data/feeds.json` and sent only to the provider you explicitly configure.

You can delete all locally stored data at any time by removing `%LOCALAPPDATA%\Meno Charts\` (and/or `%LOCALAPPDATA%\Meno Charts MT5\`).

## 3. External Network Connections

Meno Charts only initiates outbound network requests to:
- **Public market-data services**, to fetch the quotes, candles, order books, symbol lists and market statistics you look at: Binance (`binance.com`, `binance.vision`, `binance.us`), Bybit, BloFin, Coinbase, Kraken, CoinGecko, Yahoo Finance, Nasdaq, Deriv, and Biquote.
- **Market-data accounts you set up yourself**: Alpaca, Polygon/Massive, or OANDA. Your key is sent only to the service it belongs to.
- **News and economic-calendar feeds**: Cointelegraph, Decrypt, Nasdaq, Yahoo Finance, and Forex Factory (`faireconomy.media`).
- **User-configured alert webhooks** (only if you explicitly add a webhook URL to a price alert).
- **Localhost (`127.0.0.1`)** for communication between the embedded desktop window, the local Meno Engine backend, and the optional local MetaTrader 5 bridge.

These services see your IP address and which symbols are requested, as with any website you visit. Fonts, scripts and images are part of the app and are not loaded from other sites.

External links you explicitly click (such as GitHub, YouTube, or `menopixels.studio`) open in your system's default web browser.

## 4. Code Signing

Official Windows release installers are built on GitHub-hosted runners (`.github/workflows/release.yml`) and configured for free open-source code signing provided by [SignPath.io](https://signpath.io/), using a certificate by the [SignPath Foundation](https://signpath.org/).

## 5. Contact

For privacy questions or security reports, please open an issue at <https://github.com/menogt/MenoCharts/issues> or contact `menakaperera903@gmail.com`.
