using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("Meno Charts")]
[assembly: AssemblyDescription("Native Windows desktop application for Meno Charts")]
[assembly: AssemblyProduct("Meno Charts")]
[assembly: AssemblyCompany("Meno Pixels")]
[assembly: AssemblyVersion("1.6.0.0")]

internal static class NativeMethods
{
    internal const int DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1 = 19;
    internal const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
    internal const int SW_RESTORE = 9;

    [DllImport("dwmapi.dll")]
    internal static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    [DllImport("user32.dll")]
    internal static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    internal static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    internal static extern bool SetProcessDPIAware();

    [DllImport("user32.dll", SetLastError = true)]
    internal static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

    internal static void EnablePerMonitorDpi()
    {
        try
        {
            // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (HANDLE)-4
            if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
        }
        catch { }
        try { SetProcessDPIAware(); }
        catch { }
    }

    internal static void EnableDarkTitleBar(IntPtr handle)
    {
        if (handle == IntPtr.Zero) return;
        int enabled = 1;
        try
        {
            if (DwmSetWindowAttribute(handle, DWMWA_USE_IMMERSIVE_DARK_MODE, ref enabled, sizeof(int)) != 0)
            {
                DwmSetWindowAttribute(handle, DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1, ref enabled, sizeof(int));
            }
        }
        catch { }
    }
}

internal static class Program
{
    internal const string Title = "Meno Charts";

    [STAThread]
    private static int Main(string[] args)
    {
        bool check = args.Contains("--check");
        string home = check ? Environment.GetEnvironmentVariable("MENO_CHARTS_CHECK_HOME") : null;
        if (String.IsNullOrWhiteSpace(home))
            home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Meno Charts");
        home = Path.GetFullPath(home);

        using (var mutex = new Mutex(false, check ? @"Local\MenoChartsDesktop-Check" : @"Local\MenoChartsDesktop"))
        using (var reopen = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\MenoChartsDesktop-Reopen"))
        {
            bool acquired;
            try { acquired = mutex.WaitOne(0); }
            catch (AbandonedMutexException) { acquired = true; }
            if (!acquired)
            {
                if (!check) reopen.Set();
                return check ? 2 : 0;
            }

            try
            {
                if (check)
                {
                    Directory.CreateDirectory(home);
                    using (var terminal = new Terminal(home))
                    {
                        terminal.Start();
                        terminal.Check();
                    }
                    File.WriteAllText(Path.Combine(home, "check.txt"), "PASS: packaged server, chart library and saved state responded.");
                }
                else
                {
                    NativeMethods.EnablePerMonitorDpi();
                    Application.EnableVisualStyles();
                    Application.SetCompatibleTextRenderingDefault(false);
                    using (var window = new MainWindow(home, reopen))
                        Application.Run(window);
                }
                return 0;
            }
            catch (Exception error)
            {
                if (check) File.WriteAllText(Path.Combine(home, "check.txt"), error.ToString());
                else MessageBox.Show(error.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
            finally
            {
                try { mutex.ReleaseMutex(); }
                catch { }
            }
        }
    }
}

internal sealed class MainWindow : Form
{
    private static readonly Color BgDark = Color.FromArgb(19, 23, 34);
    private static readonly Color TextLight = Color.FromArgb(229, 231, 235);
    private static readonly Color TextMuted = Color.FromArgb(148, 163, 184);

    private readonly string home;
    private readonly EventWaitHandle reopen;
    private readonly Terminal terminal;
    private readonly Panel splash;
    private readonly Label splashStatus;
    private readonly System.Windows.Forms.Timer focusTimer;
    private readonly Icon appIcon;
    private WebView2 webView;
    private bool flushDone;
    private bool closing;
    private bool disposed;

    internal MainWindow(string home, EventWaitHandle reopen)
    {
        this.home = home;
        this.reopen = reopen;
        terminal = new Terminal(home);

        Text = Program.Title;
        BackColor = BgDark;
        ForeColor = TextLight;
        MinimumSize = new Size(900, 560);
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(1400, 860);
        KeyPreview = true;

        try { appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); }
        catch { appIcon = null; }
        if (appIcon != null) Icon = appIcon;

        RestoreWindowBounds();

        splash = new Panel { Dock = DockStyle.Fill, BackColor = BgDark };
        var titleLbl = new Label {
            Text = Program.Title,
            Font = new Font("Segoe UI", 18f, FontStyle.Bold),
            ForeColor = TextLight,
            AutoSize = false,
            TextAlign = ContentAlignment.BottomCenter,
            Dock = DockStyle.Top,
            Height = 220,
        };
        splashStatus = new Label {
            Text = "Starting chart engine...",
            Font = new Font("Segoe UI", 10f, FontStyle.Regular),
            ForeColor = TextMuted,
            AutoSize = false,
            TextAlign = ContentAlignment.TopCenter,
            Dock = DockStyle.Fill,
            Padding = new Padding(0, 12, 0, 0),
        };
        splash.Controls.Add(splashStatus);
        splash.Controls.Add(titleLbl);
        Controls.Add(splash);

        focusTimer = new System.Windows.Forms.Timer { Interval = 250 };
        focusTimer.Tick += OnFocusTick;
        focusTimer.Start();

        HandleCreated += delegate { NativeMethods.EnableDarkTitleBar(Handle); };
        Shown += OnWindowShown;
        FormClosing += OnWindowClosing;
    }

    private void OnFocusTick(object sender, EventArgs e)
    {
        if (closing || disposed) return;
        try
        {
            if (reopen != null && reopen.WaitOne(0))
            {
                if (WindowState == FormWindowState.Minimized)
                    NativeMethods.ShowWindow(Handle, NativeMethods.SW_RESTORE);
                Show();
                Activate();
                NativeMethods.SetForegroundWindow(Handle);
            }
        }
        catch { }
    }

    private async void OnWindowShown(object sender, EventArgs e)
    {
        try
        {
            await Task.Run((Action)terminal.Start);
            if (closing || disposed || IsDisposed) return;

            if (!IsWebView2Available())
            {
                var choice = MessageBox.Show(
                    "Microsoft Edge WebView2 Runtime was not found on this PC.\n\n" +
                    "Click OK to open " + Program.Title + " in your browser instead, or install WebView2 Runtime for the native window.",
                    Program.Title,
                    MessageBoxButtons.OKCancel,
                    MessageBoxIcon.Information
                );
                if (choice == DialogResult.OK)
                    terminal.OpenFallbackBrowser();
                Close();
                return;
            }

            splashStatus.Text = "Loading workspace...";
            webView = new WebView2 {
                Dock = DockStyle.Fill,
                DefaultBackgroundColor = BgDark,
                Visible = false,
            };
            Controls.Add(webView);

            string userDataDir = Path.Combine(home, "webview2-data");
            Directory.CreateDirectory(userDataDir);
            var env = await CoreWebView2Environment.CreateAsync(null, userDataDir, null);
            if (closing || disposed || IsDisposed) return;

            await webView.EnsureCoreWebView2Async(env);
            if (closing || disposed || IsDisposed) return;

            var core = webView.CoreWebView2;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.AreDevToolsEnabled = Environment.GetEnvironmentVariable("MENO_DEVTOOLS") == "1";

            core.NewWindowRequested += OnNewWindowRequested;
            core.NavigationStarting += OnNavigationStarting;
            core.DocumentTitleChanged += delegate
            {
                try
                {
                    string docTitle = core.DocumentTitle;
                    if (!String.IsNullOrWhiteSpace(docTitle))
                    {
                        Text = docTitle.IndexOf(Program.Title, StringComparison.OrdinalIgnoreCase) >= 0
                            ? docTitle
                            : docTitle + " — " + Program.Title;
                    }
                }
                catch { }
            };
            core.NavigationCompleted += delegate
            {
                if (closing || disposed || IsDisposed) return;
                if (webView != null && !webView.Visible)
                {
                    webView.Visible = true;
                    webView.BringToFront();
                    splash.Visible = false;
                }
            };

            webView.Source = new Uri(terminal.Url);
        }
        catch (Exception error)
        {
            if (closing || disposed || IsDisposed) return;
            MessageBox.Show(error.Message, Program.Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }
    }

    private void OnNewWindowRequested(object sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        if (e == null || String.IsNullOrWhiteSpace(e.Uri)) return;
        e.Handled = true;
        OpenExternalUrl(e.Uri);
    }

    private void OnNavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e)
    {
        if (e == null || String.IsNullOrWhiteSpace(e.Uri)) return;
        Uri uri;
        if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out uri)) return;
        bool isLocal = (uri.Scheme == "http" || uri.Scheme == "https") &&
            (uri.Host.Equals("127.0.0.1", StringComparison.OrdinalIgnoreCase) ||
             uri.Host.Equals("localhost", StringComparison.OrdinalIgnoreCase));
        if (!isLocal && (uri.Scheme == "http" || uri.Scheme == "https"))
        {
            e.Cancel = true;
            OpenExternalUrl(e.Uri);
        }
    }

    private static void OpenExternalUrl(string url)
    {
        try
        {
            Uri uri;
            if (!Uri.TryCreate(url, UriKind.Absolute, out uri)) return;
            if (uri.Scheme != "http" && uri.Scheme != "https") return;
            Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
        }
        catch { }
    }

    private static bool IsWebView2Available()
    {
        try
        {
            string ver = CoreWebView2Environment.GetAvailableBrowserVersionString();
            return !String.IsNullOrWhiteSpace(ver);
        }
        catch
        {
            return false;
        }
    }

    private string WindowStatePath
    {
        get { return Path.Combine(home, "window-state.txt"); }
    }

    private void RestoreWindowBounds()
    {
        try
        {
            if (!File.Exists(WindowStatePath)) return;
            string[] parts = File.ReadAllText(WindowStatePath).Trim().Split(',');
            if (parts.Length < 5) return;
            int x = Int32.Parse(parts[0]);
            int y = Int32.Parse(parts[1]);
            int w = Math.Max(900, Int32.Parse(parts[2]));
            int h = Math.Max(560, Int32.Parse(parts[3]));
            bool max = parts[4] == "1";
            var rect = new Rectangle(x, y, w, h);
            bool visible = Screen.AllScreens.Any(s => s.WorkingArea.IntersectsWith(rect));
            if (visible)
            {
                StartPosition = FormStartPosition.Manual;
                Bounds = rect;
            }
            if (max) WindowState = FormWindowState.Maximized;
        }
        catch { }
    }

    private void SaveWindowBounds()
    {
        try
        {
            Directory.CreateDirectory(home);
            Rectangle r = WindowState == FormWindowState.Normal ? Bounds : base.RestoreBounds;
            if (r.Width < 300 || r.Height < 200) return;
            string line = String.Format("{0},{1},{2},{3},{4}",
                r.X, r.Y, r.Width, r.Height, WindowState == FormWindowState.Maximized ? "1" : "0");
            File.WriteAllText(WindowStatePath, line);
        }
        catch { }
    }

    private async void OnWindowClosing(object sender, FormClosingEventArgs e)
    {
        if (!flushDone && !disposed && webView != null && webView.CoreWebView2 != null)
        {
            e.Cancel = true;
            flushDone = true;
            closing = true;
            SaveWindowBounds();
            try { if (focusTimer != null) focusTimer.Stop(); } catch { }
            try
            {
                var flushTask = webView.CoreWebView2.ExecuteScriptAsync(
                    "(function(){ try { if (typeof window.__menoFlushState === 'function') { window.__menoFlushState(); return 'flushed'; } } catch(e){} return 'none'; })()"
                );
                await Task.WhenAny(flushTask, Task.Delay(500));
                await Task.Delay(120);
            }
            catch { }
            if (!IsDisposed) Close();
            return;
        }
        closing = true;
        SaveWindowBounds();
        try { if (focusTimer != null) focusTimer.Stop(); } catch { }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposed) return;
        disposed = true;
        closing = true;
        if (disposing)
        {
            try { if (focusTimer != null) { focusTimer.Stop(); focusTimer.Dispose(); } } catch { }
            try { if (webView != null) webView.Dispose(); } catch { }
            try { if (splash != null) splash.Dispose(); } catch { }
            try { if (appIcon != null) appIcon.Dispose(); } catch { }
            try { if (terminal != null) terminal.Dispose(); } catch { }
        }
        base.Dispose(disposing);
    }
}

internal sealed class Terminal : IDisposable
{
    private readonly string home;
    private readonly ManualResetEventSlim ready = new ManualResetEventSlim(false);
    private Process server;
    private int port;
    private string startupError;
    private bool disposed;

    internal Terminal(string home) { this.home = home; }

    internal bool Running { get { return server != null && !server.HasExited && port > 0; } }

    internal string Url { get { return "http://127.0.0.1:" + port; } }

    internal void Start()
    {
        Directory.CreateDirectory(home);
        string install = AppDomain.CurrentDomain.BaseDirectory;
        string app = Path.Combine(install, "app");
        string data = Path.Combine(home, "data");
        string custom = Path.Combine(home, "custom");
        SeedIndicators(custom, Path.Combine(app, "custom"));

        var start = new ProcessStartInfo(Path.Combine(install, "node.exe"), "server.js") {
            WorkingDirectory = app,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        start.EnvironmentVariables["HOST"] = "127.0.0.1";
        start.EnvironmentVariables["PORT"] = "3777";
        start.EnvironmentVariables.Remove("QT_OPEN");
        start.EnvironmentVariables["NODE_USE_ENV_PROXY"] = "1";
        start.EnvironmentVariables["QT_DATA_DIR"] = data;
        start.EnvironmentVariables["QT_CUSTOM_DIR"] = custom;
        var child = new Process { StartInfo = start };
        child.OutputDataReceived += delegate(object sender, DataReceivedEventArgs args)
        {
            var match = Regex.Match(args.Data ?? "", @"^\s*Open:\s+http://localhost:(\d+)\s*$");
            if (match.Success)
            {
                port = Int32.Parse(match.Groups[1].Value);
                ready.Set();
            }
        };
        child.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs args)
        {
            if (!String.IsNullOrWhiteSpace(args.Data) && startupError == null) startupError = args.Data;
        };
        try { child.Start(); }
        catch
        {
            child.Dispose();
            throw;
        }
        server = child;
        server.BeginOutputReadLine();
        server.BeginErrorReadLine();
        var timeout = Stopwatch.StartNew();
        while (!ready.Wait(200) && !server.HasExited && timeout.Elapsed < TimeSpan.FromSeconds(30)) { }
        if (!Running)
            throw new InvalidOperationException(Program.Title + " could not start. " + (startupError ?? "Try reopening the app."));
    }

    private static void SeedIndicators(string destination, string defaults)
    {
        if (Directory.Exists(destination)) return;
        Directory.CreateDirectory(destination);
        if (!Directory.Exists(defaults)) return;
        foreach (string file in Directory.GetFiles(defaults, "*.js"))
            File.Copy(file, Path.Combine(destination, Path.GetFileName(file)));
    }

    internal void OpenFallbackBrowser()
    {
        try { Process.Start(new ProcessStartInfo(Url) { UseShellExecute = true }); }
        catch { }
    }

    internal void Check()
    {
        using (var client = new WebClient { Proxy = null })
        {
            if (!client.DownloadString(Url + "/api/health").Contains("\"app\":\"meno-charts\"") ||
                !client.DownloadString(Url + "/").Contains("<title>Meno Charts</title>") ||
                client.DownloadData(Url + "/brand/meno-mark.png").Length < 1000 ||
                client.DownloadData(Url + "/vendor/lightweight-charts.standalone.production.js").Length < 100000 ||
                !client.DownloadString(Url + "/js/drawing-tools.js").Contains("Fib retracement") ||
                !client.DownloadString(Url + "/api/data-sources").Contains("Binance USD-M") ||
                !client.DownloadString(Url + "/js/data-sources.js").Contains("Test Connection") ||
                !client.DownloadString(Url + "/js/workspace-ui.js").Contains("Save as workspace") ||
                !client.DownloadString(Url + "/api/state").TrimStart().StartsWith("{"))
                throw new InvalidOperationException("The desktop app did not serve all its files.");
        }
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        var proc = server;
        server = null;
        if (proc != null)
        {
            try
            {
                if (port > 0 && !proc.HasExited)
                {
                    try
                    {
                        var request = (HttpWebRequest)WebRequest.Create(Url + "/api/shutdown");
                        request.Method = "POST";
                        request.Headers["x-qt"] = "1";
                        request.ContentLength = 0;
                        request.Proxy = null;
                        request.Timeout = 800;
                        using (request.GetResponse()) { }
                    }
                    catch { }
                }
                if (!proc.WaitForExit(1000))
                {
                    try { proc.Kill(); } catch { }
                }
                try { proc.WaitForExit(1500); } catch { }
            }
            catch { }
            finally
            {
                try { proc.Dispose(); } catch { }
            }
        }
        try { ready.Dispose(); } catch { }
    }
}
