// The parts of a release that used to go wrong quietly: notes, version numbers, and the two editions'
// names, locks and registry entries.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { changelogEntry, releaseNotes } from "../scripts/release-notes.mjs";
import { generateInstallerCs, generateLauncherCs } from "../scripts/build-releases.mjs";

const root = path.join(import.meta.dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const pkg = JSON.parse(read("package.json"));
const sample = `# Changelog\r\n\r\n## [Unreleased]\r\n\r\n## [1.10.0] - 2027-01-01\r\n\r\n### Added\r\n- **New:** \`$x\` & "quotes" 100% \\n.\r\n\r\n## [1.1.0] - 2026-01-01\n\n### Fixed\n- Old.\n\n[Unreleased]: https://x/compare/v1.10.0...HEAD\n[1.10.0]: https://x/compare/v1.1.0...v1.10.0\n`;

test("release notes are the version's changelog entry", () => {
  assert.equal(changelogEntry(sample, "1.10.0"), "### Added\n- **New:** `$x` & \"quotes\" 100% \\n.");
  assert.equal(changelogEntry(sample, "1.1.0"), "### Fixed\n- Old.", "the link list isn't part of the last entry");
  const notes = releaseNotes(sample, "1.10.0", "v1.10.0");
  assert.match(notes, /^Meno Charts v1\.10\.0 /);
  assert.ok(notes.includes("**All changes:** https://x/compare/v1.1.0...v1.10.0"));
  assert.ok(notes.includes("### Code Signing"));
  assert.ok(!notes.includes("Old."));
});

test("a release stops when its entry is missing or empty, or the tag is for another version", () => {
  assert.throws(() => changelogEntry(sample, "1.1"), /no entry for 1\.1\./);
  assert.throws(() => changelogEntry(sample, "1.2.0"), /no entry/);
  assert.throws(() => changelogEntry("## [2.0.0] - 2027-01-01\n\n### Fixed\n\n## [1.0.0]\n- x", "2.0.0"), /empty/);
  assert.throws(() => releaseNotes(sample, "1.10.0", "v1.1.0"), /doesn't match/);
});

test("the version in package.json has a changelog entry with a date and a link", () => {
  const changelog = read("CHANGELOG.md");
  assert.ok(releaseNotes(changelog, pkg.version).includes("**All changes:** "));
  assert.match(changelog, new RegExp(`^## \\[${pkg.version.replaceAll(".", "\\.")}\\] - \\d{4}-\\d\\d-\\d\\d\\r?$`, "m"));
  assert.ok(changelog.includes(`/compare/v${pkg.version}...HEAD`), "[Unreleased] starts at this version");
});

test("the guides don't name a version that goes out of date", () => {
  for (const file of ["README.md", "docs/FULL-DOCUMENTATION.md", "docs/CODE-SIGNING-SIGNPATH.md", "scripts/build-releases.mjs"])
    assert.deepEqual(read(file).match(/(?:Meno ?Charts[\w-]*[ -]v?|Highlights \(v|tag -a v|\(`v)\d+\.\d+\.\d+/g), null, file);
});

test("npm test and scripts/check.js run every test file", () => {
  const files = fs.readdirSync(path.join(root, "test")).filter((f) => f.endsWith(".test.js") && f !== "live.test.js").map((f) => `test/${f}`).sort();
  assert.deepEqual(pkg.scripts.test.split(" ").filter((s) => s.startsWith("test/")).sort(), files);
  assert.match(read("scripts/check.js"), /readdirSync/);
});

const editions = [
  { appTitle: "Meno Charts", installFolder: "Meno Charts", dataFolder: "Meno Charts", exeName: "Meno Charts.exe", mutexName: "MenoChartsDesktop", uninstallKey: "MenoChartsDesktop", defaultPort: 3777, version: "9.8.7" },
  { appTitle: "Meno Charts MT5", installFolder: "Meno Charts MT5", dataFolder: "Meno Charts MT5", exeName: "Meno Charts MT5.exe", mutexName: "MenoChartsMT5Desktop", uninstallKey: "MenoChartsMT5Desktop", defaultPort: 3778, version: "9.8.7" },
];

test("each edition has its own lock, data folder and port, so both can be open", () => {
  const seen = editions.map((e) => {
    const cs = generateLauncherCs(e);
    const locks = [...cs.matchAll(/@"(Local\\[^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(locks, [`Local\\${e.mutexName}-Check`, `Local\\${e.mutexName}`, `Local\\${e.mutexName}-Reopen`]);
    assert.ok(cs.includes(`"${e.dataFolder}");`) && cs.includes(`["PORT"] = "${e.defaultPort}"`) && cs.includes(`Title = "${e.appTitle}"`));
    assert.ok(cs.includes('AssemblyFileVersion("9.8.7.0")'));
    return locks;
  });
  assert.equal(new Set(seen.flat()).size, 6);
});

test("installers register where Windows looks, and clean up the entry older versions left", () => {
  for (const e of editions) {
    const cs = generateInstallerCs(e);
    assert.ok(cs.includes('CreateSubKey(@"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\" + UninstallKey)'));
    assert.ok(cs.includes('DeleteSubKeyTree("SoftwareMicrosoftWindowsCurrentVersionUninstall" + UninstallKey, false)'));
    assert.ok(cs.includes(`UninstallKey = "${e.uninstallKey}"`));
    const remove = cs.split("\n").find((l) => l.includes("rmdir /s /q"));
    assert.ok(remove.includes('rmdir /s /q \\"" + EscapeCmdPath(targetDir) + "\\"\\"'), remove);
  }
});
