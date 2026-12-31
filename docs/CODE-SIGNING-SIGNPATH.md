# Free Windows Code Signing with SignPath Foundation

**Meno Charts** is MIT-licensed open-source software, which qualifies for **free EV Windows code signing** through the [SignPath Foundation](https://signpath.org/apply) to remove Windows Defender SmartScreen warnings ("Windows protected your PC").

A SignPath-ready GitHub Actions workflow is already configured at [`.github/workflows/release.yml`](../.github/workflows/release.yml).

---

## Step 1: Verify Open-Source Eligibility

Before applying, make sure your public GitHub repository meets SignPath Foundation's requirements:

- **OSI-approved license:** MIT (`LICENSE` is in the repository root).
- **Public, active repository:** `https://github.com/menogt/MenoCharts`.
- **Reproducible GitHub-hosted builds:** All release artifacts are built cleanly on GitHub's hosted `windows-latest` runner inside `.github/workflows/release.yml` (never on a self-hosted runner).
- **Code Signing Policy statement in `README.md`:** SignPath Foundation asks projects to disclose their code-signing policy publicly (e.g., *"Free code signing provided by SignPath.io, certificate by SignPath Foundation"*).

---

## Step 2: Apply to SignPath Foundation

1. Visit **<https://signpath.org/apply>** and submit the OSS application form for `https://github.com/menogt/MenoCharts`.
2. Fill in:
   - **Project name:** `Meno Charts`
   - **License:** `MIT`
   - **Repository:** `https://github.com/menogt/MenoCharts`
   - **Build system:** `GitHub Actions (windows-latest)`
   - **Signers / Approvers:** Your GitHub handle (`menogt`) and any trusted maintainers.
3. Wait for approval email from SignPath Foundation (typically a few days to ~2 weeks).

---

## Step 3: Configure SignPath Dashboard & GitHub App

Once approved:

1. Sign in to **<https://app.signpath.io>** and open your **Organization**.
2. Copy your **Organization ID** (GUID).
3. Install the **SignPath GitHub App** on `menogt/MenoCharts` so SignPath can verify GitHub Actions build provenance.
4. Create a **Project** with slug: `menocharts`.
5. Configure an **Artifact Configuration** matching Windows PE / `.exe` installers (`MenoCharts-Standard-Setup-*-x64.exe` and `MenoCharts-MT5-Setup-*-x64.exe`).
6. Create a **Signing Policy** with slug: `release-signing`:
   - Certificate: **SignPath Foundation Open Source**
   - Build system: **GitHub Actions** (`menogt/MenoCharts`)
   - Allowed branches/tags: `refs/tags/v*` (or protected `main`)
   - Approvers: require approval from `menogt` (recommended for production EV signing)
7. Create a **CI User** (or API Token) with permission to submit signing requests for `release-signing`, and copy the generated API token.

---

## Step 4: Add GitHub Secrets & Variables

In GitHub → **menogt/MenoCharts → Settings → Secrets and variables → Actions**:

1. Under **Secrets → New repository secret**:
   - `SIGNPATH_API_TOKEN` = *(your SignPath API token)*
2. Under **Variables → New repository variable**:
   - `SIGNPATH_ORGANIZATION_ID` = *(your SignPath Organization ID GUID)*
   - *(Optional)* `SIGNPATH_PROJECT_SLUG` = `menocharts`
   - *(Optional)* `SIGNPATH_POLICY_SLUG` = `release-signing`

---

## Step 5: Publish a Signed Release

Set the new version in `package.json`, describe it in `CHANGELOG.md` under `## [X.Y.Z] - YYYY-MM-DD` (that entry becomes the release notes), then push a version tag:

```bash
git tag -a vX.Y.Z -m "Release vX.Y.Z"
git push origin vX.Y.Z
```

GitHub Actions will automatically:
1. Write the release notes from the changelog entry. A missing entry, or a tag that doesn't match `package.json`, stops the release here.
2. Run `npm test` and build the native WebView2 installers on `windows-latest`.
3. Run `--check` smoke tests on both `Meno Charts.exe` and `Meno Charts MT5.exe`, then install, open and uninstall both editions.
4. Submit both `.exe` installers to **SignPath Foundation** for EV Authenticode signing.
5. Publish the signed installers, portable ZIPs, web bundle, and `SHA256SUMS.txt` to GitHub Releases.
