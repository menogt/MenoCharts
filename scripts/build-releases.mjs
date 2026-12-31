#!/usr/bin/env node
// Builds all distribution packages of the version in package.json, here called X:
//   Software 1 — Standard Edition (API feeds default, switchable to MT5 Bridge):
//     - dist/MenoCharts-Standard-Desktop-X-x64/
//     - dist/MenoCharts-Standard-Portable-X-x64.zip
//     - dist/MenoCharts-Standard-Setup-X-x64.exe
//     - dist/MenoCharts-Standard-Web-X.zip
//   Software 2 — MT5 Bridge Edition (MT5 Bridge default, bundled MQL5 EA + Python bridge):
//     - dist/MenoCharts-MT5-Desktop-X-x64/
//     - dist/MenoCharts-MT5-Portable-X-x64.zip
//     - dist/MenoCharts-MT5-Setup-X-x64.exe

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const VERSION = pkg.version;
const DIST = path.join(ROOT, "dist");
const CSC = path.join(process.env.WINDIR || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
const ICON_PATH = path.join(ROOT, "windows", "meno.ico");

const WEBVIEW2_VERSION = "1.0.4402.50";
const WEBVIEW2_SHA256 = "CE932A5FC2E49A050839434EEC3D31F8FF0B7CB8E2FFCC79CB541B256F4B1F2B";
const WEBVIEW2_URL = `https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/${WEBVIEW2_VERSION}/microsoft.web.webview2.${WEBVIEW2_VERSION}.nupkg`;
const WEBVIEW2_CACHE = path.join(ROOT, ".cache", "webview2", WEBVIEW2_VERSION);

function ensureWebView2() {
  const required = [
    "Microsoft.Web.WebView2.Core.dll",
    "Microsoft.Web.WebView2.WinForms.dll",
    "WebView2Loader.dll",
    "WEBVIEW2-LICENSE.txt",
  ];
  if (required.every((f) => fs.existsSync(path.join(WEBVIEW2_CACHE, f)))) {
    return WEBVIEW2_CACHE;
  }
  fs.mkdirSync(WEBVIEW2_CACHE, { recursive: true });
  const nupkgPath = path.join(WEBVIEW2_CACHE, `webview2-${WEBVIEW2_VERSION}.nupkg`);
  console.log(`Downloading Microsoft.Web.WebView2 ${WEBVIEW2_VERSION} from NuGet...`);
  execFileSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      // Drawing a progress bar slows this download down many times over.
      `$ProgressPreference = 'SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri '${WEBVIEW2_URL}' -OutFile '${nupkgPath.replace(/'/g, "''")}' -TimeoutSec 120`,
    ],
    { stdio: "inherit" },
  );
  const actualHash = crypto.createHash("sha256").update(fs.readFileSync(nupkgPath)).digest("hex").toUpperCase();
  if (actualHash !== WEBVIEW2_SHA256) {
    fs.rmSync(nupkgPath, { force: true });
    throw new Error(`WebView2 NuGet SHA-256 mismatch: expected ${WEBVIEW2_SHA256}, got ${actualHash}`);
  }
  const extractCmd = [
    "Add-Type -AssemblyName System.IO.Compression.FileSystem;",
    `$arc = [System.IO.Compression.ZipFile]::OpenRead('${nupkgPath.replace(/'/g, "''")}');`,
    `$dst = '${WEBVIEW2_CACHE.replace(/'/g, "''")}';`,
    "$map = @{",
    "  'lib/net462/Microsoft.Web.WebView2.Core.dll' = 'Microsoft.Web.WebView2.Core.dll';",
    "  'lib/net462/Microsoft.Web.WebView2.WinForms.dll' = 'Microsoft.Web.WebView2.WinForms.dll';",
    "  'runtimes/win-x64/native/WebView2Loader.dll' = 'WebView2Loader.dll';",
    "  'LICENSE.txt' = 'WEBVIEW2-LICENSE.txt'",
    "};",
    "foreach ($k in $map.Keys) {",
    "  $entry = $arc.GetEntry($k);",
    "  if (-not $entry) { throw ('Missing entry in WebView2 package: ' + $k) }",
    "  [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $dst $map[$k]), $true);",
    "}",
    "$arc.Dispose();",
  ].join(" ");
  execFileSync("powershell", ["-NoProfile", "-Command", extractCmd], { stdio: "inherit" });
  fs.rmSync(nupkgPath, { force: true });
  return WEBVIEW2_CACHE;
}

const APP_EXE_CONFIG = `<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <startup>
    <supportedRuntime version="v4.0" sku=".NETFramework,Version=v4.6.2" />
  </startup>
  <System.Windows.Forms.ApplicationConfigurationSection>
    <add key="DpiAwareness" value="PerMonitorV2" />
  </System.Windows.Forms.ApplicationConfigurationSection>
</configuration>
`;

function copyRecursive(src, dest) {
  fs.cpSync(src, dest, { recursive: true, force: true });
}

function zipDir(srcDir, zipPath) {
  fs.rmSync(zipPath, { force: true });
  execFileSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      `Compress-Archive -Path '${srcDir.replace(/'/g, "''")}\\*' -DestinationPath '${zipPath.replace(/'/g, "''")}' -CompressionLevel Optimal -Force`,
    ],
    { stdio: "inherit" },
  );
}

function findNodeBinary() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || "", "Programs", "Meno Charts", "node.exe"),
    process.execPath,
  ];
  return candidates.find((p) => p && fs.existsSync(p));
}

function findNodeLicense() {
  const local = path.join(process.env.LOCALAPPDATA || "", "Programs", "Meno Charts", "NODE-LICENSE.txt");
  if (fs.existsSync(local)) return fs.readFileSync(local, "utf8");
  return `Node.js runtime bundled under the MIT License (https://github.com/nodejs/node/blob/main/LICENSE).\n`;
}

function copyCoreTree(targetAppDir, { includeCustom = true } = {}) {
  for (const item of ["public", "lib", "engine", "server.js", "package.json", "LICENSE", "NOTICE", "README.md"]) {
    const s = path.join(ROOT, item);
    if (fs.existsSync(s)) copyRecursive(s, path.join(targetAppDir, item));
  }
  if (includeCustom) {
    const customDir = path.join(targetAppDir, "custom");
    fs.mkdirSync(customDir, { recursive: true });
    const sample = path.join(ROOT, "custom", "ema-ribbon-squeeze.js");
    if (fs.existsSync(sample)) {
      fs.copyFileSync(sample, path.join(customDir, "ema-ribbon-squeeze.js"));
    }
  }
}

function patchEditionModule(targetAppDir, { buildEdition, defaultFeedMode, editionLabel }) {
  const eng = `export const BUILD_EDITION = ${JSON.stringify(buildEdition)};
export const SEALED_DEMO = false;
export const DEFAULT_FEED_MODE = ${JSON.stringify(defaultFeedMode)};
export const EDITION_LABEL = ${JSON.stringify(editionLabel)};
export const MAX_INDICATORS_FULL = 10;
export const DEMO_LIMITS = Object.freeze({
  maxPanes: 2,
  maxIndicators: 3,
  maxBars: 1500,
  maxWsSubs: 4,
  maxWsPerIp: 2,
  allowCsvExport: false,
  allowServerBacktest: false,
});
`;
  fs.writeFileSync(path.join(targetAppDir, "engine", "build-edition.js"), eng, "utf8");

  const pub = `export const EDITION = ${JSON.stringify(buildEdition)};
export const DEMO_LOCKED = false;
export const DEFAULT_FEED_MODE = ${JSON.stringify(defaultFeedMode)};
export const EDITION_LABEL = ${JSON.stringify(editionLabel)};
export const MAX_INDICATORS_FULL = 10;
export const DEMO_LIMITS = Object.freeze({
  maxPanes: 2,
  maxIndicators: 3,
  maxBars: 1500,
  allowCsvExport: false,
  allowServerBacktest: false,
});
`;
  fs.writeFileSync(path.join(targetAppDir, "public", "js", "edition.js"), pub, "utf8");
}

export function generateLauncherCs({ appTitle, dataFolder, mutexName, version, defaultPort }) {
  let cs = fs.readFileSync(path.join(ROOT, "windows", "MenoCharts.cs"), "utf8");
  // A pattern that no longer matches would quietly ship one edition with the other's name, folder or lock.
  const put = (pattern, text) => {
    if (!pattern.test(cs)) throw new Error(`windows/MenoCharts.cs has nothing matching ${pattern}`);
    cs = cs.replace(pattern, () => text);
  };
  put(/\[assembly: AssemblyTitle\(".*?"\)\]/, `[assembly: AssemblyTitle(${JSON.stringify(appTitle)})]`);
  put(/\[assembly: AssemblyProduct\(".*?"\)\]/, `[assembly: AssemblyProduct(${JSON.stringify(appTitle)})]`);
  put(/\[assembly: AssemblyCompany\(".*?"\)\]/, `[assembly: AssemblyCompany("Meno Pixels")]`);
  put(/\[assembly: AssemblyVersion\(".*?"\)\]/, `[assembly: AssemblyVersion("${version}.0")]\n[assembly: AssemblyFileVersion("${version}.0")]`);
  put(/internal const string Title = ".*?";/, `internal const string Title = ${JSON.stringify(appTitle)};`);
  put(/"Meno Charts"\);/, `${JSON.stringify(dataFolder)});`);
  put(/@"Local\\MenoChartsDesktop-Check"/, `@"Local\\${mutexName}-Check"`);
  put(/@"Local\\MenoChartsDesktop-Reopen"/, `@"Local\\${mutexName}-Reopen"`);
  put(/@"Local\\MenoChartsDesktop"/, `@"Local\\${mutexName}"`);
  put(/start\.EnvironmentVariables\["PORT"\] = "3777";/, `start.EnvironmentVariables["PORT"] = ${JSON.stringify(String(defaultPort))};`);
  return cs;
}

// The uninstaller holds no paths: a batch file can't carry every folder name safely. It works on the folder it
// is in, and only if that is really the app's. Its last line keeps working after the file itself is deleted.
export function uninstallScript({ appTitle, installFolder, exeName, uninstallKey }) {
  // Stop what runs from this folder (and the MT5 bridge script in it), then remove the shortcuts. Plain .NET
  // calls, because loading PowerShell's modules can take many seconds.
  const work = "$d = $env:MENO_DIR + '\\'; " +
    "foreach ($p in ([wmisearcher]'SELECT ProcessId, Name, ExecutablePath, CommandLine FROM Win32_Process').Get()) { " +
    "if (([string]$p.ExecutablePath).StartsWith($d, 'OrdinalIgnoreCase') -or " +
    "(([string]$p.Name) -like 'python*' -and ([string]$p.CommandLine).IndexOf($d, [StringComparison]::OrdinalIgnoreCase) -ge 0)) " +
    "{ try { [Diagnostics.Process]::GetProcessById($p.ProcessId).Kill() } catch { } } } " +
    "foreach ($f in 'Programs', 'DesktopDirectory') " +
    `{ try { [IO.File]::Delete([IO.Path]::Combine([Environment]::GetFolderPath($f), '${appTitle}.lnk')) } catch { } }`;
  return [
    "@echo off",
    'set "MENO_DIR=%~dp0"',
    'set "MENO_DIR=%MENO_DIR:~0,-1%"',
    'for %%I in ("%MENO_DIR%") do if /i not "%%~nxI"=="' + installFolder + '" goto wrong',
    `if not exist "%MENO_DIR%\\${exeName}" goto wrong`,
    // Not after a setlocal: that would bring the old folder back at the end, and a folder in use can't be removed.
    'cd /d "%TEMP%"',
    `powershell -NoProfile -NonInteractive -Command "${work}" >nul 2>&1`,
    `reg delete "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${uninstallKey}" /f >nul 2>&1`,
    '(goto) 2>nul & for /L %%I in (1,1,20) do @if exist "%MENO_DIR%\\" (rmdir /s /q "%MENO_DIR%" 2>nul & if exist "%MENO_DIR%\\" ping -n 2 127.0.0.1 >nul)',
    ":wrong",
    `echo This only works in the folder where ${appTitle} is installed.`,
    "exit /b 1",
    "",
  ].join("\r\n");
}

export function generateInstallerCs({ appTitle, installFolder, dataFolder, uninstallKey, defaultPort, exeName, version }) {
  return `using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle(${JSON.stringify(appTitle + " Setup")})]
[assembly: AssemblyProduct(${JSON.stringify(appTitle)})]
[assembly: AssemblyCompany("Meno Pixels")]
[assembly: AssemblyVersion("${version}.0")]
[assembly: AssemblyFileVersion("${version}.0")]

internal static class SetupProgram
{
    private const string NewVersion = ${JSON.stringify(version)};
    private const string AppTitle = ${JSON.stringify(appTitle)};
    private const string DataFolder = ${JSON.stringify(dataFolder)};
    private const string UninstallKey = ${JSON.stringify(uninstallKey)};
    private const int DefaultPort = ${Number(defaultPort) || 3777};

    [DllImport("shell32.dll")]
    private static extern void SHChangeNotify(uint wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);

    internal static string ReadInstalledVersion(string targetDir)
    {
        try
        {
            string vf = Path.Combine(targetDir, "version.txt");
            if (File.Exists(vf)) return File.ReadAllText(vf).Trim();
            string pkg = Path.Combine(targetDir, "app", "package.json");
            if (File.Exists(pkg))
            {
                string txt = File.ReadAllText(pkg);
                var m = System.Text.RegularExpressions.Regex.Match(txt, @"""version""\\s*:\\s*""([^""]+)""");
                if (m.Success) return m.Groups[1].Value;
            }
        }
        catch { }
        return null;
    }

    [STAThread]
    private static int Main(string[] args)
    {
        bool silent = false;
        foreach (string a in args)
        {
            if (a.Equals("/S", StringComparison.OrdinalIgnoreCase) || a.Equals("--silent", StringComparison.OrdinalIgnoreCase))
                silent = true;
        }
        string targetDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Programs",
            ${JSON.stringify(installFolder)}
        );
        if (silent)
        {
            try { InstallTo(targetDir, null); return 0; }
            catch (Exception ex) { Console.Error.WriteLine(ex.Message); return 1; }
        }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new SetupForm(targetDir));
        return 0;
    }

    internal static void InstallTo(string targetDir, Action<string> report)
    {
        if (report != null) report("Stopping running instances of " + AppTitle + "...");
        ShutdownRunningServer(DefaultPort);
        KillByExeName(${JSON.stringify(path.basename(exeName, ".exe"))});
        KillNodeInsideDir(targetDir);
        Thread.Sleep(350);

        string tmpZip = Path.Combine(Path.GetTempPath(), "meno-setup-" + Guid.NewGuid().ToString("N") + ".zip");
        try
        {
            if (report != null) report("Unpacking v" + NewVersion + " files...");
            using (Stream res = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
            {
                if (res == null) throw new InvalidOperationException("Embedded installer payload missing.");
                using (FileStream fs = File.Create(tmpZip)) res.CopyTo(fs);
            }

            // Remove old app/ folder so renamed/removed source files never linger on upgrades.
            // User data lives separately in %LOCALAPPDATA%\\<DataFolder>\\data and is never touched.
            string oldAppDir = Path.Combine(targetDir, "app");
            if (Directory.Exists(oldAppDir))
            {
                try { Directory.Delete(oldAppDir, true); } catch { }
            }

            Directory.CreateDirectory(targetDir);
            using (ZipArchive arc = ZipFile.OpenRead(tmpZip))
            {
                string rootFull = Path.GetFullPath(targetDir) + Path.DirectorySeparatorChar;
                foreach (ZipArchiveEntry entry in arc.Entries)
                {
                    if (String.IsNullOrEmpty(entry.Name)) continue;
                    string dest = Path.GetFullPath(Path.Combine(targetDir, entry.FullName));
                    if (!dest.StartsWith(rootFull, StringComparison.OrdinalIgnoreCase)) continue;
                    Directory.CreateDirectory(Path.GetDirectoryName(dest));
                    entry.ExtractToFile(dest, true);
                }
            }

            File.WriteAllText(Path.Combine(targetDir, "version.txt"), NewVersion + Environment.NewLine);
            ClearWindowIconCache();

            if (report != null) report("Updating shortcuts, version registry & icon cache...");
            string exePath = Path.Combine(targetDir, ${JSON.stringify(exeName)});
            string startMenu = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), ${JSON.stringify(appTitle + ".lnk")});
            string desktop = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), ${JSON.stringify(appTitle + ".lnk")});
            CreateShortcut(startMenu, exePath, targetDir);
            CreateShortcut(desktop, exePath, targetDir);
            RegisterUninstallEntry(targetDir, exePath);
            try { SHChangeNotify(0x08000000u, 0x0000u, IntPtr.Zero, IntPtr.Zero); } catch { }
        }
        finally
        {
            try { if (File.Exists(tmpZip)) File.Delete(tmpZip); } catch { }
        }
    }

    private static void ShutdownRunningServer(int port)
    {
        try
        {
            var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/shutdown");
            req.Method = "POST";
            req.Headers["x-qt"] = "1";
            req.ContentLength = 0;
            req.Proxy = null;
            req.Timeout = 1000;
            using (req.GetResponse()) { }
        }
        catch { }
    }

    private static void KillByExeName(string name)
    {
        try
        {
            foreach (var p in Process.GetProcessesByName(name))
            {
                try { if (!p.HasExited) { p.Kill(); p.WaitForExit(2000); } } catch { }
            }
        }
        catch { }
    }

    private static void KillNodeInsideDir(string targetDir)
    {
        try
        {
            string normDir = Path.GetFullPath(targetDir).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            foreach (var p in Process.GetProcessesByName("node"))
            {
                try
                {
                    string exe = p.MainModule != null ? p.MainModule.FileName : null;
                    if (!String.IsNullOrEmpty(exe) && exe.StartsWith(normDir, StringComparison.OrdinalIgnoreCase))
                    {
                        if (!p.HasExited) { p.Kill(); p.WaitForExit(2000); }
                    }
                }
                catch { }
            }
        }
        catch { }
    }

    private static void ClearWindowIconCache()
    {
        try
        {
            string localData = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                DataFolder
            );
            string[] profileDefaults = new[] {
                Path.Combine(localData, "window-profile", "Default"),
                Path.Combine(localData, "webview2-data", "EBWebView", "Default"),
            };
            foreach (string profileDefault in profileDefaults)
            {
                if (!Directory.Exists(profileDefault)) continue;
                foreach (string f in new[] { "Favicons", "Favicons-journal" })
                {
                    string fp = Path.Combine(profileDefault, f);
                    try { if (File.Exists(fp)) File.Delete(fp); } catch { }
                }
                foreach (string d in new[] { "Cache", "Code Cache" })
                {
                    string dp = Path.Combine(profileDefault, d);
                    try { if (Directory.Exists(dp)) Directory.Delete(dp, true); } catch { }
                }
            }
        }
        catch { }
    }

    private static void RegisterUninstallEntry(string targetDir, string exePath)
    {
        try
        {
            string uninstPath = Path.Combine(targetDir, "uninstall.cmd");
            File.WriteAllText(uninstPath, ${JSON.stringify(uninstallScript({ appTitle, installFolder, exeName, uninstallKey }))});

            // Versions up to 1.6.3 wrote this under a garbled name, where Windows never looked.
            Registry.CurrentUser.DeleteSubKeyTree("SoftwareMicrosoftWindowsCurrentVersionUninstall" + UninstallKey, false);
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(@"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\" + UninstallKey))
            {
                if (key == null) return;
                key.SetValue("DisplayName", AppTitle);
                key.SetValue("DisplayVersion", NewVersion);
                key.SetValue("Publisher", "Meno Pixels");
                key.SetValue("DisplayIcon", exePath + ",0");
                key.SetValue("InstallLocation", targetDir);
                key.SetValue("URLInfoAbout", "https://menopixels.studio");
                // cmd drops the outer pair of quotes and keeps the path's own, whatever is in it.
                key.SetValue("UninstallString", "cmd.exe /c \\"\\"" + uninstPath + "\\"\\"");
                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            }
        }
        catch { }
    }

    private static void CreateShortcut(string lnkPath, string targetExe, string workDir)
    {
        try
        {
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) return;
            dynamic shell = Activator.CreateInstance(shellType);
            dynamic sc = shell.CreateShortcut(lnkPath);
            sc.TargetPath = targetExe;
            sc.WorkingDirectory = workDir;
            sc.IconLocation = targetExe + ",0";
            sc.Save();
            Marshal.FinalReleaseComObject(sc);
            Marshal.FinalReleaseComObject(shell);
        }
        catch { }
    }
}

internal sealed class SetupForm : Form
{
    private readonly string targetDir;
    private readonly Label statusLabel;
    private readonly ProgressBar bar;
    private readonly Button installBtn;
    private readonly Button closeBtn;

    internal SetupForm(string targetDir)
    {
        this.targetDir = targetDir;
        string existingVer = SetupProgram.ReadInstalledVersion(targetDir);
        bool isUpgrade = !String.IsNullOrEmpty(existingVer);

        Text = ${JSON.stringify(appTitle + " v" + version + " Setup")};
        Width = 470;
        Height = 235;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.FromArgb(19, 23, 34);
        ForeColor = Color.FromArgb(229, 231, 235);
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

        var title = new Label {
            Text = ${JSON.stringify(appTitle + " (v" + version + ")")},
            Font = new Font("Segoe UI", 13, FontStyle.Bold),
            AutoSize = true,
            Location = new Point(22, 18),
        };
        var dest = new Label {
            Text = "Install folder: " + targetDir,
            Font = new Font("Segoe UI", 9),
            ForeColor = Color.FromArgb(156, 163, 175),
            AutoSize = false,
            Size = new Size(415, 34),
            Location = new Point(22, 52),
        };
        statusLabel = new Label {
            Text = isUpgrade
                ? ("Existing v" + existingVer + " found — upgrading cleanly to v${version} (your drawings & data stay safe).")
                : "Ready to install. MIT Open Source · by Meno Pixels (menopixels.studio)",
            Font = new Font("Segoe UI", 9),
            AutoSize = false,
            Size = new Size(415, 30),
            Location = new Point(22, 88),
        };
        bar = new ProgressBar {
            Style = ProgressBarStyle.Marquee,
            Visible = false,
            Size = new Size(410, 18),
            Location = new Point(22, 124),
        };
        installBtn = new Button {
            Text = isUpgrade ? "Upgrade & Launch" : "Install & Launch",
            BackColor = Color.FromArgb(41, 98, 255),
            ForeColor = Color.White,
            FlatStyle = FlatStyle.Flat,
            Font = new Font("Segoe UI", 9.5f, FontStyle.Bold),
            Size = new Size(150, 32),
            Location = new Point(282, 152),
        };
        installBtn.FlatAppearance.BorderSize = 0;
        closeBtn = new Button {
            Text = "Cancel",
            BackColor = Color.FromArgb(30, 34, 45),
            ForeColor = Color.White,
            FlatStyle = FlatStyle.Flat,
            Size = new Size(88, 32),
            Location = new Point(186, 152),
        };
        closeBtn.Click += delegate { Close(); };
        installBtn.Click += async delegate { await RunInstall(); };
        Controls.AddRange(new Control[] { title, dest, statusLabel, bar, installBtn, closeBtn });
    }

    private async Task RunInstall()
    {
        installBtn.Enabled = false;
        closeBtn.Enabled = false;
        bar.Visible = true;
        try
        {
            await Task.Run(() => SetupProgram.InstallTo(targetDir, msg =>
                BeginInvoke((Action)(() => { statusLabel.Text = msg; }))));
            string exePath = Path.Combine(targetDir, ${JSON.stringify(exeName)});
            if (File.Exists(exePath))
                Process.Start(new ProcessStartInfo(exePath) { WorkingDirectory = targetDir, UseShellExecute = true });
            Close();
        }
        catch (Exception ex)
        {
            bar.Visible = false;
            installBtn.Enabled = true;
            closeBtn.Enabled = true;
            MessageBox.Show(ex.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}
`;
}

function compileCsharp(csCode, outExe, { refs = [], resourceZip = null } = {}) {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "meno-csc-"));
  const csPath = path.join(stage, "prog.cs");
  fs.writeFileSync(csPath, csCode, "utf8");
  const args = [
    "/nologo",
    "/target:winexe",
    "/platform:x64",
    "/optimize+",
    "/codepage:65001",
    `/out:${outExe}`,
    `/win32icon:${ICON_PATH}`,
    ...refs.map((r) => `/reference:${r}`),
    ...(resourceZip ? [`/resource:${resourceZip},payload.zip`] : []),
    csPath,
  ];
  try {
    execFileSync(CSC, args, { stdio: "inherit" });
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function buildDesktopEdition({
  slug,
  appTitle,
  installFolder,
  dataFolder,
  exeName,
  mutexName,
  defaultPort,
  buildEdition,
  defaultFeedMode,
  editionLabel,
}) {
  const desktopDir = path.join(DIST, `MenoCharts-${slug}-Desktop-${VERSION}-x64`);
  const appDir = path.join(desktopDir, "app");
  fs.rmSync(desktopDir, { recursive: true, force: true });
  fs.mkdirSync(appDir, { recursive: true });

  copyCoreTree(appDir);
  patchEditionModule(appDir, { buildEdition, defaultFeedMode, editionLabel });

  const docsDst = path.join(desktopDir, "docs");
  copyRecursive(path.join(ROOT, "docs"), docsDst);

  const mt5Dst = path.join(desktopDir, "mt5-bridge");
  copyRecursive(path.join(ROOT, "examples", "mt5"), mt5Dst);

  const nodeBin = findNodeBinary();
  if (!nodeBin) throw new Error("node.exe not found to bundle Desktop edition.");
  fs.copyFileSync(nodeBin, path.join(desktopDir, "node.exe"));
  fs.writeFileSync(path.join(desktopDir, "NODE-LICENSE.txt"), findNodeLicense(), "utf8");
  fs.writeFileSync(
    path.join(desktopDir, "Start Meno Charts (Console).bat"),
    `@echo off\r\ncd /d "%~dp0app"\r\n"%~dp0node.exe" server.js --open\r\npause\r\n`,
    "utf8",
  );

  const wv2Dir = ensureWebView2();
  for (const dll of [
    "Microsoft.Web.WebView2.Core.dll",
    "Microsoft.Web.WebView2.WinForms.dll",
    "WebView2Loader.dll",
    "WEBVIEW2-LICENSE.txt",
  ]) {
    fs.copyFileSync(path.join(wv2Dir, dll), path.join(desktopDir, dll));
  }

  const launcherExe = path.join(desktopDir, exeName);
  const launcherCs = generateLauncherCs({ appTitle, dataFolder, mutexName, version: VERSION, defaultPort });
  compileCsharp(launcherCs, launcherExe, {
    refs: [
      "System.Drawing.dll",
      "System.Windows.Forms.dll",
      path.join(wv2Dir, "Microsoft.Web.WebView2.Core.dll"),
      path.join(wv2Dir, "Microsoft.Web.WebView2.WinForms.dll"),
    ],
  });
  fs.writeFileSync(path.join(desktopDir, `${exeName}.config`), APP_EXE_CONFIG, "utf8");

  const portableZip = path.join(DIST, `MenoCharts-${slug}-Portable-${VERSION}-x64.zip`);
  zipDir(desktopDir, portableZip);

  const setupExe = path.join(DIST, `MenoCharts-${slug}-Setup-${VERSION}-x64.exe`);
  const installerCs = generateInstallerCs({
    appTitle,
    installFolder,
    dataFolder,
    uninstallKey: mutexName,
    defaultPort,
    exeName,
    version: VERSION,
  });
  compileCsharp(installerCs, setupExe, {
    refs: ["Microsoft.CSharp.dll", "System.Drawing.dll", "System.Windows.Forms.dll", "System.IO.Compression.dll", "System.IO.Compression.FileSystem.dll"],
    resourceZip: portableZip,
  });

  return { desktopDir, portableZip, setupExe };
}

// How the web package starts. Settings in the real environment win over the .env file.
export const webStarter = (version) => `import os from "node:os";
import path from "node:path";

try {
  process.loadEnvFile(path.join(import.meta.dirname, ".env"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
process.env.MENO_WEB_MODE ||= "1";
process.env.HOST ||= "0.0.0.0";
process.env.PORT ||= "3000";
process.env.QT_DATA_DIR ||= path.join(os.tmpdir(), "meno-charts-web-cache");

const { start } = await import("./server.js");
const { port } = await start(Number(process.env.PORT));
console.log(\`Meno Charts Standard Web Edition (\${${JSON.stringify(version)}}) listening on \${process.env.HOST}:\${port}\`);
`;

function buildWebEdition() {
  const webDir = path.join(DIST, "meno-charts-standard-web");
  fs.rmSync(webDir, { recursive: true, force: true });
  fs.mkdirSync(webDir, { recursive: true });

  copyCoreTree(webDir, { includeCustom: false });
  patchEditionModule(webDir, {
    buildEdition: "web",
    defaultFeedMode: "api",
    editionLabel: "Standard Web Edition",
  });
  copyRecursive(path.join(ROOT, "docs"), path.join(webDir, "docs"));
  copyRecursive(path.join(ROOT, "examples", "mt5"), path.join(webDir, "examples", "mt5"));

  const webPkg = {
    name: pkg.name,
    version: VERSION,
    description: `${pkg.description} (Standard Web Edition)`,
    type: "module",
    engines: pkg.engines,
    scripts: { start: "node start-web.js" },
    license: "MIT",
  };
  fs.writeFileSync(path.join(webDir, "package.json"), JSON.stringify(webPkg, null, 2));

  fs.writeFileSync(path.join(webDir, "start-web.js"), webStarter(VERSION));

  fs.writeFileSync(
    path.join(webDir, "Dockerfile"),
    `FROM node:22-alpine
WORKDIR /app
COPY --chown=node:node . /app
USER node
EXPOSE 3000
ENV NODE_ENV=production MENO_WEB_MODE=1 MENO_SAFE_WEB_FEEDS=1 HOST=0.0.0.0 PORT=3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:3000/api/v1/health || exit 1
CMD ["node", "start-web.js"]
`,
  );

  fs.writeFileSync(
    path.join(webDir, "render.yaml"),
    `services:
  - type: web
    name: meno-charts-web
    env: node
    plan: free
    buildCommand: "true"
    startCommand: "node start-web.js"
    envVars:
      - key: MENO_WEB_MODE
        value: "1"
      - key: MENO_SAFE_WEB_FEEDS
        value: "1"
      - key: HOST
        value: "0.0.0.0"
      - key: TRUST_PROXY
        value: "1"
      # Render's own Cloudflare layer sets this to the visitor's address.
      - key: CLIENT_IP_HEADER
        value: "cf-connecting-ip"
      - key: ALLOWED_HOSTS
        value: "*.onrender.com"
`,
  );

  fs.writeFileSync(
    path.join(webDir, ".env.example"),
    `# Meno Charts Standard Web Edition environment variables
# Copy this file to .env: start-web.js reads it. With Docker: docker run --env-file .env
MENO_WEB_MODE=1
# Set MENO_SAFE_WEB_FEEDS=1 on public servers to disable Yahoo/Nasdaq/ForexFactory scraping
MENO_SAFE_WEB_FEEDS=1
HOST=0.0.0.0
PORT=3000

# How many proxies of yours are in front of this server (Nginx, Caddy, a tunnel). Remove it without one:
# visitors could then pretend to be someone else and get around the request limit.
# Nginx needs a setting for this, see DEPLOY-WEB.md.
TRUST_PROXY=1
# Behind Cloudflare, when the server can't be reached any other way:
# CLIENT_IP_HEADER=cf-connecting-ip

ALLOWED_HOSTS=charts.menopixels.studio
ALLOWED_ORIGINS=https://charts.menopixels.studio

# Optional server-side licensed market data keys (never exposed to browsers)
# ALPACA_KEY_ID=
# ALPACA_SECRET_KEY=
# ALPACA_FEED=iex
# POLYGON_API_KEY=
# OANDA_TOKEN=
# OANDA_ACCOUNT=practice
`,
  );

  fs.writeFileSync(
    path.join(webDir, "DEPLOY-WEB.md"),
    `# Deploying Meno Charts Standard Web Edition (${VERSION})

- Built by **Menaka / Meno Pixels** ([menopixels.studio](https://menopixels.studio)) · [GitHub](https://github.com/menogt/MenoCharts)
- **Max 10 indicators per chart**, **16-pane layouts**, **Strategy Tester**, **Screener**, and **5,000-bar depth** enabled.
- \`MENO_WEB_MODE=1\` isolates visitor state to browser \`localStorage\` and disables host writes / custom JS execution.
- Set \`MENO_SAFE_WEB_FEEDS=1\` (enabled in Docker/Render templates) on public websites to disable third-party scraped feeds.
- \`TRUST_PROXY\` is the number of proxies you run in front of this server. Requests are limited per visitor, by the address your proxy saw. See the environment variables in \`docs/FULL-DOCUMENTATION.md\`.
- Settings go in the environment or in a \`.env\` file next to \`start-web.js\` (copy \`.env.example\`).

## Behind Nginx

Nginx passes on whatever \`X-Forwarded-For\` a visitor sends unless it is told to add the address it saw. Without the last line, visitors can get around the request limit, and honest ones share a single limit.

\`\`\`nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header Upgrade \$http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
}
\`\`\`
`,
  );

  const webZip = path.join(DIST, `MenoCharts-Standard-Web-${VERSION}.zip`);
  zipDir(webDir, webZip);
  return { webDir, webZip };
}

function main() {
fs.mkdirSync(DIST, { recursive: true });
if (!fs.existsSync(CSC)) {
  throw new Error(`C# compiler not found at ${CSC}`);
}

const std = buildDesktopEdition({
  slug: "Standard",
  appTitle: "Meno Charts",
  installFolder: "Meno Charts",
  dataFolder: "Meno Charts",
  exeName: "Meno Charts.exe",
  mutexName: "MenoChartsDesktop",
  defaultPort: 3777,
  buildEdition: "full",
  defaultFeedMode: "api",
  editionLabel: "Standard Edition",
});

const mt5 = buildDesktopEdition({
  slug: "MT5",
  appTitle: "Meno Charts MT5",
  installFolder: "Meno Charts MT5",
  dataFolder: "Meno Charts MT5",
  exeName: "Meno Charts MT5.exe",
  mutexName: "MenoChartsMT5Desktop",
  defaultPort: 3778,
  buildEdition: "mt5",
  defaultFeedMode: "mt5",
  editionLabel: "MT5 Bridge Edition",
});

const web = buildWebEdition();

console.log("\n=== All Meno Charts v" + VERSION + " Software Releases Complete ===");
console.log("Software 1 (Standard Setup):   ", std.setupExe);
console.log("Software 1 (Standard Portable):", std.portableZip);
console.log("Software 1 (Standard Web Zip): ", web.webZip);
console.log("Software 2 (MT5 Setup):        ", mt5.setupExe);
console.log("Software 2 (MT5 Portable):     ", mt5.portableZip);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
