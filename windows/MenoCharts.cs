using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

[assembly: AssemblyTitle("Meno Charts")]
[assembly: AssemblyDescription("Local desktop launcher for Meno Charts")]
[assembly: AssemblyProduct("Meno Charts")]
[assembly: AssemblyCompany("Meno Charts")]
[assembly: AssemblyVersion("1.0.3.0")]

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
                    Application.EnableVisualStyles();
                    Application.SetCompatibleTextRenderingDefault(false);
                    using (var desktop = new Desktop(home, reopen))
                        Application.Run(desktop);
                }
                return 0;
            }
            catch (Exception error)
            {
                if (check) File.WriteAllText(Path.Combine(home, "check.txt"), error.ToString());
                else MessageBox.Show(error.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
            finally { mutex.ReleaseMutex(); }
        }
    }
}

internal sealed class Desktop : ApplicationContext
{
    private readonly Terminal terminal;
    private readonly NotifyIcon tray;
    private readonly ContextMenuStrip menu;
    private readonly Icon trayIcon;
    private readonly ToolStripMenuItem open;
    private readonly ToolStripMenuItem exit;
    private readonly System.Windows.Forms.Timer timer;
    private readonly EventWaitHandle reopen;
    private readonly Task startup;
    private bool opened;
    private bool exiting;
    private bool disposed;

    internal Desktop(string home, EventWaitHandle reopen)
    {
        this.reopen = reopen;
        terminal = new Terminal(home);
        open = new ToolStripMenuItem("Open " + Program.Title, null, delegate { OpenWindow(); });
        open.Enabled = false;
        exit = new ToolStripMenuItem("Exit " + Program.Title, null, delegate { RequestExit(); });
        exit.Enabled = false;
        menu = new ContextMenuStrip();
        menu.Items.AddRange(new ToolStripItem[] { open, exit });
        try { trayIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); }
        catch { trayIcon = null; }
        tray = new NotifyIcon {
            Text = "Starting " + Program.Title + "...",
            Icon = trayIcon ?? SystemIcons.Application,
            ContextMenuStrip = menu,
            Visible = true,
        };
        tray.DoubleClick += delegate { if (!exiting && open.Enabled) OpenWindow(); };
        startup = Task.Run((Action)terminal.Start);
        timer = new System.Windows.Forms.Timer { Interval = 250 };
        timer.Tick += OnTick;
        timer.Start();
    }

    private void RequestExit()
    {
        if (exiting || disposed) return;
        exiting = true;
        try { timer.Stop(); } catch { }
        try { tray.Visible = false; } catch { }
        ExitThread();
    }

    private void OnTick(object sender, EventArgs args)
    {
        if (exiting || disposed) return;
        if (!startup.IsCompleted) return;
        if (startup.IsFaulted || !terminal.Running)
        {
            var message = startup.IsFaulted ? startup.Exception.GetBaseException().Message : Program.Title + " stopped unexpectedly.";
            timer.Stop();
            MessageBox.Show(message, Program.Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            RequestExit();
            return;
        }
        if (!opened)
        {
            opened = true;
            tray.Text = Program.Title;
            open.Enabled = true;
            exit.Enabled = true;
            OpenWindow();
        }
        else if (reopen.WaitOne(0)) OpenWindow();
    }

    private void OpenWindow()
    {
        if (exiting || disposed) return;
        try { terminal.OpenWindow(); }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, Program.Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposed) return;
        disposed = true;
        exiting = true;
        if (disposing)
        {
            try { if (timer != null) { timer.Stop(); timer.Dispose(); } } catch { }
            try
            {
                if (tray != null)
                {
                    tray.Visible = false;
                    tray.ContextMenuStrip = null;
                    tray.Dispose();
                }
            }
            catch { }
            try { if (menu != null) menu.Dispose(); } catch { }
            try { if (trayIcon != null && trayIcon != SystemIcons.Application) trayIcon.Dispose(); } catch { }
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

    private string Url { get { return "http://127.0.0.1:" + port; } }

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
            throw new InvalidOperationException("Meno Charts could not start. " + (startupError ?? "Try reopening the app."));
    }

    private static void SeedIndicators(string destination, string defaults)
    {
        if (Directory.Exists(destination)) return;
        Directory.CreateDirectory(destination);
        foreach (string file in Directory.GetFiles(defaults, "*.js"))
            File.Copy(file, Path.Combine(destination, Path.GetFileName(file)));
    }

    internal void OpenWindow()
    {
        string[] folders = {
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        };
        var edge = folders.Select(folder => Path.Combine(folder, "Microsoft", "Edge", "Application", "msedge.exe")).FirstOrDefault(File.Exists);
        if (edge == null)
            throw new FileNotFoundException("Microsoft Edge is needed to open the Meno Charts window.");
        var profile = Path.Combine(home, "window-profile");
        var arguments = "--no-first-run --user-data-dir=\"" + profile + "\" --app=\"" + Url + "\"";
        using (Process.Start(new ProcessStartInfo(edge, arguments) { UseShellExecute = false })) { }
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
