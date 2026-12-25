/**
 * 本机服务（织影中转 8791 / ERP 登录态同步 3215）
 * 服务本体由安装包放到 C:\ProgramData\WF美工助手\services，插件只做探测、启动、写配置。
 *
 * 注意：UXP 宿主 bundle 里没有 Node 的 fs/path，只能用 UXP 自己的 localFileSystem 判存在。
 */
const storage = require("uxp").storage;
const shell = require("uxp").shell;
const lfs = storage.localFileSystem;

const RELAY_PORT = 8791;
const ERP_PORT = 3215;

function servicesDir() {
    // 安装器把服务放到 ProgramData（全机器共用、授予 Users 修改权限），避开提权写个人目录导致的路径错位
    const base = process.env.ProgramData || "C:\\ProgramData";
    return base + "\\WF美工助手\\services";
}

async function fileExists(absPath) {
    const forward = String(absPath).replace(/\\/g, "/");
    // UXP 文档用 file:/C:/...，也有环境接受 file:///；两种都试一次
    for (const url of ["file:/" + forward, "file:///" + forward]) {
        try {
            await lfs.getEntryWithUrl(url);
            return true;
        } catch (_) { /* 换下一种写法 */ }
    }
    return false;
}

async function probe(url, timeoutMs = 2500) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(url, { signal: controller.signal, headers: { "cache-control": "no-cache" } });
        const text = await response.text();
        let json = null;
        try { json = JSON.parse(text); } catch (_) { /* 非 JSON 也算通 */ }
        return { ok: response.ok, status: response.status, json };
    } catch (error) {
        return { ok: false, error: String((error && error.message) || error) };
    } finally {
        clearTimeout(timer);
    }
}

async function openScript(baseName) {
    const dir = servicesDir();
    const candidates = [dir + "\\" + baseName + ".vbs", dir + "\\" + baseName + ".cmd"];
    const errors = [];
    for (const file of candidates) {
        if (!(await fileExists(file))) {
            errors.push(file + " 不存在");
            continue;
        }
        try {
            await shell.openPath(file);
            return { ok: true, path: file };
        } catch (error) {
            errors.push(file + " 被拒绝：" + String((error && error.message) || error));
        }
    }
    throw Error("启动失败。" + errors.join("；") + "。首次点击会弹一次权限确认，请点允许；仍失败请重装 2.4.77 以上安装包。");
}

async function openVbs(name) {
    return openScript(name.replace(/\.vbs$/i, ""));
}

export async function localServiceStatus() {
    const dir = servicesDir();
    const health = await probe(`http://127.0.0.1:${RELAY_PORT}/healthz`);
    const admin = health.ok ? await probe(`http://127.0.0.1:${RELAY_PORT}/admin/status`) : { ok: false };
    const erp = await probe(`http://127.0.0.1:${ERP_PORT}/status`);
    const installed = await fileExists(dir + "\\start-services.vbs");
    return {
        ok: true,
        dir,
        installed,
        relay: {
            port: RELAY_PORT,
            running: !!health.ok,
            username: (admin.json && admin.json.username) || "",
            baseUrl: (admin.json && admin.json.baseUrl) || "",
            token: (admin.json && admin.json.token) || (health.json && health.json.token) || "none",
        },
        erp: { port: ERP_PORT, running: !!erp.ok },
    };
}

export async function localServiceStart() {
    await openVbs("start-services.vbs");
    return { ok: true, note: "已触发启动，几秒后刷新状态" };
}

export async function localServiceStop() {
    await openVbs("stop-services.vbs");
    return { ok: true, note: "已触发停止" };
}

export async function localServiceRelayConfig(payload = {}) {
    const body = {
        baseUrl: String(payload.baseUrl || "").trim(),
        fileBase: String(payload.fileBase || "").trim(),
        username: String(payload.username || "").trim(),
        password: String(payload.password || ""),
        verify: payload.verify !== false,
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
        const response = await fetch(`http://127.0.0.1:${RELAY_PORT}/admin/config`, {
            method: "POST",
            signal: controller.signal,
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        });
        const json = await response.json().catch(() => null);
        if (!json) return { ok: false, error: "中转没有返回数据（是否未运行？）" };
        return json;
    } catch (error) {
        return { ok: false, error: "中转未运行或拒绝请求：" + String((error && error.message) || error) };
    } finally {
        clearTimeout(timer);
    }
}

export async function localServiceOpenFolder() {
    const dir = servicesDir();
    for (const file of [dir + "\\打开服务目录.lnk", dir + "\\打开服务目录.cmd"]) {
        if (!(await fileExists(file))) continue;
        try {
            await shell.openPath(file);
            return { ok: true, path: dir };
        } catch (_) { /* 试下一个入口 */ }
    }
    try {
        await shell.openPath(dir);
        return { ok: true, path: dir };
    } catch (error) {
        throw Error("无法打开目录：" + dir + "。可手动在资源管理器里打开。");
    }
}
