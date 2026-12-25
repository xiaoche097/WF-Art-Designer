/**
 * 沃芙 ERP 取码 —— 插件内直连实现（替代本机 python erp_bridge_server.py / 3213）。
 *
 * 链路与口径完全对齐原桥：
 *   /modelproductspu/index -> /modelskcdocument/getDocumentList -> /modelskcdocument/info
 *   -> /modelsize/info（尺码表）-> /productspu/index + /productspu/info（在售尺码）
 * 丢弃「拉量」参考行；无英文部位名的行丢弃；CM 按 /2.54 转英寸保留 1 位。
 *
 * 登录：账号密码 + 图形验证码（验证码由面板展示给用户手填，插件不做 OCR）。
 * 处理过的账号密码与 access_token 存放在插件数据目录 wf-erp/erp-state.json。
 */
const uxp = require("uxp");
const storage = uxp.storage;
const fs = storage.localFileSystem;
const formats = storage.formats;

const BASE = "https://erp.gzwfkj.com/prod-api";
const INCH = 2.54;
const TIMEOUT_MS = 20000;
const STATE_FOLDER = "wf-erp";
const STATE_FILE = "erp-state.json";

/* 拉量参考行判定：中文部位名含「拉量」即丢弃 */
const STRETCH_KEYWORD = "拉量";
/* 上衣/裙子部位强归属词（命中即定上衣段） */
const TOP_CN_KEYS = ["衣长", "裙长", "中长", "肩宽", "胸围", "胸", "袖", "袖口", "袖肥",
    "领", "帽", "脚围", "下摆", "腰节"];
const TOP_EN_KEYS = ["shoulder", "bust", "sleeve", "cuff", "neck", "hem", "bicep"];
/* 裤子部位强归属词（命中即定裤子段） */
const PANTS_CN_KEYS = ["裤长", "臀围", "脾围", "大腿围", "大腿", "膝围", "裤脚口", "裤脚",
    "脚口", "前浪", "后浪", "内长", "腰头", "侧袋", "腰绳", "臀", "裆"];
const PANTS_EN_KEYS = ["hips", "thigh", "leg opening", "front rise", "inseam", "rise"];

function bridgeError(code, msg) {
    const error = Error(msg);
    error.bridgeCode = code;
    return error;
}

/* ---------- 本机状态存取 ---------- */
async function stateFolder() {
    const dataFolder = await fs.getDataFolder();
    try {
        const entry = await dataFolder.getEntry(STATE_FOLDER);
        if (entry && entry.isFolder !== false) return entry;
    } catch (_) { /* 不存在则新建 */ }
    return dataFolder.createFolder(STATE_FOLDER);
}

export async function readErpState() {
    try {
        const folder = await stateFolder();
        const file = await folder.getEntry(STATE_FILE);
        if (!file || file.isFile === false) return {};
        const text = await file.read({ format: formats.utf8 });
        return text ? (JSON.parse(text) || {}) : {};
    } catch (_) {
        return {};
    }
}

async function writeErpState(patch) {
    const folder = await stateFolder();
    let current = {};
    try {
        const file = await folder.getEntry(STATE_FILE);
        if (file && file.isFile !== false) current = JSON.parse(await file.read({ format: formats.utf8 })) || {};
    } catch (_) { current = {}; }
    const next = Object.assign({}, current, patch);
    const file = await folder.createFile(STATE_FILE, { overwrite: true });
    await file.write(JSON.stringify(next, null, 2), { format: formats.utf8 });
    return next;
}

/* ---------- ERP 请求 ---------- */
function bearer(token) {
    if (!token) return "";
    return token.startsWith("Bearer ") ? token : "Bearer " + token;
}

async function erpRequest(path, options = {}) {
    const { method = "GET", body, contentType, token } = options;
    const headers = { Accept: "application/json", "User-Agent": "wf-art-assistant/erp" };
    if (token) headers.Authorization = bearer(token);
    if (contentType) headers["Content-Type"] = contentType;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
        const response = await fetch(BASE + path, {
            method, headers, body, signal: controller.signal, redirect: "error",
        });
        const text = await response.text();
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch (_) { json = null; }
        if (!response.ok) {
            const error = bridgeError(response.status, "ERP 请求失败 HTTP " + response.status);
            error.body = json;
            throw error;
        }
        /* ERP 登录失效时 HTTP 仍是 200，只在业务 code 里给 401/403；不识别就会被误报成「未找到款号」 */
        const bodyCode = Number(json && json.code);
        if (bodyCode === 401 || bodyCode === 403) {
            const error = bridgeError(bodyCode, String((json && json.msg) || "请登录"));
            error.body = json;
            throw error;
        }
        return json;
    } catch (error) {
        if (error.name === "AbortError") throw bridgeError(504, "ERP 请求超时，请检查网络");
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

function multipartBody(fields) {
    const boundary = "----wfw" + Date.now().toString(16) + Math.random().toString(16).slice(2);
    const parts = Object.keys(fields).map(key =>
        "--" + boundary + "\r\nContent-Disposition: form-data; name=\"" + key + "\"\r\n\r\n" + fields[key] + "\r\n");
    return {
        body: parts.join("") + "--" + boundary + "--\r\n",
        contentType: "multipart/form-data; boundary=" + boundary,
    };
}

const enc = params => Object.keys(params)
    .map(key => encodeURIComponent(key) + "=" + encodeURIComponent(params[key])).join("&");

/* ---------- 对外：登录态 / 验证码 / 登录 / 令牌 ---------- */
export async function erpStatus() {
    const state = await readErpState();
    return {
        ok: true,
        hasToken: !!state.accessToken,
        hasCred: !!state.username,
        username: state.username || "",
        savedAt: state.savedAt || 0,
    };
}

export async function erpCaptcha() {
    const json = await erpRequest("/captcha");
    const data = (json && json.data) || {};
    const raw = String(data.captcha || "");
    if (!raw) throw bridgeError(502, "ERP 未返回验证码图片");
    return {
        ok: true,
        key: String(data.key || ""),
        image: raw.startsWith("data:") ? raw : "data:image/png;base64," + raw,
    };
}

export async function erpLogin(payload = {}) {
    const username = String(payload.username || "").trim();
    const password = String(payload.password || "");
    const captcha = String(payload.captcha || "").trim();
    const key = String(payload.key || "").trim();
    const remember = payload.remember !== false;
    if (!username || !password) return { ok: false, error: "请填写 ERP 账号和密码" };
    if (!captcha || !key) return { ok: false, error: "请先填写验证码" };
    const request = multipartBody({ username, password, captcha, key, remember: "1" });
    try {
        const json = await erpRequest("/login", { method: "POST", body: request.body, contentType: request.contentType });
        const data = (json && json.data) || {};
        const token = data.access_token || "";
        if ((json && (json.code === 0 || json.code === 200)) && token) {
            await writeErpState({
                username,
                password: remember ? password : "",
                accessToken: token,
                refreshTime: data.refresh_time || "",
                savedAt: Date.now(),
            });
            return { ok: true, loggedIn: true, username };
        }
        return { ok: false, error: String((json && json.msg) || "登录失败，请重试") };
    } catch (error) {
        if (error.bridgeCode === 401 || error.bridgeCode === 403) {
            return { ok: false, error: "登录被拒绝（HTTP " + error.bridgeCode + "）" };
        }
        return { ok: false, error: error.message || String(error) };
    }
}

/* ---------- 对外：扫码登录态同步（读取本机浏览器缓存，由 3215 小服务提供） ---------- */
const SYNC_AGENT = "http://127.0.0.1:3215";

export async function erpSyncScan() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
        const response = await fetch(SYNC_AGENT + "/token", { signal: controller.signal });
        const text = await response.text();
        let body = null;
        try { body = text ? JSON.parse(text) : null; } catch (_) { body = null; }
        if (!response.ok || !body || !body.ok || !body.token) {
            const raw = (body && body.error) || "浏览器里没有可用的 ERP 登录态";
            const hint = /没有可用|未找到|找不到|no token/i.test(raw)
                ? "（先在本机 Chrome 或 Edge 打开 erp.gzwfkj.com 登录一次，再点【我的已扫码，同步登录态】）"
                : "";
            return {
                ok: false,
                checked: (body && body.checked) || 0,
                error: raw + hint,
            };
        }
        const token = String(body.token);
        await writeErpState({ accessToken: token, refreshTime: "", savedAt: Date.now() });
        return { ok: true, hasToken: true, exp: body.exp || 0, source: body.source || "", token: token };
    } catch (error) {
        const aborted = error && error.name === "AbortError";
        return {
            ok: false,
            needAgent: true,
            error: aborted
                ? "同步超时：本地登录态同步服务（3215）无响应"
                : "本地登录态同步服务（3215）未启动：到 设置 → 本地服务 点【启动服务】",
        };
    } finally {
        clearTimeout(timer);
    }
}

export async function erpSaveToken(payload = {}) {
    let token = String(payload.token || "").trim();
    if (!token) return { ok: false, error: "请粘贴浏览器里的 access_token" };
    if (token.startsWith("Bearer ")) token = token.slice(7).trim();
    if (token.length < 20) return { ok: false, error: "令牌格式不对，请重新复制" };
    await writeErpState({ accessToken: token, refreshTime: payload.refreshTime || "", savedAt: Date.now() });
    return { ok: true, hasToken: true };
}

/* ---------- 对外：取码 ---------- */
export async function erpSize(payload = {}) {
    const spu = String(payload.spu || "").trim();
    if (!spu) return { ok: false, error: "请填写款号" };
    const state = await readErpState();
    const token = String(payload.token || state.accessToken || "").trim();
    if (!token) return { ok: false, needLogin: true, error: "未登录 ERP" };
    try {
        return Object.assign({ ok: true }, await fetchSize(spu, token));
    } catch (error) {
        if (error.bridgeCode === 401) return { ok: false, needLogin: true, error: "ERP 登录已过期（业务 code=401，请登录），请重新登录" };
        if (error.bridgeCode === 403) return { ok: false, needLogin: true, error: "ERP 拒绝访问（403），请重新登录" };
        if (error.bridgeCode) return { ok: false, code: error.bridgeCode, error: error.message };
        return { ok: false, error: error.message || String(error) };
    }
}

/* ---------- 内部：取码实现 ---------- */
const toInch = cm => {
    const value = Number(cm);
    return Number.isFinite(value) ? Math.round(value / INCH * 10) / 10 : null;
};

function segOf(en, cn, current) {
    const cnText = String(cn || "").trim().toLowerCase();
    const enText = String(en || "").trim().toLowerCase();
    if (PANTS_CN_KEYS.some(key => cnText.includes(key)) || PANTS_EN_KEYS.some(key => enText.includes(key))) return "pants";
    if (TOP_CN_KEYS.some(key => cnText.includes(key)) || TOP_EN_KEYS.some(key => enText.includes(key))) return "top";
    return current;
}

async function fetchAvailableSizes(spu, token) {
    try {
        const listing = await erpRequest("/productspu/index", {
            method: "POST",
            body: JSON.stringify({ spu, pageNum: 1, pageSize: 100 }),
            contentType: "application/json",
            token,
        });
        const rows = (listing && listing.data) || [];
        if (!rows.length) return { sizes: [], shopId: null };
        const shopId = rows[0].id;
        if (shopId === undefined || shopId === null) return { sizes: [], shopId: null };
        const detail = await erpRequest("/productspu/info?" + enc({ id: shopId }), { token });
        const groups = (detail && detail.data) || [];
        const sizes = new Set();
        for (const group of groups) {
            for (const sku of (group.skus || [])) {
                for (const item of (sku.sku_detail || [])) {
                    const size = String(item.size || "").trim();
                    if (size) sizes.add(size.toUpperCase());
                }
            }
        }
        return { sizes: Array.from(sizes).sort(), shopId };
    } catch (_) {
        return { sizes: [], shopId: null };
    }
}

async function fetchSize(spu, token) {
    /* 1) 按平台 SPU 命中产品 */
    const hit = await erpRequest("/modelproductspu/index?" + enc({ product_spu: spu }), { token });
    if (!hit || (hit.code !== 0 && hit.code !== 200) || !(hit.data && hit.data.length)) {
        throw bridgeError(404, "未找到款号 " + spu + "，请核对平台码是否正确");
    }
    const product = hit.data[0];
    const modelSpu = product.model_spu;
    const category = product.category_info || {};
    const productInfo = {
        category_parent: String(category.parent_name || "").trim(),
        category_name: String(category.name || "").trim(),
        crowd_desc: String(product.crowd_desc || "").trim(),
        fabric: String(product.fabric || "").trim(),
        is_suit: product.is_suit || "",
        is_suit_desc: String(product.is_suit_desc || "").trim(),
    };

    /* 2) 制单列表 -> 第一条制单 */
    const docList = await erpRequest("/modelskcdocument/getDocumentList?" + enc({ model_spu: modelSpu }), { token });
    const docs = (docList && docList.data) || [];
    if (!docs.length) throw bridgeError(404, "款号 " + modelSpu + " 下没有生产制单");
    const skcId = docs[0].id;

    /* 3) 制单详情 -> 尺码表 id */
    const docInfo = await erpRequest("/modelskcdocument/info?" + enc({ skc_document_id: skcId }), { token });
    const sizeId = (docInfo && docInfo.data && docInfo.data.model_size_id) || "";
    if (!sizeId) throw bridgeError(404, "该制单未关联尺码表");

    /* 4) 尺码表明细 */
    const sizeInfo = await erpRequest("/modelsize/info?" + enc({ id: sizeId }), { token });
    const detail = (sizeInfo && sizeInfo.data) || {};
    const sizeValues = String(detail.size_values || "").split(",").filter(Boolean);
    const matching = {};
    for (const item of (detail.size_matching || [])) matching[item.letter] = item;
    const label = letter => {
        const match = matching[letter];
        const desc = match && Array.isArray(match.number_desc)
            ? match.number_desc.filter(value => value !== "").join("-") : "";
        return letter + (desc ? " (" + desc + ")" : "");
    };

    /* 套装上衣/裤子部位可能分属不同 package，合并全部 package_info */
    const packageInfo = [];
    for (const pack of (detail.package_list || [])) {
        if (pack && pack.package_info) packageInfo.push(...pack.package_info);
    }

    const topRows = [];
    const pantsRows = [];
    const skipped = [];
    let currentSeg = "top";
    for (const part of packageInfo) {
        const cn = String(part.position_desc || "").trim();
        const en = String(part.position_desc_en || "").trim();
        if (cn.includes(STRETCH_KEYWORD)) { skipped.push(en || cn); continue; }
        /* 只保留带英文部位名的行；英文名空缺的行一律丢弃，不用中文兜底 */
        if (!en) { skipped.push(cn); continue; }
        const bySize = {};
        for (const cell of (part.code_expansion || [])) bySize[cell.size] = cell.val;
        const row = {
            part: en,
            part_cn: cn,
            measure: part.measure || "",
            values: sizeValues.map(value => toInch(bySize[value])),
            allowance: part.allowance || "",
        };
        currentSeg = segOf(en, cn, currentSeg);
        if (currentSeg === "pants") pantsRows.push(row);
        else topRows.push(row);
    }

    const listing = await fetchAvailableSizes(spu, token);

    return {
        model_spu: modelSpu,
        codon_size: detail.codon_size || "",
        product: productInfo,
        sizes: sizeValues.map(label),
        available: listing.sizes,
        skc_doc_id: skcId,
        shop_id: listing.shopId,
        rows: topRows,
        sections: {
            top: { label: "上衣 (TOP)", rows: topRows },
            pants: { label: "裤子 (PANTS)", rows: pantsRows },
        },
        skipped,
    };
}
