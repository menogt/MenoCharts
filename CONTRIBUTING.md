# Contributing to Meno Charts

Thank you for helping improve **Meno Charts**!

## Development Setup

Meno Charts has **zero external npm dependencies** and runs on **Node.js >= 22.5**:

```bash
git clone https://github.com/menogt/MenoCharts.git
cd MenoCharts
npm test
npm start
```

## Pull Request Guidelines

1. **Zero external runtime dependencies:** Keep core server/client packages dependency-free (`package.json` stays clean).
2. **Pass all tests:** Run `npm test` and include unit or HTTP tests for any new endpoints, indicators, or drawing tools.
3. **Preserve open-source notices & safety:** Keep `LICENSE` and `NOTICE` intact, never commit `.env` or API keys, and maintain Web Mode (`MENO_WEB_MODE=1`) security boundaries.
4. **Stay brand-clean:** Follow Meno Charts naming and design conventions across UI copy and docs.
