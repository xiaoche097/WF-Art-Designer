using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

internal sealed class Launcher : Form
{
    const string PluginId = "WfArtAssistant";
    const string MarkerName = "launcher-panel-ready.txt";
    const string ReleaseRoot = "https://github.com/xiaoche097/WF-Art-Designer/releases/download/";
    const string ShareRoot = @"\\172.21.11.221\后期部\美工一组\美工助手";
    static readonly string LauncherVersion = ((AssemblyInformationalVersionAttribute)
        Attribute.GetCustomAttribute(Assembly.GetExecutingAssembly(), typeof(AssemblyInformationalVersionAttribute))).InformationalVersion;
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static readonly string SystemUxp = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonProgramFiles), "Adobe", "UXP");
    static readonly string UserUxp = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Adobe", "UXP");
    readonly Label installed = new Label();
    readonly Label photoshop = new Label();
    readonly Label panel = new Label();
    readonly Button open = new Button();
    readonly Button repair = new Button();
    readonly Button diagnose = new Button();
    readonly Label progress = new Label();
    readonly Timer timer = new Timer();
    bool repairing;
    string repairNote = "正在下载并校验…";

    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int command);

    [STAThread]
    static void Main(string[] args)
    {
        if (args.Length == 1 && args[0] == "--status")
        {
            using (var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)))
                output.WriteLine(Json.Serialize(ReadStatus()));
            return;
        }
        if (args.Length == 1 && args[0] == "--diagnose")
        {
            List<string> lines;
            try { lines = Diagnose(); }
            catch (Exception error)
            {
                LogCrash(error);
                lines = new List<string> { Level("FAIL", "自检本身出错：" + error.GetType().Name + "：" + error.Message) };
            }
            using (var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)))
                foreach (var line in lines) output.WriteLine(line);
            return;
        }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
        Application.ThreadException += delegate (object sender, System.Threading.ThreadExceptionEventArgs e) { ShowCrash(e.Exception); };
        AppDomain.CurrentDomain.UnhandledException += delegate (object sender, UnhandledExceptionEventArgs e)
        {
            ShowCrash(e.ExceptionObject as Exception);
        };
        Application.Run(new Launcher());
    }

    static void LogCrash(Exception error)
    {
        if (error == null) return;
        try
        {
            var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "WF美工助手");
            Directory.CreateDirectory(dir);
            File.AppendAllText(Path.Combine(dir, "launcher-crash.log"),
                DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " v" + LauncherVersion + Environment.NewLine + error + Environment.NewLine + Environment.NewLine);
        }
        catch { }
    }

    static void ShowCrash(Exception error)
    {
        LogCrash(error);
        MessageBox.Show(
            "启动器遇到一个问题，已记录到日志。\n\n" +
            (error == null ? "未知错误" : error.GetType().Name + "：" + error.Message) +
            "\n\n日志：%LOCALAPPDATA%\\WF美工助手\\launcher-crash.log\n可以把这份日志发给管理员。",
            "WF 美工助手启动器", MessageBoxButtons.OK, MessageBoxIcon.Warning);
    }

    Launcher()
    {
        Text = "WF 美工助手启动器";
        Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Font;
        Font = new Font("Microsoft YaHei UI", 10);
        ClientSize = new Size(530, 250);
        MinimumSize = new Size(500, 290);
        BackColor = Color.FromArgb(245, 248, 255);
        ForeColor = Color.FromArgb(25, 38, 73);

        var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(22), ColumnCount = 1, RowCount = 7 };
        layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100f));
        for (int i = 0; i < 6; i++) layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100f));
        var title = new Label { Text = "WF 美工助手", AutoSize = true, Font = new Font(Font.FontFamily, 16, FontStyle.Bold), Margin = new Padding(0, 0, 0, 10) };
        layout.Controls.Add(title, 0, 0);
        Label[] labels = { installed, photoshop, panel };
        for (int i = 0; i < labels.Length; i++)
        {
            labels[i].AutoSize = true;
            labels[i].Margin = new Padding(0, 0, 0, 6);
            layout.Controls.Add(labels[i], 0, i + 1);
        }
        layout.Controls.Add(new Label { Text = "在 Photoshop 中选择「增效工具 → WF美工助手」。", AutoSize = true, Margin = new Padding(0, 4, 0, 7) }, 0, 4);
        open.AutoSize = true;
        open.MinimumSize = new Size(145, 36);
        open.BackColor = Color.FromArgb(41, 72, 154);
        open.ForeColor = Color.White;
        open.FlatStyle = FlatStyle.Flat;
        open.Click += delegate { OpenPhotoshop(); };
        repair.AutoSize = true;
        repair.MinimumSize = new Size(145, 36);
        repair.Click += async delegate { await RepairPluginAsync(); };
        diagnose.AutoSize = true;
        diagnose.MinimumSize = new Size(96, 36);
        diagnose.Text = "环境自检";
        diagnose.Click += delegate { ShowDiagnose(); };
        var actions = new FlowLayoutPanel { AutoSize = true, WrapContents = false, Margin = Padding.Empty };
        actions.Controls.Add(open);
        actions.Controls.Add(repair);
        actions.Controls.Add(diagnose);
        layout.Controls.Add(actions, 0, 5);
        progress.AutoSize = true;
        progress.ForeColor = Color.FromArgb(92, 108, 143);
        progress.Margin = new Padding(0, 9, 0, 0);
        progress.MaximumSize = new Size(480, 0);
        layout.Controls.Add(progress, 0, 6);
        Controls.Add(layout);
        AcceptButton = open;
        timer.Interval = 1500;
        timer.Tick += delegate { RefreshStatus(); };
        FormClosed += delegate { timer.Dispose(); };
        RefreshStatus();
        timer.Start();
    }

    internal sealed class Status
    {
        public string Version { get; set; }
        public bool Registered { get; set; }
        public string PluginState { get; set; }
        public string SystemVersion { get; set; }
        public string UserVersion { get; set; }
        public bool PhotoshopRunning { get; set; }
        public bool PanelOpened { get; set; }
        public string PhotoshopPath { get; set; }
        public string PhotoshopVersion { get; set; }
        public string MinimumPhotoshopVersion { get; set; }
        public bool? PhotoshopCompatible { get; set; }
        public string LoadedVersion { get; set; }
        public string RepairVersion { get; set; }
    }

    sealed class Installation
    {
        public bool Present;
        public Version Version;
        public Version MinimumPhotoshop;
        public bool Enabled;
    }

    static Installation ReadInstallation(string root, string prefix)
    {
        var folder = Path.Combine(root, "Plugins", "External", PluginId);
        var install = new Installation { Present = Directory.Exists(folder) };
        if (!install.Present) return install;

        var manifest = ReadJson(Path.Combine(folder, "manifest.json"));
        object host;
        Version version;
        Version minimum;
        if (TextValue(manifest, "id") != PluginId || !manifest.TryGetValue("host", out host) ||
            TextValue(host as IDictionary<string, object>, "app") != "PS" ||
            !Version.TryParse(TextValue(host as IDictionary<string, object>, "minVersion"), out minimum) ||
            !Version.TryParse(TextValue(manifest, "version"), out version)) return install;

        try
        {
            string[] startupFiles = { "index.html", "app.html", "app.js", "host.js" };
            if (startupFiles.Any(name => new FileInfo(Path.Combine(folder, name)).Length == 0)) return install;
        }
        catch (IOException) { return install; }
        catch (UnauthorizedAccessException) { return install; }

        install.Version = version;
        install.MinimumPhotoshop = minimum;
        install.Enabled = IsRegistered(root, version.ToString(), prefix);
        return install;
    }

    static IDictionary<string, object> ReadJson(string path)
    {
        try { return Json.DeserializeObject(File.ReadAllText(path)) as IDictionary<string, object>; }
        catch (IOException) { return null; }
        catch (UnauthorizedAccessException) { return null; }
        catch (ArgumentException) { return null; }
        catch (InvalidOperationException) { return null; }
    }

    static string TextValue(IDictionary<string, object> source, string key)
    {
        object value;
        return source != null && source.TryGetValue(key, out value) ? value as string ?? "" : "";
    }

    static bool IsRegistered(string root, string version, string prefix)
    {
        var data = ReadJson(Path.Combine(root, "PluginsInfo", "v1", "PS.json"));
        object entries;
        if (data == null || !data.TryGetValue("plugins", out entries) || !(entries is IEnumerable)) return false;
        return ((IEnumerable)entries).OfType<IDictionary<string, object>>().Any(entry =>
            TextValue(entry, "pluginId") == PluginId && TextValue(entry, "versionString") == version &&
            TextValue(entry, "status") == "enabled" &&
            TextValue(entry, "path") == prefix + "\\External\\" + PluginId);
    }

    static string PhotoshopProcessPath(Process process)
    {
        if (process != null)
        {
            try { return process.MainModule.FileName; }
            catch (System.ComponentModel.Win32Exception) { }
            catch (InvalidOperationException) { }
            catch (NotSupportedException) { }
        }
        return FindPhotoshop();
    }

    static string ReadPanelVersion(Process process)
    {
        try
        {
            var path = PhotoshopProcessPath(process);
            var info = String.IsNullOrEmpty(path) ? null : FileVersionInfo.GetVersionInfo(path);
            if (info == null) return "";
            var storage = Path.Combine(UserUxp, "PluginsStorage", "PHSP", info.FileMajorPart.ToString());
            var marker = new FileInfo(Path.Combine(storage, "External", PluginId, "PluginData", MarkerName));
            if (!marker.Exists || marker.Length > 32) return "";
            if (process != null)
            {
                DateTime started;
                try { started = process.StartTime.ToUniversalTime(); }
                catch (System.ComponentModel.Win32Exception) { started = DateTime.MinValue; }
                catch (InvalidOperationException) { started = DateTime.MinValue; }
                if (started != DateTime.MinValue && marker.LastWriteTimeUtc < started) return "";
            }
            var text = File.ReadAllText(marker.FullName).Trim();
            Version version;
            return Version.TryParse(text, out version) ? text : "";
        }
        catch (IOException) { return ""; }
        catch (UnauthorizedAccessException) { return ""; }
        catch (ArgumentException) { return ""; }
        catch (System.ComponentModel.Win32Exception) { return ""; }
    }

    static Process FindPhotoshopProcess()
    {
        var candidates = Process.GetProcessesByName("Photoshop");
        Process selected = candidates.FirstOrDefault(p => p.MainWindowHandle != IntPtr.Zero) ?? candidates.FirstOrDefault();
        foreach (var candidate in candidates) if (candidate != selected) candidate.Dispose();
        return selected;
    }

    static string FindPhotoshop()
    {
        using (var key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\Photoshop.exe"))
        {
            var value = key == null ? null : key.GetValue(null) as string;
            if (!String.IsNullOrEmpty(value) && File.Exists(value.Trim('"'))) return value.Trim('"');
        }
        var adobe = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Adobe");
        try
        {
            if (Directory.Exists(adobe))
                return Directory.EnumerateDirectories(adobe, "Adobe Photoshop*")
                    .Select(path => Path.Combine(path, "Photoshop.exe"))
                    .Where(File.Exists)
                    .OrderByDescending(path => FileVersionInfo.GetVersionInfo(path).FileMajorPart)
                    .ThenByDescending(path => path, StringComparer.OrdinalIgnoreCase)
                    .FirstOrDefault() ?? "";
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        return "";
    }

    static Status ReadStatus()
    {
        var system = ReadInstallation(SystemUxp, "$systemPlugins");
        var user = ReadInstallation(UserUxp, "$localPlugins");
        var selected = system.Enabled ? system : user.Enabled ? user : system.Version != null ? system : user;
        var status = new Status {
            Version = Convert.ToString(selected.Version),
            Registered = selected.Enabled,
            PluginState = system.Enabled && user.Enabled && system.Version != user.Version ? "version-conflict" :
                selected.Enabled ? "registered" : selected.Version != null ? "not-registered" :
                system.Present || user.Present ? "incomplete" : "missing",
            SystemVersion = Convert.ToString(system.Version),
            UserVersion = Convert.ToString(user.Version),
            MinimumPhotoshopVersion = Convert.ToString(selected.MinimumPhotoshop),
            PhotoshopPath = "",
            PhotoshopVersion = "",
            LoadedVersion = "",
            RepairVersion = LauncherVersion,
        };
        Version hostVersion = null;
        using (var process = FindPhotoshopProcess())
        {
            status.PhotoshopRunning = process != null;
            try
            {
                status.PhotoshopPath = PhotoshopProcessPath(process);
                hostVersion = ReadPhotoshopVersion(status.PhotoshopPath);
                if (process != null) status.LoadedVersion = ReadPanelVersion(process);
            }
            catch (InvalidOperationException) { }
            catch (System.ComponentModel.Win32Exception) { }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            status.PanelOpened = status.LoadedVersion.Length > 0;
        }
        status.PhotoshopVersion = Convert.ToString(hostVersion);
        if (hostVersion != null && selected.MinimumPhotoshop != null)
            status.PhotoshopCompatible = hostVersion >= selected.MinimumPhotoshop;
        return status;
    }

    static Version ReadPhotoshopVersion(string path)
    {
        if (path == "") return null;
        var info = FileVersionInfo.GetVersionInfo(path);
        return new Version(info.FileMajorPart, info.FileMinorPart, info.FileBuildPart);
    }

    static string DescribeInstallation(Status status)
    {
        switch (status.PluginState)
        {
            case "registered": return "已安装并启用 v" + status.Version;
            case "not-registered": return "已有安装文件 v" + status.Version + "，UXP 登记未启用";
            case "version-conflict": return "系统版 v" + status.SystemVersion + " 与用户版 v" + status.UserVersion + " 同时启用";
            case "incomplete": return "安装文件缺失或无法读取";
            default: return "未安装";
        }
    }

    void RefreshStatus()
    {
        var status = ReadStatus();
        installed.Text = "插件：" + DescribeInstallation(status);
        photoshop.Text = "Photoshop：" + (status.PhotoshopRunning ? "运行中" : status.PhotoshopPath == "" ? "未找到安装" : "未运行");
        if (status.PhotoshopVersion != "") photoshop.Text += " · v" + status.PhotoshopVersion;
        if (status.PhotoshopCompatible == false) photoshop.Text += " · 需要 v" + status.MinimumPhotoshopVersion + " 或更高版本";
        panel.Text = "插件面板：" + (!status.PhotoshopRunning ? "等待 Photoshop 启动" :
            !status.PanelOpened ? "本次会话尚未确认加载" : "本次会话已成功加载 v" + status.LoadedVersion +
            (status.LoadedVersion == status.Version || !status.Registered ? "" : "（与登记版本不同）"));
        open.Text = status.PhotoshopRunning ? "切换到 Photoshop" : "启动 Photoshop";
        open.Enabled = status.PhotoshopRunning || status.PhotoshopPath != "";
        repair.Text = repairing ? repairNote : status.PluginState == "missing" ? "安装插件" : "重新安装插件";
        repair.Enabled = !repairing;
    }

    static bool CheckInstallerHash(string path, string expected)
    {
        if (!File.Exists(path)) return false;
        using (var hash = SHA256.Create())
        using (var input = File.OpenRead(path))
        {
            var actual = BitConverter.ToString(hash.ComputeHash(input)).Replace("-", "");
            return String.Equals(actual, expected, StringComparison.OrdinalIgnoreCase);
        }
    }

    static bool TryReadSha(string shaFile, string fileName, out string expected)
    {
        expected = null;
        try
        {
            var text = File.ReadAllText(shaFile).Trim();
            var match = Regex.Match(text, @"\A([0-9a-fA-F]{64})[ \t]+([^\r\n]+)\z");
            if (!match.Success || match.Groups[2].Value != fileName) return false;
            expected = match.Groups[1].Value;
            return true;
        }
        catch { return false; }
    }

    static void CopyWithProgress(string source, string target, Action<double> report)
    {
        using (var input = File.OpenRead(source))
        using (var output = File.Create(target))
        {
            var buffer = new byte[81920];
            long total = input.Length;
            long done = 0;
            int read;
            while ((read = input.Read(buffer, 0, buffer.Length)) > 0)
            {
                output.Write(buffer, 0, read);
                done += read;
                if (report != null && total > 0) report((double)done / total);
            }
        }
    }

    void SetProgress(string text)
    {
        repairNote = text;
        if (IsDisposed) return;
        if (InvokeRequired)
        {
            try { BeginInvoke(new Action(delegate { if (!IsDisposed) progress.Text = repairNote; })); }
            catch { }
        }
        else progress.Text = text;
    }

    async Task<string> DownloadInstallerAsync()
    {
        var fileName = "WfArtAssistant-" + LauncherVersion + "-Installer.exe";
        var url = ReleaseRoot + "v" + LauncherVersion + "/" + fileName;
        var cache = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "WF美工助手", "InstallerCache");
        Directory.CreateDirectory(cache);
        var installer = Path.Combine(cache, fileName);
        string expected;

        // 1) 共享盘优先：同一份包放在局域网里，直接拷比从公网下 100MB 快几个数量级
        var shareInstaller = Path.Combine(ShareRoot, LauncherVersion, "exe", fileName);
        if (File.Exists(shareInstaller) && TryReadSha(shareInstaller + ".sha256", fileName, out expected))
        {
            if (CheckInstallerHash(installer, expected)) { SetProgress("本机已有同版本安装包，直接安装"); return installer; }
            var copy = installer + ".copying";
            SetProgress("从共享盘复制安装包…");
            try
            {
                CopyWithProgress(shareInstaller, copy, delegate (double fraction)
                {
                    SetProgress("从共享盘复制安装包 " + (int)(fraction * 100) + "%");
                });
                if (!CheckInstallerHash(copy, expected)) throw new InvalidDataException("共享盘上的安装包校验失败，请让管理员重新同步。");
                if (File.Exists(installer)) File.Delete(installer);
                File.Move(copy, installer);
                SetProgress("共享盘安装包已就绪，准备安装");
                return installer;
            }
            finally { try { File.Delete(copy); } catch { } }
        }

        // 2) 公网兜底（共享盘不可达时），带百分比与 10 分钟超时
        ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
        using (var client = new HttpClient { Timeout = TimeSpan.FromMinutes(10) })
        {
            SetProgress("读取官方校验文件…");
            var checksum = await client.GetStringAsync(url + ".sha256").ConfigureAwait(false);
            var match = Regex.Match(checksum.Trim(), @"\A([0-9a-fA-F]{64})[ \t]+([^\r\n]+)\z");
            if (!match.Success || match.Groups[2].Value != fileName)
                throw new InvalidDataException("官方安装包校验文件格式不正确。");
            expected = match.Groups[1].Value;
            if (CheckInstallerHash(installer, expected)) { SetProgress("本机已有同版本安装包，直接安装"); return installer; }

            var download = Path.Combine(cache, Guid.NewGuid().ToString("N") + ".download");
            try
            {
                using (var response = await client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead).ConfigureAwait(false))
                {
                    response.EnsureSuccessStatusCode();
                    var total = response.Content.Headers.ContentLength ?? 0;
                    using (var input = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
                    using (var output = File.Create(download))
                    {
                        var buffer = new byte[81920];
                        long done = 0;
                        int read;
                        while ((read = await input.ReadAsync(buffer, 0, buffer.Length).ConfigureAwait(false)) > 0)
                        {
                            await output.WriteAsync(buffer, 0, read).ConfigureAwait(false);
                            done += read;
                            SetProgress(total > 0
                                ? "下载安装包 " + (int)(done * 100 / total) + "%（" + (done / 1048576) + " / " + (total / 1048576) + " MB）"
                                : "下载安装包 " + (done / 1048576) + " MB");
                        }
                    }
                }
                if (!CheckInstallerHash(download, expected))
                    throw new InvalidDataException("安装包校验失败，请重试。");
                if (File.Exists(installer)) File.Delete(installer);
                File.Move(download, installer);
                SetProgress("下载完成，准备安装");
                return installer;
            }
            finally { try { File.Delete(download); } catch { } }
        }
    }

    bool CanInstallPlugin()
    {
        using (var process = FindPhotoshopProcess())
        {
            if (process == null) return true;
        }
        MessageBox.Show(this, "请保存文档并退出 Photoshop，然后继续安装插件。", Text,
            MessageBoxButtons.OK, MessageBoxIcon.Information);
        return false;
    }

    async Task RepairPluginAsync()
    {
        if (repairing || !CanInstallPlugin()) return;
        repairing = true;
        RefreshStatus();
        try
        {
            var installer = await DownloadInstallerAsync();
            if (IsDisposed || !CanInstallPlugin()) return;
            using (Process.Start(new ProcessStartInfo(installer)
            {
                UseShellExecute = true,
                Verb = "runas",
                Arguments = "/NOCLOSEAPPLICATIONS /NORESTART",
                WorkingDirectory = Path.GetDirectoryName(installer),
            })) { }
            Close();
        }
        catch (Exception error)
        {
            if (error is System.ComponentModel.Win32Exception &&
                ((System.ComponentModel.Win32Exception)error).NativeErrorCode == 1223) return;
            if (!(error is HttpRequestException || error is IOException || error is InvalidDataException || error is UnauthorizedAccessException ||
                error is TaskCanceledException || error is System.ComponentModel.Win32Exception)) throw;
            if (!IsDisposed)
                MessageBox.Show(this, "安装未开始。请检查网络或安装权限后重试。\n\n" + error.Message,
                    Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        finally
        {
            repairing = false;
            if (!IsDisposed) RefreshStatus();
        }
    }

    void ShowDiagnose()
    {
        var report = Diagnose();
        var text = String.Join("\r\n", report.ToArray());
        var form = new Form
        {
            Text = "环境自检",
            ClientSize = new Size(640, 470),
            MinimumSize = new Size(520, 380),
            StartPosition = FormStartPosition.CenterParent,
            Font = Font,
            BackColor = BackColor,
            ForeColor = ForeColor,
        };
        var box = new TextBox
        {
            Multiline = true,
            ReadOnly = true,
            ScrollBars = ScrollBars.Both,
            WordWrap = false,
            Dock = DockStyle.Fill,
            Font = new Font("Consolas", 9),
            BackColor = Color.White,
            ForeColor = Color.FromArgb(24, 32, 50),
            Text = text,
            Margin = Padding.Empty,
        };
        var buttons = new FlowLayoutPanel
        {
            Dock = DockStyle.Bottom,
            Height = 48,
            FlowDirection = FlowDirection.RightToLeft,
            Padding = new Padding(10, 8, 10, 8),
        };
        var close = new Button { Text = "关闭", AutoSize = true, MinimumSize = new Size(84, 30), FlatStyle = FlatStyle.Flat };
        close.Click += delegate { form.Close(); };
        var copy = new Button { Text = "复制结果", AutoSize = true, MinimumSize = new Size(96, 30), FlatStyle = FlatStyle.Flat };
        copy.Click += delegate
        {
            try { Clipboard.SetText(text); copy.Text = "已复制"; }
            catch { copy.Text = "复制失败"; }
        };
        buttons.Controls.Add(close);
        buttons.Controls.Add(copy);
        form.Controls.Add(box);
        form.Controls.Add(buttons);
        form.ShowDialog(this);
    }

    static string Level(string level, string text) { return "[" + level + "] " + text; }

    static bool PortOpen(int port)
    {
        try
        {
            using (var client = new TcpClient())
            {
                var task = client.ConnectAsync("127.0.0.1", port);
                return task.Wait(400) && client.Connected;
            }
        }
        catch { return false; }
    }

    static bool IsAdmin()
    {
        try { return new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator); }
        catch { return false; }
    }

    static List<string> PhotoshopInstalls()
    {
        var found = new List<string>();
        using (var key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\Photoshop.exe"))
        {
            var value = key == null ? null : key.GetValue(null) as string;
            if (!String.IsNullOrEmpty(value))
            {
                value = value.Trim('"');
                if (File.Exists(value)) found.Add(value);
            }
        }
        var roots = new List<string>();
        var programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        var programFilesX86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        if (!String.IsNullOrEmpty(programFiles)) roots.Add(Path.Combine(programFiles, "Adobe"));
        if (!String.IsNullOrEmpty(programFilesX86)) roots.Add(Path.Combine(programFilesX86, "Adobe"));
        foreach (var root in roots)
        {
            try
            {
                if (!Directory.Exists(root)) continue;
                foreach (var path in Directory.EnumerateDirectories(root, "Adobe Photoshop*")
                    .Select(dir => Path.Combine(dir, "Photoshop.exe"))
                    .Where(File.Exists)) found.Add(path);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
        return found.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    }

    static void DiagnoseRoot(List<string> report, string root, string prefix, string label)
    {
        var folder = Path.Combine(root, "Plugins", "External", PluginId);
        if (!Directory.Exists(folder))
        {
            report.Add(Level("WARN", label + "插件目录不存在：" + folder));
            return;
        }
        report.Add(Level("OK", label + "插件目录：" + folder));
        var manifest = ReadJson(Path.Combine(folder, "manifest.json"));
        if (manifest == null)
        {
            report.Add(Level("FAIL", label + "manifest.json 缺失或无法解析（文件损坏或权限不足）。"));
            return;
        }
        var version = TextValue(manifest, "version");
        report.Add(Level("OK", label + "manifest 版本 v" + version));
        var broken = new List<string>();
        foreach (var name in new[] { "index.html", "app.js", "host.js" })
        {
            try
            {
                var file = new FileInfo(Path.Combine(folder, name));
                if (!file.Exists) broken.Add(name + " 缺失");
                else if (file.Length == 0) broken.Add(name + " 为 0 字节");
            }
            catch { broken.Add(name + " 不可读"); }
        }
        if (broken.Count > 0)
            report.Add(Level("FAIL", label + "安装文件不完整：" + String.Join("、", broken.ToArray()) + "；请重新安装。"));
        else
            report.Add(Level("OK", label + "index.html / app.js / host.js 齐全"));

        var data = ReadJson(Path.Combine(root, "PluginsInfo", "v1", "PS.json"));
        object entries;
        IDictionary<string, object> entry = null;
        if (data != null && data.TryGetValue("plugins", out entries) && entries is IEnumerable)
            entry = ((IEnumerable)entries).OfType<IDictionary<string, object>>()
                .FirstOrDefault(e => TextValue(e, "pluginId") == PluginId);
        if (entry == null)
        {
            report.Add(Level("WARN", label + "UXP 里还没有这个插件的登记记录（刚装完通常要启动一次 Photoshop 才登记）。"));
            return;
        }
        var state = TextValue(entry, "status");
        var entryVersion = TextValue(entry, "versionString");
        var entryPath = TextValue(entry, "path");
        if (state != "enabled")
            report.Add(Level("FAIL", label + "插件被禁用（status=" + state + "），到【增效工具】列表里把它打开后重启 Photoshop。"));
        else if (entryVersion != version)
            report.Add(Level("WARN", label + "登记版本 v" + entryVersion + " 与文件版本 v" + version + " 不一致，重新安装一次即可对齐。"));
        else
            report.Add(Level("OK", label + "已登记并启用 v" + entryVersion));
        if (!String.IsNullOrEmpty(entryPath) && entryPath != prefix + "\\External\\" + PluginId)
            report.Add(Level("WARN", label + "登记路径与当前目录不一致：" + entryPath));
    }

    static string WindowsLabel()
    {
        try
        {
            using (var key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion"))
            {
                if (key != null)
                {
                    var product = Convert.ToString(key.GetValue("ProductName"));
                    var display = Convert.ToString(key.GetValue("DisplayVersion"));
                    var build = Convert.ToString(key.GetValue("CurrentBuildNumber"));
                    if (!String.IsNullOrEmpty(product))
                        return product + (String.IsNullOrEmpty(display) ? "" : " " + display) + (String.IsNullOrEmpty(build) ? "" : " · Build " + build);
                }
            }
        }
        catch { }
        return Environment.OSVersion.VersionString;
    }

    static List<string> Diagnose()
    {
        var report = new List<string>();
        var system = ReadInstallation(SystemUxp, "$systemPlugins");
        var user = ReadInstallation(UserUxp, "$localPlugins");
        var minimum = system.MinimumPhotoshop ?? user.MinimumPhotoshop ?? new Version(26, 0, 0);

        report.Add("WF美工助手环境自检 " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " · 启动器 v" + LauncherVersion);
        report.Add(Level("INFO", "系统：" + WindowsLabel() + "（" + (Environment.Is64BitOperatingSystem ? "64 位" : "32 位") + "）"));
        if (!Environment.Is64BitOperatingSystem)
            report.Add(Level("FAIL", "32 位 Windows 无法加载 UXP 插件，需要 64 位系统。"));
        report.Add(Level(IsAdmin() ? "OK" : "WARN", IsAdmin()
            ? "当前以管理员权限运行，可直接修复安装。"
            : "当前不是管理员；修复安装会弹 UAC，必须点【是】才能装上。"));

        var installs = PhotoshopInstalls();
        if (installs.Count == 0)
            report.Add(Level("FAIL", "没有找到 Photoshop.exe（注册表 App Paths 和 Adobe 目录都为空）。"));
        foreach (var path in installs)
        {
            Version version = null;
            try { version = ReadPhotoshopVersion(path); }
            catch { }
            var text = "Photoshop：" + path + " · v" + version;
            var x86 = path.IndexOf("Program Files (x86)", StringComparison.OrdinalIgnoreCase) >= 0;
            if (x86)
                report.Add(Level("FAIL", text + " 是 32 位安装，UXP 需要 64 位 Photoshop。"));
            else if (version != null && version.CompareTo(minimum) < 0)
                report.Add(Level("FAIL", text + " 低于插件要求 v" + minimum + "，面板不会出现在【增效工具】里，需要升级 Photoshop。"));
            else
                report.Add(Level("OK", text + " 满足要求（≥ v" + minimum + "）。"));
        }

        DiagnoseRoot(report, SystemUxp, "$systemPlugins", "系统版：");
        DiagnoseRoot(report, UserUxp, "$localPlugins", "用户版：");
        if (system.Version != null && user.Version != null && system.Version != user.Version)
            report.Add(Level("WARN", "系统版 v" + system.Version + " 与用户版 v" + user.Version + " 同时存在，旧副本可能遮蔽新版；删掉不用的那份再启动 Photoshop。"));

        using (var process = FindPhotoshopProcess())
        {
            if (process == null)
            {
                report.Add(Level("INFO", "Photoshop 未运行；面板加载情况要等 Photoshop 启动后再自检一次。"));
            }
            else
            {
                Version running = null;
                try { running = ReadPhotoshopVersion(PhotoshopProcessPath(process)); }
                catch { }
                var loaded = ReadPanelVersion(process);
                if (loaded == "")
                    report.Add(Level("WARN", "Photoshop 正在运行（v" + running + "），但本次会话没有记录到面板加载：确认已在【增效工具 → WF美工助手】打开面板；列表里若是禁用状态先打开再重启 Photoshop。若 Photoshop 以管理员启动，本启动器也要用管理员权限才能读到面板状态。"));
                else if (system.Version != null && loaded != system.Version.ToString())
                    report.Add(Level("WARN", "面板本次加载的是 v" + loaded + "，磁盘上是 v" + system.Version + "，重启 Photoshop 才会切到新版。"));
                else
                    report.Add(Level("OK", "本次会话面板已加载 v" + loaded + "。"));
            }
        }

        var services = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "WF美工助手", "services");
        report.Add(Level(Directory.Exists(services) ? "OK" : "WARN", Directory.Exists(services)
            ? "本机服务目录：" + services
            : "本机服务未安装（zip / ccx 安装不含服务）：" + services));
        var relay = PortOpen(8791);
        var erp = PortOpen(3215);
        report.Add(Level(relay ? "OK" : "WARN", "织影中转 127.0.0.1:8791 " + (relay ? "可连接" : "未监听：插件 设置 → 本地服务 点【启动服务】")));
        report.Add(Level(erp ? "OK" : "WARN", "ERP 登录态同步 127.0.0.1:3215 " + (erp ? "可连接" : "未监听：插件 设置 → 本地服务 点【启动服务】")));
        var log = Path.Combine(services, "logs", "services.log");
        if (File.Exists(log))
        {
            try
            {
                var last = File.ReadLines(log).LastOrDefault();
                if (!String.IsNullOrEmpty(last)) report.Add(Level("INFO", "服务日志最后一行：" + last));
            }
            catch { }
        }

        var fails = report.Count(line => line.StartsWith("[FAIL]"));
        var warns = report.Count(line => line.StartsWith("[WARN]"));
        report.Add(fails == 0
            ? Level("OK", warns == 0 ? "自检通过：没有发现阻断加载的问题。" : "自检无阻断项，有 " + warns + " 条提醒。")
            : Level("FAIL", "发现 " + fails + " 条会阻断加载的问题，按提示逐条处理；处理不了把这份结果发给管理员。"));
        return report;
    }

    void OpenPhotoshop()
    {
        try
        {
            using (var process = FindPhotoshopProcess())
            {
                if (process != null)
                {
                    var window = process.MainWindowHandle;
                    if (window != IntPtr.Zero)
                    {
                        if (IsIconic(window)) ShowWindowAsync(window, 9);
                        SetForegroundWindow(window);
                    }
                    return;
                }
            }
            var path = FindPhotoshop();
            if (path != "") Process.Start(new ProcessStartInfo(path) { UseShellExecute = true, WorkingDirectory = Path.GetDirectoryName(path) });
        }
        catch (Exception error)
        {
            if (!(error is IOException || error is InvalidOperationException ||
                error is System.ComponentModel.Win32Exception)) throw;
            MessageBox.Show(this, "无法打开 Photoshop：" + error.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        finally { RefreshStatus(); }
    }
}
