# Changelog

All notable changes to **Meno Charts** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.6.4] - 2026-12-31

### Added
- **MT5 Gaps Fill Themselves:** The MetaTrader 5 Expert Advisor and the Python bridge send history again after Meno Charts or MetaTrader was closed or lost its connection, keep retrying quietly in between, wait for history that MetaTrader is still downloading, and replace just-closed candles with the broker's own once a minute. Download the EA again from the **MT5 Bridge** window to get this; the old one keeps working.
- **Checks in a Real Browser and Real Installers:** `npm run test:browser` opens the app in Edge or Chrome with simulated MT5 data, and every release is installed, opened, and uninstalled before it is published.

### Changed
- **MT5 Charts Show the Right Time:** Brokers run MetaTrader on their own clock, often UTC+2 or UTC+3, so MT5 candles used to be hours off from other feeds, sessions, and the economic calendar. The broker's offset and summer time rule are now worked out automatically and candles are converted to UTC. 4h and daily candles keep the broker's boundaries, and existing drawings, alerts on drawn lines, and anchored indicators on MT5 charts move with their candles. The feed badge shows the clock in use.
- **Fonts Are Part of the App:** The interface no longer loads fonts from Google, so it looks the same offline and makes no request to Google. `PRIVACY.md` now lists every service the app can contact.
- **Release Notes Come From This File:** A release stops before building if its changelog entry is missing or its tag doesn't match `package.json`.
- **`TRUST_PROXY` Is the Number of Your Proxies:** `TRUST_PROXY=1` keeps working behind one proxy. Behind several, set how many there are, or name the header that holds the visitor's address in the new `CLIENT_IP_HEADER`.

### Fixed
- **Both Desktop Editions Can Be Open Together:** They shared one lock by mistake, so starting the second only brought up the first. Update both editions to get this.
- **Listed in Windows "Installed Apps":** The installers wrote their entry under a wrong registry name, so Windows never showed Meno Charts there. The wrong entry is removed.
- **Uninstalling Removes the App Folder:** `uninstall.cmd` left the program files behind. It now removes exactly that folder, also when the Windows user name has letters like é or characters like `&`, and only stops programs that run from it. Your charts and settings in `%LOCALAPPDATA%` are still kept.
- **MT5 Ticks Stay Fast With Long Histories:** Each tick recounted all stored bars of its chart.
- **Late MT5 Ticks Keep Their Candle's Shape:** A tick for an earlier candle no longer replaces it with a single price.
- **A Wrong Bridge Token Is Named as the Problem:** With a long history, the Python bridge said it couldn't reach Meno Charts instead.
- **The Web Package Reads `.env`:** `.env.example` was included, but nothing read the `.env` made from it. `DEPLOY-WEB.md` now also shows the Nginx settings the per-visitor limit needs.
- **`scripts/check.js` Runs Every Test:** Six test files were missing from its list.

### Security
- **Request Limit Can't Be Bypassed:** On public servers behind a proxy, a visitor could send a made-up `X-Forwarded-For` address with each request to get around the per-visitor limit. Only the addresses added by your own proxies count now, and one IPv6 network counts as one visitor.

### Performance
- **Smaller Downloads on the Web:** Pages, scripts, and API answers are sent compressed (Brotli or gzip) to visitors who are not on the same computer.

## [1.6.3] - 2026-12-31

### Fixed
- **Open Windows No Longer Erase Each Other's Work:** Each window now saves only what it changed (`PATCH /api/v1/state`) instead of its whole copy of the state, so drawings, watchlists, settings, strategies, and workspaces changed in two tabs (or the desktop app and a browser) are all kept. Changes appear in other tabs right away, and in other windows when you return to them.
- **Live Prices Recover After an Outage:** Upstream streams keep retrying after a long disconnect instead of giving up after six attempts, replace connections that died silently (sleep, Wi-Fi change), and report their real status to pages opened during an outage. Charts switch to fast polling at once and fill missed bars when the stream returns.
- **Correct Higher-Timeframe MT5 Candles:** A timeframe built from a lower one (for example `1h` from `1m`) now streams the true open, high, low, and volume of all stored bars since it opened, instead of starting from the latest bar and adding its volume again on every tick.
- **Drawing Style Presets Keep Every Setting:** Opacity, fill, text color, font size, bold, and Fibonacci color mode, background, and level colors are saved and restored.
- **Changes Made Just Before Closing a Tab Are Saved:** Closing sends only the last changes, within the browser's limit for closing pages. Anything larger is kept in the browser and saved on the next start.

## [1.6.2] - 2026-12-21

### Added
- Dedicated `PRIVACY.md` documenting local-first storage, zero telemetry, external market-data calls, and SignPath Foundation code signing.

### Fixed
- Passed `--repo "${GITHUB_REPOSITORY}"` to `gh release create` in `.github/workflows/release.yml` so automated tag releases publish cleanly without a local `.git` checkout in the signing/publishing job, with SignPath Foundation attribution included on GitHub Releases.

## [1.6.1] - 2026-12-21

### Security
- **WebSocket Frame Hardening:** Enforced cumulative 64 KB cap across fragmented WebSocket continuation frames (`_fragBytes` → close `1009`), required RFC 6455 client frame masking (`close 1002`), and added per-IP WebSocket upgrade rate limiting (`429`) in Web Mode.
- **Loopback Enforcement on Local Execution Endpoints:** Restricted `/api/custom` writes/deletes, `/api/import/signal`, `/api/v1/bridge/start`, and `/api/v1/bridge/stop` strictly to loopback sockets (and required `MENO_BRIDGE_TOKEN` for non-loopback MT5 bar/tick ingestion).
- **Alert Webhook Secret Masking:** Masked `alert.webhook` inside custom webhook JSON payloads (`maskAlertSecrets`) so webhook URL tokens are never echoed back.
- **Desktop & CI Supply-Chain Hardening:** Gated WebView2 DevTools behind `MENO_DEVTOOLS=1`, escaped `%` in `uninstall.cmd` paths, and pinned all GitHub Actions in `.github/workflows/release.yml` (including `signpath/github-action-submit-signing-request`) to full 40-character commit SHAs.

### Performance & Reliability
- **Faster Reopen Caching (`ETag` / `304 Not Modified`) & Clean Close State Flush:** Added weak `ETag` + `If-None-Match` (`304`) validation to static assets, flushed pending frontend workspace/drawing state via `window.__menoFlushState()` before WebView2 window close, checkpointed SQLite WAL files (`PRAGMA wal_checkpoint(TRUNCATE)`) on shutdown, and updated installer cache cleanup to refresh `webview2-data` HTTP caches on upgrades while preserving user data.

## [1.6.0] - 2026-12-21

### Added
- **Native Standalone Windows Desktop Application (Embedded WebView2):** Upgraded `windows/MenoCharts.cs` from an external Edge `--app` launcher to a true standalone native Windows desktop application powered by embedded Microsoft Edge WebView2 (`1.0.4402.50`, SHA-256 verified at build time), featuring a Windows 11 dark title bar, Per-Monitor V2 HiDPI rendering, native Meno Charts window & taskbar icon, saved window size/position/maximized state, single-instance focus activation, automatic external-link handoff to the default browser, and clean shutdown on window close.
- **SignPath Foundation Code-Signing Pipeline:** Added `.github/workflows/release.yml` (GitHub-hosted `windows-latest` build + automated `--check` smoke tests + `signpath/github-action-submit-signing-request@v3` + GitHub Releases publishing) and `docs/CODE-SIGNING-SIGNPATH.md`.

## [1.5.2] - 2026-12-21

### Added
- **TradingView-Style Multi-Color Drawing Tools & Fibonacci Palette:** Upgraded Fib Retracement, Trend-Based Fib Extension, Fib Channel, Fib Fan, Fib Time Zones, Fib Circles/Arcs/Wedge, Gann Fan/Box/Square, Pitchforks, Regression Trend, Volume Profile POC, and default tool colors (yellow highlighter, cyan brush, teal rectangles, purple triangles, red flags/pins) with classic multi-color levels and translucent shaded zone bands.
- **Per-Level Fibonacci Color Customization & Presets:** Added 1-click **Multi / Single** color toggle to the floating Quick-Style Toolbar, plus **Classic Rainbow**, **Golden Zone**, **ICT / OTE**, and **Single Color** presets, shaded band toggle, and per-level color pickers in Drawing Settings.

### Fixed
- **Windows System Tray Exit Crash (`Object reference not set to an instance of an object`):** Fixed double-disposal `NullReferenceException` on `tray.Icon` / `ContextMenuStrip` when exiting Meno Charts or Meno Charts MT5 from the taskbar system tray dropdown.

## [1.5.1] - 2026-12-21

### Added
- Repository developer workflow standards: `CHANGELOG.md`, GitHub Pull Request template, bug/feature Issue templates, and Git branching + Conventional Commits documentation in `CONTRIBUTING.md`.
- Clean in-place installer upgrades (`v1.5.0` → `v1.5.1`): detects prior installed versions, gracefully shuts down running local backend `node.exe` processes before replacing `app/`, preserves user SQLite drawings/workspaces, refreshes Windows Shell & window-profile icon caches, and writes Windows Installed Apps (`DisplayVersion` + `uninstall.cmd`) registry metadata.

### Fixed
- **Windows Executable & Taskbar Icon:** Regenerated `windows/meno.ico` and `public/favicon.ico` (multi-size 16–256px) from the new Meno Charts mark so installers, launchers, shortcuts, and taskbar windows display the updated logo everywhere.
- **Zero 10-Second Chart Resets & In-Place Indicator Updates:** Background polls and rolling candle-cap updates now preserve scrolled-back viewports, manual vertical zoom (`autoScale: false`), and update indicator series in-place without tearing down sub-panes.
- **Live MT5 Bridge WebSocket Push & Automatic Timeframe Resampling:** Routed `MT5:*` symbols directly through `/api/v1/ws`, preserved stored broker venues across ticks/bars, resampled missing higher MT5 timeframes on-the-fly from stored lower-timeframe bars, injected active server port into downloaded `MenoChartsBridge.mq5`, and fixed an undefined `base_url` bug in `examples/mt5/meno_mt5_bridge.py`.
- **Drawing Persistence & Cross-Timeframe Accuracy (`5m` ↔ `1h`):** Fixed weekend/session gap step distortion, added linear extrapolation for far-offscreen anchors, prevented `hline`/`vline`/`hray` drop-offs, kept `AVWAP`/`volume-range`/`regression` anchored on containing higher-timeframe candles, saved `bars-pattern` time spacing, synced the floating Quick-Style Toolbar on item reloads, and persisted drawings immediately to SQLite plus `pagehide`/`beforeunload` flush.

## [1.5.0] - 2026-12-09

### Added
- **Switchable MetaTrader 5 (MT5) Live Bridge:** Dual data-engine switcher allowing instant switching between API feeds and live MT5 terminal quotes, historical candles, and paper/demo execution via `MenoChartsBridge.mq5` (zero-Python MQL5 Expert Advisor) and a 1-click Python bridge controller.
- **Dual Windows Distribution Editions:** Separate standalone installers and portable bundles for **Standard Edition** and **MT5 Bridge Edition**, plus a Web Deployment bundle.
- **Upgraded Drawing Tools & Quick-Style Toolbar:** 16-color drawing swatches, stroke/fill opacity controls, custom text labels, and live Quick-Style customization across 75+ drawing tools.
- **Open-Source Release & Brand Identity:** Added MIT `LICENSE`, third-party `NOTICE`, custom Meno Charts branding across desktop and web builds, and interactive chart watermark links to the GitHub repository, YouTube channel, and Meno Pixels Studio.

### Changed
- **Chart Stability & Indicator Limit:** Resolved 10-second viewport reset interruptions while drawing and expanded simultaneous active indicators up to 10.
- **Continuous Integration:** Updated `.github/workflows/ci.yml` test matrix to Node.js 22 and 24 across Linux, Windows, and macOS.

### Fixed
- Stabilized offline spot-gold provider tests by stubbing `globalThis.WebSocket` when running in isolated CI environments.

[Unreleased]: https://github.com/menogt/MenoCharts/compare/v1.6.4...HEAD
[1.6.4]: https://github.com/menogt/MenoCharts/compare/v1.6.3...v1.6.4
[1.6.3]: https://github.com/menogt/MenoCharts/compare/v1.6.2...v1.6.3
[1.6.2]: https://github.com/menogt/MenoCharts/compare/v1.6.1...v1.6.2
[1.6.1]: https://github.com/menogt/MenoCharts/compare/v1.6.0...v1.6.1
[1.6.0]: https://github.com/menogt/MenoCharts/compare/v1.5.2...v1.6.0
[1.5.2]: https://github.com/menogt/MenoCharts/compare/v1.5.1...v1.5.2
[1.5.1]: https://github.com/menogt/MenoCharts/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/menogt/MenoCharts/releases/tag/v1.5.0
