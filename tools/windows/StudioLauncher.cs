using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: System.Reflection.AssemblyTitle("A Blank Sheet")]
[assembly: System.Reflection.AssemblyDescription("Open the local A Blank Sheet studio in Microsoft Edge")]

internal static class StudioLauncher
{
    private const string Album = "http://127.0.0.1:4420/";
    private static readonly string Root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
    private static readonly string Server = Path.Combine(Root, "src", "server.mjs");

    private sealed class Health
    {
        public string status { get; set; }
        public string service { get; set; }
        public int port { get; set; }
    }

    // A different HTTP service or an unresponsive listener must never trigger a second launch.
    private static bool IsRunning()
    {
        // Avoid a TCP connection timeout on a cold start.
        if (!Array.Exists(System.Net.NetworkInformation.IPGlobalProperties.GetIPGlobalProperties()
                .GetActiveTcpListeners(), endpoint => endpoint.Port == 4420))
            return false;
        var req = (HttpWebRequest)WebRequest.Create(Album + "health");
        req.Proxy = null;
        req.AllowAutoRedirect = false;
        req.KeepAlive = false;
        req.Timeout = req.ReadWriteTimeout = 2500;
        try
        {
            using (var r = (HttpWebResponse)req.GetResponse())
            using (var reader = new StreamReader(r.GetResponseStream()))
            {
                if (r.StatusCode == HttpStatusCode.OK && r.ContentType.StartsWith("application/json", StringComparison.OrdinalIgnoreCase))
                {
                    var buffer = new char[2048];
                    int length = reader.ReadBlock(buffer, 0, buffer.Length);
                    if (length < buffer.Length)
                    {
                        var info = new JavaScriptSerializer().Deserialize<Health>(new string(buffer, 0, length));
                        if (info != null && info.status == "ok" && info.service == "ABlankSheet" && info.port == 4420)
                            return true;
                    }
                }
            }
        }
        catch (WebException e)
        {
            if (e.Status == WebExceptionStatus.ConnectFailure) return false;
            if (e.Response != null) e.Response.Dispose();
        }
        throw new InvalidOperationException("本机 4420 端口未返回画室的健康状态。请稍后再试。");
    }

    private static void EnsureRunning(string node)
    {
        if (IsRunning()) return;
        if (!File.Exists(node) || !File.Exists(Server))
            throw new FileNotFoundException("找不到 Node.js 或画室程序。请检查画室安装目录。");
        var start = new ProcessStartInfo(node, "\"" + Server + "\"") {
            WorkingDirectory = Root, UseShellExecute = false, CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden
        };
        using (var server = Process.Start(start))
        {
            var watch = Stopwatch.StartNew();
            while (watch.ElapsedMilliseconds < 15000)
            {
                bool exited = server.WaitForExit(150);
                if (IsRunning()) return;
                if (exited) break;
            }
        }
        throw new InvalidOperationException("画室未能启动。请检查 4420 端口和画室目录。");
    }

    private static string EdgePath()
    {
        foreach (var folder in new[] { Environment.SpecialFolder.ProgramFilesX86,
                    Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.LocalApplicationData })
        {
            var path = Path.Combine(Environment.GetFolderPath(folder), @"Microsoft\Edge\Application\msedge.exe");
            if (File.Exists(path)) return path;
        }
        throw new FileNotFoundException("未找到 Microsoft Edge。");
    }

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            if (args.Length != 1 || !Path.IsPathRooted(args[0]))
                throw new InvalidOperationException("请用桌面快捷方式启动，或运行 npm run shortcut 重新创建快捷方式。");
            var edge = EdgePath();
            using (var gate = new Mutex(false, @"Local\ABlankSheet-Studio-4420"))
            {
                bool acquired;
                try { acquired = gate.WaitOne(TimeSpan.FromSeconds(22)); }
                catch (AbandonedMutexException) { acquired = true; }
                if (!acquired) throw new TimeoutException("画室正在启动，请稍后再试。");
                try { EnsureRunning(args[0]); }
                finally { gate.ReleaseMutex(); }
            }
            Process.Start(new ProcessStartInfo(edge, Album) {
                UseShellExecute = true, WindowStyle = ProcessWindowStyle.Normal
            });
            return 0;
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, "A Blank Sheet", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 1;
        }
    }
}
