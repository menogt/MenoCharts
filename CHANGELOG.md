# Changelog

All notable changes to **Meno Charts** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Repository developer workflow standards: `CHANGELOG.md`, GitHub Pull Request template, bug/feature Issue templates, and Git branching + Conventional Commits documentation in `CONTRIBUTING.md`.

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

[Unreleased]: https://github.com/menogt/MenoCharts/compare/v1.5.0...HEAD
[1.5.0]: https://github.com/menogt/MenoCharts/releases/tag/v1.5.0
