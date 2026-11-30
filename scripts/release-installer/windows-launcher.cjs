const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const launcherName = "WfArtAssistant-Launcher.exe";
const launcherDir = "{commonpf}\\WF美工助手";

function buildLauncher(releaseDir, icon, version) {
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) {
        throw new Error("Invalid Windows launcher release version.");
    }
    const framework = path.join(process.env.WINDIR || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319");
    const compiler = process.env.WF_CSC || path.join(framework, "csc.exe");
    if (!fs.existsSync(compiler)) throw new Error("Windows .NET Framework C# compiler not found. Set WF_CSC to csc.exe.");
    const launcher = path.join(releaseDir, launcherName);
    const versionSource = path.join(releaseDir, "LauncherVersion.cs");
    fs.writeFileSync(versionSource, `[assembly: System.Reflection.AssemblyInformationalVersion("${version}")]\n`);
    try {
        execFileSync(compiler, [
            "/nologo", "/target:winexe", "/platform:x64", "/optimize+", "/codepage:65001",
            "/reference:System.Drawing.dll", "/reference:System.Windows.Forms.dll", "/reference:System.Web.Extensions.dll",
            "/reference:System.Net.Http.dll",
            "/win32icon:" + icon, "/out:" + launcher, path.join(__dirname, "Launcher.cs"), versionSource,
        ], { stdio: "inherit" });
    } finally {
        fs.rmSync(versionSource, { force: true });
    }
    return launcher;
}

function launcherEntries(releaseDir) {
    return [
        `Source: "${path.join(releaseDir, launcherName)}"; DestDir: "${launcherDir}"; Flags: ignoreversion`,
        "",
        "[Icons]",
        `Name: "{commondesktop}\\WF美工助手"; Filename: "${launcherDir}\\${launcherName}"; WorkingDir: "${launcherDir}"`,
        `Name: "{autoprograms}\\WF美工助手"; Filename: "${launcherDir}\\${launcherName}"; WorkingDir: "${launcherDir}"`,
        'Name: "{autoprograms}\\WF美工助手 · 启动本地 SAM"; Filename: "{sys}\\WindowsPowerShell\\v1.0\\powershell.exe"; Parameters: "-NoProfile -NoExit -ExecutionPolicy RemoteSigned -File ""{app}\\cloth-engine\\start.ps1"""; WorkingDir: "{app}\\cloth-engine"',
        "",
        "[InstallDelete]",
        'Type: files; Name: "{autoprograms}\\WF美工助手 · 启动 EcomGen.lnk"',
        'Type: files; Name: "{app}\\ecomgen\\start.ps1"',
        'Type: files; Name: "{app}\\ecomgen\\compose.yml"',
        'Type: dirifempty; Name: "{app}\\ecomgen"',
        "",
        "[Run]",
        `Filename: "${launcherDir}\\${launcherName}"; Description: "打开 WF 美工助手启动器"; Flags: postinstall nowait skipifsilent runasoriginaluser`,
    ];
}

module.exports = { buildLauncher, launcherEntries };
