/**
 * 本机剪贴板图片读取服务（127.0.0.1:3216）。
 *
 * 为什么要单独起一个服务：Photoshop UXP 面板的网页层拿不到系统剪贴板里的图片
 * （clipboardData 只有文本），而 Windows 剪贴板图片要 STA 线程 + .NET 才能取。
 * 所以这里用 node 拉起 powershell 取图，插件再用 fetch 读回来。
 *
 * GET /healthz -> { ok: true }
 * GET /image   -> { ok: true, base64, mimeType, source } | { ok: false, reason }
 * 只监听 127.0.0.1，不落盘、不缓存，取完即返回。
 */
const http = require("http");
const os = require("os");
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const PORT = Number(process.env.WF_CLIPBOARD_PORT || 3216);
const HOST = "127.0.0.1";
const PS = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

/* 输出：OK|<base64> 或 OKFILE|<base64>|mime 或 NO */
const PS_SCRIPT = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Windows.Forms",
    "Add-Type -AssemblyName System.Drawing",
    "$out=''",
    "try{$img=[System.Windows.Forms.Clipboard]::GetImage()}catch{$img=$null}",
    "if($img -ne $null){$p=Join-Path $env:TEMP ('wf-clip-'+[guid]::NewGuid().ToString('N')+'.png');$img.Save($p,[System.Drawing.Imaging.ImageFormat]::Png);$img.Dispose();$b=[System.IO.File]::ReadAllBytes($p);Remove-Item -LiteralPath $p -ErrorAction SilentlyContinue;$out='OK|'+[Convert]::ToBase64String($b);Write-Output $out;exit 0}",
    "try{$files=[System.Windows.Forms.Clipboard]::GetFileDropList()}catch{$files=$null}",
    "if($files -ne $null -and $files.Count -gt 0){$f=$files[0];if($f -match '\\.(png|jpg|jpeg|webp|bmp)$'){$ext=$matches[1].ToLower();if($ext -eq 'jpg'){$ext='jpeg'};$b=[System.IO.File]::ReadAllBytes($f);$out='OKFILE|'+[Convert]::ToBase64String($b)+'|image/'+$ext;Write-Output $out;exit 0}}",
    "Write-Output 'NO'",
].join(";");

/* 从字节里读宽高：只用于让预览保持比例，读不到就返回 0 */
function imageSize(buffer) {
    try {
        if (buffer.length > 24 && buffer[0] === 0x89 && buffer[1] === 0x50) {
            return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
        }
        if (buffer[0] === 0xff && buffer[1] === 0xd8) {
            let offset = 2;
            while (offset < buffer.length - 9) {
                if (buffer[offset] !== 0xff) { offset += 1; continue; }
                const marker = buffer[offset + 1];
                const length = buffer.readUInt16BE(offset + 2);
                if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
                    return { width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5) };
                }
                offset += 2 + length;
            }
        }
    } catch (_) { /* 解析失败不影响取图 */ }
    return { width: 0, height: 0 };
}

function readClipboard() {
    return new Promise((resolve) => {        execFile(PS, ["-Sta", "-NoProfile", "-NonInteractive", "-Command", PS_SCRIPT],
            { timeout: 15000, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
            (error, stdout, stderr) => {
                if (error) return resolve({ ok: false, reason: (stderr || error.message || "读取剪贴板失败").toString().trim().slice(0, 300) });
                const line = String(stdout || "").trim().split(/\r?\n/).filter(Boolean).pop() || "";
                if (line.startsWith("OK|")) {
                    const b64 = line.slice(3);
                    const dims = imageSize(Buffer.from(b64, "base64"));
                    return resolve({ ok: true, base64: b64, mimeType: "image/png", source: "clipboard-image", width: dims.width, height: dims.height });
                }
                if (line.startsWith("OKFILE|")) {
                    const rest = line.slice(7);
                    const cut = rest.lastIndexOf("|");
                    const b64 = rest.slice(0, cut);
                    const dims = imageSize(Buffer.from(b64, "base64"));
                    return resolve({ ok: true, base64: b64, mimeType: rest.slice(cut + 1) || "image/png", source: "clipboard-file", width: dims.width, height: dims.height });
                }
                if (line === "NO") return resolve({ ok: false, reason: "剪贴板里没有图片" });
                return resolve({ ok: false, reason: "剪贴板返回内容无法识别" });
            });
    });
}

const server = http.createServer(async (req, res) => {
    const send = (status, body) => {
        res.writeHead(status, {
            "Content-Type": "application/json; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store",
        });
        res.end(JSON.stringify(body));
    };
    const url = new URL(req.url || "/", "http://" + HOST);
    if (req.method === "OPTIONS") return send(204, {});
    if (url.pathname === "/healthz") return send(200, { ok: true });
    if (url.pathname === "/image") {
        const result = await readClipboard();
        return send(result.ok ? 200 : 404, result);
    }
    return send(404, { ok: false, reason: "not found" });
});

server.on("error", (error) => {
    const logDir = path.join(__dirname, "logs");
    try {
        fs.mkdirSync(logDir, { recursive: true });
        fs.appendFileSync(path.join(logDir, "clipboard-agent.err.log"),
            "[" + new Date().toISOString() + "] " + error.message + "\n", "utf8");
    } catch (_) { /* 日志失败不影响进程 */ }
});

server.listen(PORT, HOST, () => {
    // 启动日志由 start-services.ps1 重定向承接，这里保持静默
});
