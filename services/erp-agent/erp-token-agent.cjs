/**
 * ERP 扫码登录态同步小服务（127.0.0.1:3215）
 *
 * 背景：沃芙 ERP 的扫码登录是钉钉单点（state=DD）。钉钉授权后 ERP 后端用 code 换
 * access_token，并把令牌放进跳转地址：https://erp.gzwfkj.com/login?access_token=<JWT>；
 * 前端再把 "Bearer <JWT>" 存进 localStorage 的 access_token。插件收不到钉钉回调，
 * 也就没法自己显示/接收二维码，所以扫码仍在浏览器里完成，这里负责"把刚扫码拿到的
 * 登录态同步进插件"。
 *
 * 关键约束：ERP 是单会话绑定，旧令牌会被新登录顶掉。因此这里不猜令牌，而是把候选
 * 逐个拿去打一次 ERP 接口，只返回真正可用的那条。
 *
 * 接口（仅 127.0.0.1）：
 *   GET /status -> { ok, sources:[...], valid:{exp,source} }
 *   GET /token  -> { ok, token, exp, source, candidates } | 4xx { ok:false, error }
 */
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PORT = 3215;
const ERP = "https://erp.gzwfkj.com/prod-api";
/* 探针：未登录返回 code=401，登录后返回 code=0/其它业务码，用它判定令牌真伪 */
const PROBE = ERP + "/modelproductspu/index?product_spu=__probe__";
const TIMEOUT_MS = 12000;

const local = os.homedir();

/** 枚举浏览器所有 profile（Default / Profile 1 / Profile 2 ...），避免用户换了 profile 就取不到 */
function profileDirs(userData) {
    const dirs = [];
    try {
        for (const name of fs.readdirSync(userData)) {
            if (name !== "Default" && !/^Profile \d+$/.test(name)) continue;
            dirs.push({ profile: name, dir: path.join(userData, name) });
        }
    } catch (_) { }
    return dirs;
}

function buildSources() {
    const browsers = [
        { tag: "chrome", userData: path.join(local, "AppData/Local/Google/Chrome/User Data") },
        { tag: "edge", userData: path.join(local, "AppData/Local/Microsoft/Edge/User Data") },
    ];
    const list = [];
    for (const browser of browsers) {
        for (const profile of profileDirs(browser.userData)) {
            list.push({ name: browser.tag + ":" + profile.profile + ":history", file: path.join(profile.dir, "History") });
            list.push({ name: browser.tag + ":" + profile.profile + ":storage", file: path.join(profile.dir, "Local Storage/leveldb") });
        }
    }
    return list;
}

const SOURCES = buildSources();

const JWT = /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;

function jwtExp(token) {
    try {
        const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
        const json = Buffer.from(part + "===".slice((part.length + 3) % 4), "base64").toString("utf8");
        return Number(JSON.parse(json).exp || 0) * 1000 || 0;
    } catch (_) {
        return 0;
    }
}

/** 只认沃芙 ERP 自己的令牌，避免把 Adobe/钉钉等别的 JWT 当成登录态 */
function isErpToken(token) {
    try {
        const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
        const payload = JSON.parse(Buffer.from(part + "===".slice((part.length + 3) % 4), "base64").toString("utf8"));
        if (payload.iss === "jwt_yh") return true;
        return Boolean(payload.deviceId || payload.username) && !payload.client_id;
    } catch (_) {
        return false;
    }
}

/** 复制到临时文件再读，避免浏览器占用 */
function readBytes(file) {
    const temp = path.join(os.tmpdir(), "wf-erp-src-" + process.pid + "-" + Math.random().toString(16).slice(2));
    try {
        fs.copyFileSync(file, temp);
        return fs.readFileSync(temp);
    } catch (_) {
        return null;
    } finally {
        try { fs.unlinkSync(temp); } catch (_) { }
    }
}

function tokensIn(bytes) {
    const out = [];
    /* LevelDB 的块可能被 snappy 压缩，这里做多编码兜底，取不到也只是少几条候选 */
    for (const text of [bytes.toString("latin1"), bytes.toString("utf16le"), bytes.toString("latin1").replace(/\0/g, "")]) {
        const matches = text.match(JWT);
        if (matches) out.push(...matches);
    }
    return out;
}

function harvest() {
    const candidates = [];
    const report = [];
    for (const source of SOURCES) {
        try {
            if (fs.statSync(source.file).isDirectory()) {
                let count = 0;
                for (const name of fs.readdirSync(source.file)) {
                    if (!/\.(ldb|log)$/.test(name)) continue;
                    const bytes = readBytes(path.join(source.file, name));
                    if (!bytes) continue;
                    for (const token of tokensIn(bytes)) { candidates.push({ token, source: source.name }); count++; }
                }
                report.push({ name: source.name, found: count > 0, count });
                continue;
            }
            const bytes = readBytes(source.file);
            if (!bytes) { report.push({ name: source.name, found: false, reason: "读不到" }); continue; }
            const text = bytes.toString("latin1");
            let count = 0;
            for (const pattern of [/access_token=(eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/g,
                /"access_token":"(eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)"/g]) {
                const matches = text.match(pattern);
                if (!matches) continue;
                for (const raw of matches) {
                    const tokenMatch = raw.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
                    if (tokenMatch) { candidates.push({ token: tokenMatch[0], source: source.name }); count++; }
                }
            }
            report.push({ name: source.name, found: count > 0, count });
        } catch (_) {
            report.push({ name: source.name, found: false, reason: "读取异常" });
        }
    }
    /* 去重 + 按 exp 倒序（新令牌优先） */
    const unique = new Map();
    for (const item of candidates) {
        if (!unique.has(item.token)) unique.set(item.token, { token: item.token, exp: jwtExp(item.token), source: item.source });
    }
    const list = [...unique.values()].sort((a, b) => b.exp - a.exp);
    return { list, report };
}

async function probe(token) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
        const response = await fetch(PROBE, {
            headers: { Accept: "application/json", Authorization: "Bearer " + token },
            signal: controller.signal,
        });
        const text = await response.text();
        let body = null;
        try { body = JSON.parse(text); } catch (_) { body = null; }
        return Number((body && body.code) || 0) !== 401;
    } catch (_) {
        return false;
    } finally {
        clearTimeout(timer);
    }
}

async function pickValid() {
    const harvestResult = harvest();
    const now = Date.now();
    const candidates = harvestResult.list
        .filter(item => isErpToken(item.token))
        .filter(item => !item.exp || item.exp > now);
    for (const item of candidates.slice(0, 12)) {
        if (await probe(item.token)) {
            return { valid: item, report: harvestResult.report, total: candidates.length, checked: candidates.indexOf(item) + 1 };
        }
    }
    return { valid: null, report: harvestResult.report, total: candidates.length, checked: Math.min(candidates.length, 12) };
}

function json(response, code, body) {
    const payload = JSON.stringify(body);
    response.writeHead(code, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(payload),
        "Cache-Control": "no-store",
    });
    response.end(payload);
}

const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1:" + PORT);
    if (url.pathname === "/status") {
        return json(response, 200, { ok: true, sources: harvest().report });
    }
    if (url.pathname === "/token") {
        const result = await pickValid();
        if (!result.valid) {
            return json(response, 404, {
                ok: false,
                total: result.total,
                checked: result.checked,
                sources: result.report,
                error: "浏览器缓存里没有可用的 ERP 登录态，请在浏览器完成扫码登录（保持登录状态）后再点「同步登录态」",
            });
        }
        return json(response, 200, {
            ok: true,
            token: result.valid.token,
            exp: result.valid.exp,
            source: result.valid.source,
            candidates: result.total,
            checked: result.checked,
        });
    }
    json(response, 404, { ok: false, error: "not found" });
});

server.listen(PORT, "127.0.0.1", () => {
    console.log("[erp-token-agent] 已启动 http://127.0.0.1:" + PORT);
});
