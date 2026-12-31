// The parts of a release that used to go wrong quietly: notes, version numbers, and the two editions'
// names, locks and registry entries.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { changelogEntry, releaseNotes } from "../scripts/release-notes.mjs";
import { generateInstallerCs, generateLauncherCs, uninstallScript, webStarter } from "../scripts/build-releases.mjs";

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

test("the web package reads .env, and the real environment wins", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meno-web-start-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');
  fs.writeFileSync(path.join(dir, "start-web.js"), webStarter("1.2.3"));
  fs.writeFileSync(path.join(dir, "server.js"), "export const start = async (port) => { console.log(JSON.stringify([port, process.env.TRUST_PROXY, process.env.HOST, process.env.MENO_WEB_MODE])); return { port }; };");
  const run = (env = {}) => {
    const { TRUST_PROXY, HOST, PORT, MENO_WEB_MODE, ...rest } = process.env;
    const r = spawnSync(process.execPath, ["start-web.js"], { cwd: dir, encoding: "utf8", env: { ...rest, ...env } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.split("\n");
  };
  assert.deepEqual(run().slice(0, 2), ['[3000,null,"0.0.0.0","1"]', "Meno Charts Standard Web Edition (1.2.3) listening on 0.0.0.0:3000"]);
  fs.writeFileSync(path.join(dir, ".env"), "TRUST_PROXY=1\nPORT=3100\nHOST=127.0.0.1\n");
  assert.equal(run()[0], '[3100,"1","127.0.0.1","1"]');
  assert.equal(run({ PORT: "3200" })[0], '[3200,"1","127.0.0.1","1"]');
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
    const script = uninstallScript(e);
    assert.ok(cs.includes(`File.WriteAllText(uninstPath, ${JSON.stringify(script)});`));
    assert.match(script, /^[\x20-\x7e\r\n]+$/, "cmd reads anything else differently on each PC");
    assert.ok(cs.includes(String.raw`"cmd.exe /c \"\"" + uninstPath + "\"\""`), "quotes that survive any path");
  }
});

// Runs the real script on made-up user folders. The names it removes are not the app's own.
test("uninstalling removes exactly the app's folder, whatever the user is called", { skip: process.platform !== "win32" && "Windows only" }, async (t) => {
  const app = { appTitle: "Meno Test App", installFolder: "Meno Test App", exeName: "Meno Test App.exe", uninstallKey: "MenoTestAppThatDoesNotExist" };
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "meno-uninstall-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const cmd = path.join(process.env.SystemRoot, "System32", "cmd.exe"), ping = path.join(process.env.SystemRoot, "System32", "PING.EXE");
  const install = (user, folder = app.installFolder) => {
    const home = path.join(base, user), dir = path.join(home, "AppData", "Local", "Programs", folder);
    const links = [path.join(home, "Desktop"), path.join(home, "AppData", "Roaming", "Microsoft", "Windows", "Start Menu", "Programs")];
    for (const d of [path.join(dir, "node_modules", "x"), path.join(home, "Temp"), ...links]) fs.mkdirSync(d, { recursive: true });
    for (const d of links) fs.writeFileSync(path.join(d, app.appTitle + ".lnk"), "");
    fs.writeFileSync(path.join(dir, app.exeName), "");
    fs.writeFileSync(path.join(dir, "uninstall.cmd"), uninstallScript(app));
    fs.writeFileSync(path.join(home, "keep.txt"), "mine");
    return { home, dir, links: links.map((d) => path.join(d, app.appTitle + ".lnk")) };
  };
  // Both ways it is started: from Installed apps, and by a double click.
  const run = ({ home, dir }) => new Promise((done) => execFile(cmd, [`/c ""${path.join(dir, "uninstall.cmd")}""`], {
    windowsVerbatimArguments: true, cwd: dir, timeout: 60_000,
    env: { ...process.env, USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local"), TEMP: path.join(home, "Temp") },
  }, (error, stdout) => done({ code: error?.code ?? 0, stdout })));

  const neighbours = ["Tom", "R"].map((user) => install(user));
  const users = ["Tom Smith", "Tom & Anna", "R&D^x", "50%", "O'Neil (Work)", "José", "Анна", "wow! 100%"].map((user) => install(user));
  // A server that is still running from the folder, and a program next to it that isn't ours.
  fs.copyFileSync(ping, path.join(users[1].dir, "node.exe"));
  const own = spawn(path.join(users[1].dir, "node.exe"), ["-n", "90", "127.0.0.1"], { stdio: "ignore" });
  const other = spawn(ping, ["-n", "90", "127.0.0.1"], { stdio: "ignore" });
  t.after(() => { own.kill(); other.kill(); });
  const stopped = new Promise((r) => own.on("exit", r));
  for (let i = 0; i < users.length; i += 4) await Promise.all(users.slice(i, i + 4).map(run));
  await stopped;
  assert.equal(other.exitCode, null, "other programs keep running");
  for (const u of users) {
    assert.ok(!fs.existsSync(u.dir), `${u.dir} is removed`);
    assert.ok(fs.existsSync(path.join(u.home, "keep.txt")) && fs.existsSync(path.dirname(u.dir)), `only that: ${u.home}`);
    for (const l of u.links) assert.ok(!fs.existsSync(l), l);
  }
  for (const u of neighbours) for (const f of [path.join(u.dir, app.exeName), ...u.links]) assert.ok(fs.existsSync(f), `${f} belongs to someone else`);

  const moved = install("moved", "Documents"), empty = install("empty");
  fs.rmSync(path.join(empty.dir, app.exeName));
  for (const u of [moved, empty]) {
    const r = await run(u);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /only works in the folder/);
    assert.ok(fs.existsSync(path.join(u.dir, "uninstall.cmd")) && u.links.every((l) => fs.existsSync(l)), "nothing is touched from another folder");
  }
});
