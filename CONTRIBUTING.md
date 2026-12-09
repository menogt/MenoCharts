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

## Git Branching & Pull Request Workflow

All changes follow a clean branch-and-PR workflow rather than committing ad-hoc work directly to `main`:

1. **Create a descriptive branch from `main`:**
   ```bash
   git checkout main
   git pull --ff-only origin main
   git checkout -b feat/your-feature-name
   ```
   Use prefixes matching the change type: `feat/...`, `fix/...`, `docs/...`, `refactor/...`, `test/...`, `ci/...`, or `chore/...`.
2. **Verify locally before committing:**
   Run `npm test` and ensure all tests pass with zero skipped assertions.
3. **Commit using Conventional Commits** (see table below).
4. **Push branch and open a Pull Request** targeting `main` using `.github/PULL_REQUEST_TEMPLATE.md`.
5. **Wait for CI (`ci.yml`)** to pass on Linux, Windows, and macOS (Node.js 22 & 24).
6. **Squash-merge into `main`** and delete the temporary feature branch once merged.

## Conventional Commits

Format commit titles and PR titles as `<type>(<scope>): <imperative summary>` (e.g., `feat(mt5): add tick-level symbol alias mapping`):

| Prefix | Purpose |
| --- | --- |
| `feat:` | New user-facing feature, indicator, or drawing tool |
| `fix:` | Bug fix or stability patch |
| `docs:` | Documentation, changelog, or template updates |
| `refactor:` | Internal code restructuring with no behavior change |
| `test:` | Adding or fixing automated unit/HTTP tests |
| `ci:` | GitHub Actions workflow or build pipeline changes |
| `chore:` | Repo maintenance, tooling, or release prep |

## Release Tagging

Releases follow [Semantic Versioning](https://semver.org/) (`vMAJOR.MINOR.PATCH`):

1. Update `package.json` version and move `[Unreleased]` entries in `CHANGELOG.md` under `[X.Y.Z] - YYYY-MM-DD`.
2. Merge via PR into `main`.
3. Create and push an annotated tag (`git tag -a vX.Y.Z -m "Release vX.Y.Z" && git push origin vX.Y.Z`).
4. Attach built installers/bundles (`.exe`, `.zip`) and release notes to the GitHub Release.

## Pull Request Guidelines

1. **Zero external runtime dependencies:** Keep core server/client packages dependency-free (`package.json` stays clean).
2. **Pass all tests:** Run `npm test` and include unit or HTTP tests for any new endpoints, indicators, or drawing tools.
3. **Preserve open-source notices & safety:** Keep `LICENSE` and `NOTICE` intact, never commit `.env` or API keys, and maintain Web Mode (`MENO_WEB_MODE=1`) security boundaries.
4. **Stay brand-clean:** Follow Meno Charts naming and design conventions across UI copy and docs.
