/* 共享盘更新代理（3217）：UXP 面板读不了 UNC 网络盘，由本机 node 扫描共享盘、带进度复制安装包并启动 */
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

const PORT = Number(process.env.WF_SHARE_PORT || 3217);
const HOST = "127.0.0.1";
const SHARE_ROOT = String(process.env.WF_SHARE_DIR || "\\\\172.21.11.221\\后期部\\美工一组\\美工助手").replace(/[\\/]+$/, "");
const VERSION_RE = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

function log(...args) {
    try {
        const dir = path.join(__dirname, "..", "logs");
        fs.mkdirSync(dir, { recursive: true });
        fs.appendFileSync(path.join(dir, "share-update.log"), `[${new Date().toISOString()}] ${args.join(" ")}\n`);
    } catch (_) { /* 日志失败不影响主流程 */ }
}

function installerPath(version) {
    return path.join(SHARE_ROOT, version, "exe", `WfArtAssistant-${version}-Installer.exe`);
}

function checkVersion(version) {
    const file = installerPath(version);
    try {
        const stat = fs.statSync(file);
        return { version, installerPath: file, size: stat.size, mtime: stat.mtimeMs };
    } catch (_) {
        return null;
    }
}

function scanLatest() {
    let entries;
    try {
        entries = fs.readdirSync(SHARE_ROOT, { withFileTypes: true });
    } catch (error) {
        return { ok: false, error: "共享盘不可达：" + (error && error.message ? error.message : error) };
    }
    const versions = entries
        .filter((item) => item.isDirectory() && VERSION_RE.test(item.name))
        .map((item) => item.name)
        .sort((a, b) => {
            const pa = a.split(".").map(Number);
            const pb = b.split(".").map(Number);
            for (let i = 0; i < 3; i += 1) if (pa[i] !== pb[i]) return pa[i] - pb[i];
            return 0;
        });
    if (!versions.length) return { ok: false, error: "共享盘里还没有版本目录" };
    for (let index = versions.length - 1; index >= 0; index -= 1) {
        const found = checkVersion(versions[index]);
        if (found) return Object.assign({ ok: true, root: SHARE_ROOT, versions }, found);
    }
    return { ok: false, error: "共享盘里没有可用的安装包", versions };
}

const copyState = {
    version: "",
    total: 0,
    copied: 0,
    done: false,
    error: "",
    dest: "",
    running: false,
};

function tempPath(version) {
    return path.join(os.tmpdir(), `wf-art-update-${version}`, `WfArtAssistant-${version}-Installer.exe`);
}

function startCopy(version) {
    if (!VERSION_RE.test(String(version || ""))) throw new Error("版本号不合法");
    const src = installerPath(version);
    if (!fs.existsSync(src)) throw new Error(`共享盘里没有 ${version} 的安装包`);
    const dest = tempPath(version);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    Object.assign(copyState, { version, total: fs.statSync(src).size, copied: 0, done: false, error: "", dest, running: true });
    const readStream = fs.createReadStream(src);
    const writeStream = fs.createWriteStream(dest);
    readStream.on("data", (chunk) => { copyState.copied += chunk.length; });
    readStream.on("error", (error) => { copyState.error = String(error && error.message || error); copyState.running = false; });
    writeStream.on("error", (error) => { copyState.error = String(error && error.message || error); copyState.running = false; });
    writeStream.on("finish", () => {
        copyState.done = true;
        copyState.running = false;
        log("copied", version, copyState.copied);
    });
    readStream.pipe(writeStream);
    return { ok: true, version, total: copyState.total, dest };
}

function json(res, code, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(code, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(body),
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
    });
    res.end(body);
}

const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
    if (req.method === "OPTIONS") {
        res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST", "Access-Control-Allow-Headers": "Content-Type" });
        res.end();
        return;
    }
    try {
        if (req.method === "GET" && url.pathname === "/healthz") return json(res, 200, { ok: true, shareRoot: SHARE_ROOT });
        if (req.method === "GET" && url.pathname === "/check") {
            const version = String(url.searchParams.get("version") || "").replace(/^v/, "").trim();
            if (VERSION_RE.test(version)) {
                const exact = checkVersion(version);
                return json(res, 200, exact ? Object.assign({ ok: true, root: SHARE_ROOT }, exact) : { ok: false, error: `共享盘里没有 ${version} 的安装包`, version });
            }
            return json(res, 200, scanLatest());
        }
        if (req.method === "POST" && url.pathname === "/prepare") {
            let body = "";
            req.on("data", (chunk) => { body += chunk; });
            req.on("end", () => {
                try {
                    const payload = body ? JSON.parse(body) : {};
                    json(res, 200, startCopy(String(payload.version || "")));
                } catch (error) {
                    json(res, 400, { ok: false, error: String(error && error.message || error) });
                }
            });
            return;
        }
        if (req.method === "GET" && url.pathname === "/progress") {
            return json(res, 200, Object.assign({ ok: true }, copyState));
        }
        if (req.method === "POST" && url.pathname === "/run") {
            if (!copyState.done || !copyState.dest || !fs.existsSync(copyState.dest)) {
                return json(res, 409, { ok: false, error: "安装包还没复制完成" });
            }
            const target = copyState.dest;
            execFile("cmd.exe", ["/c", "start", "", target], { windowsHide: true }, (error) => {
                if (error) log("run failed", String(error && error.message || error));
            });
            return json(res, 200, { ok: true, path: target, version: copyState.version });
        }
        return json(res, 404, { ok: false, error: "not found" });
    } catch (error) {
        json(res, 500, { ok: false, error: String(error && error.message || error) });
    }
});

server.listen(PORT, HOST, () => {
    log("listening", PORT, SHARE_ROOT);
    console.log(`share-update listening on http://${HOST}:${PORT}, share=${SHARE_ROOT}`);
});
