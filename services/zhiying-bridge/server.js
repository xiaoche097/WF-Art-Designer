'use strict';
/**
 * 织影 ⇄ Photoshop 本地反向代理 + 桥接服务
 * 单文件、零依赖，直接由 bin/node.exe 运行。
 *
 * 职责：
 *  1. 反向代理上游站点（默认 http://172.21.13.26:3000），把站点变成 http://127.0.0.1:3210 同源
 *  2. 代理图片存储（默认 http://172.21.13.26:10000/ai-images → /__storage/*）
 *  3. 注入 bridge.js 到 HTML，并在文本响应里把上游绝对地址改写成本地地址
 *  4. 提供 /__ps/* 队列接口，供网页 ↔ CEP 面板 ↔ Photoshop 三方传递任务
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { execFile } = require('child_process');

const CFG = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
const PORT = CFG.port || 3210;
const HOST = CFG.host || '127.0.0.1';
const BIND = CFG.bind || '0.0.0.0';
const PUBLIC_HOST = CFG.publicHost || HOST;
const UP = new URL(CFG.upstream);
const STORAGE = new URL(CFG.storage);
const STORAGE_ROUTE = CFG.storageRoute || '/__storage';
const TEMP = path.join(process.env.LOCALAPPDATA || __dirname, 'PSBridge', 'temp');  // 两个桥接共用同一个临时目录，面板切端口素材不丢
const LOG = path.join(__dirname, 'bridge.log');

if (!fs.existsSync(TEMP)) fs.mkdirSync(TEMP, { recursive: true });
const BRIDGE_SRC = fs.readFileSync(path.join(__dirname, 'bridge.js'), 'utf8');

const LOCAL_ORIGIN = `http://${PUBLIC_HOST}:${PORT}`;
const pinyinCache = new Map();

/* 拼音→汉字候选：把 Google Input Tools 的拼音接口转成本地一回，供面板内置输入用 */
function pinyinLookup(q, cb) {
  if (pinyinCache.has(q)) return cb(pinyinCache.get(q));
  const apiUrl = 'https://inputtools.google.com/request?text=' + encodeURIComponent(q) +
    '&itc=zh-t-i0-pinyin&num=7&cp=0&cs=1&ie=utf-8&oe=utf-8';
  let done = false;
  const finish = (list) => {
    if (done) return;
    done = true;
    if (list && list.length) {
      if (pinyinCache.size > 800) pinyinCache.clear();
      pinyinCache.set(q, list);
    }
    cb(list || []);
  };
  const rq = https.get(apiUrl, { timeout: 6000 }, (r2) => {
    let d = '';
    r2.setEncoding('utf8');
    r2.on('data', (c) => { d += c; });
    r2.on('end', () => {
      let list = [];
      try {
        const j = JSON.parse(d);
        list = (j[1] && j[1][0] && j[1][0][1]) || [];
      } catch (e) {}
      finish(list.map(String).slice(0, 7));
    });
  });
  rq.on('error', () => finish([]));
  rq.on('timeout', () => { try { rq.destroy(); } catch (e) {} finish([]); });
}


/* ---------- 状态 ---------- */
const state = {
  queue: [],          // 待 CEP 面板处理的任务
  waiting: [],        // 长轮询中的面板请求
  results: {},        // taskId -> 结果
  panelSeen: 0,       // 面板最近一次心跳
  feed: null,         // 待注入网页的 PS 画布 {id,url,ts}
  seq: 0
};

/* ---------- 工具 ---------- */
function log() {
  const line = `[${new Date().toISOString()}] ` + Array.prototype.join.call(arguments, ' ');
  try { fs.appendFileSync(LOG, line + '\n'); } catch (e) {}
}

function sendJson(res, obj, code) {
  const body = JSON.stringify(obj);
  res.writeHead(code || 200, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    'access-control-allow-private-network': 'true'
  });
  res.end(body);
}

function readBody(req, cb, limit) {
  limit = limit || 120 * 1024 * 1024;
  const chunks = [];
  let size = 0;
  let done = false;
  req.on('data', (c) => {
    size += c.length;
    if (size > limit) {
      if (!done) { done = true; cb(new Error('body too large')); }
      req.destroy();
      return;
    }
    chunks.push(c);
  });
  req.on('end', () => { if (!done) { done = true; cb(null, Buffer.concat(chunks)); } });
  req.on('error', (e) => { if (!done) { done = true; cb(e); } });
}

function nextId(prefix) {
  state.seq += 1;
  return (prefix || 't') + Date.now().toString(36) + state.seq.toString(36);
}

function flushWaiting() {
  while (state.waiting.length && state.queue.length) {
    const w = state.waiting.shift();
    if (w.done) continue;
    w.done = true;
    clearTimeout(w.timer);
    const item = state.queue.shift();
    sendJson(w.res, { item });
  }
}

function enqueue(item) {
  state.queue.push(item);
  flushWaiting();
    log('enqueue', item.id, item.type, item.path || '');
}

function cleanupTemp() {
  const keepMs = (CFG.tempKeepHours || 2) * 3600 * 1000;
  const now = Date.now();
  fs.readdir(TEMP, (err, files) => {
    if (err) return;
    files.forEach((f) => {
      const fp = path.join(TEMP, f);
      fs.stat(fp, (e, st) => {
        if (!e && st.isFile() && now - st.mtimeMs > keepMs) fs.unlink(fp, () => {});
      });
    });
  });
}

/* 真·把图片放进 Windows 剪贴板（CEP 内核的 Clipboard API 在 file:// 下不可用，
   所以借 PowerShell 的 STA 线程调 System.Windows.Forms.Clipboard::SetImage） */
function copyImageToClipboard(file, cb) {
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const safe = String(file).replace(/'/g, "''");
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    "$img = [System.Drawing.Image]::FromFile('" + safe + "')",
    '[System.Windows.Forms.Clipboard]::SetImage($img)',
    '$img.Dispose()',
    "Write-Output 'ZIYING_CLIP_OK'"
  ].join('; ');
  execFile(ps, ['-NoProfile', '-NonInteractive', '-STA', '-Command', script],
    { timeout: 20000, windowsHide: true },
    (e, out, errOut) => {
      if (e) return cb(false, String(errOut || e.message || '复制失败').slice(0, 220));
      if (String(out).indexOf('ZIYING_CLIP_OK') === -1) {
        return cb(false, String(errOut || '剪贴板没有响应').slice(0, 220));
      }
      cb(true);
    });
}

/* ---------- HTTP 抓取 ---------- */
function requestUpstream(base, targetPath, method, headers, cb) {
  const isHttps = base.protocol === 'https:';
  const mod = isHttps ? https : http;
  const h = Object.assign({}, headers);
  delete h['host'];
  delete h['content-length'];
  delete h['accept-encoding'];
  h['accept-encoding'] = 'identity';
  const opts = {
    protocol: base.protocol,
    hostname: base.hostname,
    port: base.port || (isHttps ? 443 : 80),
    method: method,
    path: targetPath,
    headers: h
  };
  const req = mod.request(opts, cb);
  return req;
}

/* ---------- URL 改写 ---------- */
let REWRITES = [];
function buildRewrites() {
  REWRITES = [
    [UP.origin, LOCAL_ORIGIN],
    [STORAGE.host + STORAGE.pathname, `${PUBLIC_HOST}:${PORT}${STORAGE_ROUTE}`],
    ['//' + STORAGE.host + STORAGE.pathname, `//${PUBLIC_HOST}:${PORT}${STORAGE_ROUTE}`]
  ];
}
buildRewrites();

function rewriteText(text) {
  for (let i = 0; i < REWRITES.length; i++) {
    text = text.split(REWRITES[i][0]).join(REWRITES[i][1]);
  }
  return text;
}

/* ---------- CSS 兼容层：把 oklch() 转成 sRGB ----------
   PS 2026 的 CEP 内核是 Chromium 99，不支持 oklch/color-mix，
   站点（Tailwind v4）的调色板全是 oklch，不转换会整片丢色。 */
function linToSrgb(x) {
  if (x <= 0) return 0;
  if (x <= 0.0031308) return 12.92 * x;
  return 1.04 * Math.pow(x, 1 / 2.4) - 0.05;
}

function oklchToSrgb(L, C, H, alpha) {
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l3 = l_ * l_ * l_, m3 = m_ * m_ * m_, s3 = s_ * s_ * s_;
  const r = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
  const g = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
  const bb = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3;
  const to255 = (v) => Math.max(0, Math.min(255, Math.round(linToSrgb(v) * 255)));
  const rgb = [to255(r), to255(g), to255(bb)];
  if (alpha === null || alpha === undefined || alpha >= 1) return `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${Math.max(0, Math.min(1, alpha))})`;
}

function fixCssCompat(css) {
  return css.replace(
    /oklch\(\s*([0-9.]+)(%?)\s+([0-9.]+)\s+([0-9.]+)(?:\s*\/\s*([0-9.]+)(%?))?\s*\)/g,
    (m, lRaw, lPct, cRaw, hRaw, aRaw, aPct) => {
      let L = Number(lRaw);
      if (lPct === '%' || L > 1) L = L / 100;
      const C = Number(cRaw);
      const H = Number(hRaw);
      let alpha = null;
      if (aRaw !== undefined && aRaw !== null && aRaw !== '') {
        alpha = Number(aRaw) * (aPct === '%' ? 0.01 : 1);
      }
      return oklchToSrgb(L, C, H, alpha);
    }
  );
}

function injectBridge(html) {
  const tag = `<script src="${CFG.injectScript || '/__ps/bridge.js'}"></script>`;
  if (html.indexOf('__ps/bridge.js') !== -1) return html;
  if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, tag + '</head>');
  if (/<body[^>]*>/i.test(html)) return html.replace(/<body[^>]*>/i, (m) => m + tag);
  return tag + html;
}

/* ---------- 通用反代 ---------- */
function proxy(req, res, base, targetPath, opts) {
  opts = opts || {};
  const reqHeaders = Object.assign({}, req.headers);
  const up = requestUpstream(base, targetPath, req.method, reqHeaders, (ur) => {
    const ct = String(ur.headers['content-type'] || '');
    const isTexty = /text\/|javascript|json|xml|svg|x-component/.test(ct) ||
      /\.(html|htm|js|mjs|css|json|xml|svg|txt|ts)$/i.test(targetPath.split('?')[0]);

    // 需要改写的文本：整块读入
    if (isTexty && req.method !== 'HEAD' && ur.statusCode !== 204 && ur.statusCode !== 304) {
      const chunks = [];
      ur.on('data', (c) => chunks.push(c));
      ur.on('end', () => {
        let buf = Buffer.concat(chunks);
        const enc = ur.headers['content-encoding'];
        try {
          if (enc === 'gzip') buf = zlib.gunzipSync(buf);
          else if (enc === 'deflate') buf = zlib.inflateSync(buf);
          else if (enc === 'br' && zlib.brotliDecompressSync) buf = zlib.brotliDecompressSync(buf);
        } catch (e) { log('decompress fail', e.message); }

        let text = buf.toString('utf8');
        text = rewriteText(text);
        if (/css/i.test(ct) || /\.css$/i.test(targetPath.split('?')[0])) text = fixCssCompat(text);
        if (/html/i.test(ct)) text = injectBridge(text);

        const out = Buffer.from(text, 'utf8');
        const h = Object.assign({}, ur.headers);
        delete h['content-encoding'];
        delete h['transfer-encoding'];
        delete h['content-length'];
        delete h['etag'];
        h['content-length'] = out.length;
        h['access-control-allow-origin'] = '*';
        h['cache-control'] = 'no-cache';
        res.writeHead(ur.statusCode, h);
        res.end(out);
      });
    } else {
      const h = Object.assign({}, ur.headers);
      h['access-control-allow-origin'] = '*';
      res.writeHead(ur.statusCode, h);
      ur.pipe(res);
    }
  });

  up.on('error', (e) => {
    log('upstream error', e.message, targetPath);
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('上游不可达：' + e.message);
    } else {
      res.end();
    }
  });

  req.pipe(up);
}

/* ---------- 下载到本地 ---------- */
function saveRemote(urlStr, cb) {
  let u;
  try { u = new URL(urlStr); } catch (e) { return cb(new Error('bad url')); }
  const isHttps = u.protocol === 'https:';
  const mod = isHttps ? https : http;
  const ext = (path.extname(u.pathname) || '.png').replace(/[^a-zA-Z0-9.]/g, '') || '.png';
  const name = 'img_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex') + ext;
  const file = path.join(TEMP, name);

  const req = mod.get({
    protocol: u.protocol,
    hostname: u.hostname,
    port: u.port || (isHttps ? 443 : 80),
    path: u.pathname + u.search,
    headers: { 'accept-encoding': 'identity', 'user-agent': 'ZhiYingPSBridge/1.0' }
  }, (r) => {
    if (r.statusCode >= 400) { r.resume(); return cb(new Error('HTTP ' + r.statusCode)); }
    const ws = fs.createWriteStream(file);
    r.pipe(ws);
    ws.on('finish', () => cb(null, file, name));
    ws.on('error', cb);
  });
  req.on('error', cb);
}

function saveDataUrl(dataUrl, cb) {
  const m = /^data:([^;,]+)?(?:;charset=[^;,]+)?;base64,(.*)$/s.exec(String(dataUrl || ''));
  if (!m) return cb(new Error('bad dataUrl'));
  const mime = m[1] || 'image/png';
  const extMap = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };
  const ext = extMap[mime] || '.png';
  const name = 'img_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex') + ext;
  const file = path.join(TEMP, name);
  fs.writeFile(file, Buffer.from(m[2], 'base64'), (err) => cb(err, file, name));
}

/* ---------- 织影云端 API（面板直连，登录态保存在服务端） ---------- */
const API_PREFIX = CFG.apiPrefix || '/api';
const SESSION_FILE = path.join(__dirname, 'session.json');
const RSA_PUB = [
  '-----BEGIN PUBLIC KEY-----',
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAxQb+uaSe6m/Xx7X1/HtO',
  'alhuQdxlx8PMfR/Sr7k7vIj6N5zpwGU5EOVryPhSao35cjnvhfY2YO0z+HAiMP5f',
  'vebuLFVgaHmdwG4VCQQo7u7dQ7tYmqqB1ar95nhpyKK307MYLitN5ssIZIBkqHOk',
  'dP1oGRGdnJ3RnXZiq3knpBw4+R09Iogww98RfEaj0GJ2uQqmiiAimeoht2ze5uWE',
  'xWllzZtu4g/0Bhj71g+piHEet3YIn3cPR02sgEkejs1UMrHsu91IExyWWANPT9Rr',
  'yMB9hwAPKR5ATUyXdb0Mx5kys0gsg6mFSazP7b9+WxUg06hUfNDWgNVeW363NVZu',
  'iQIDAQAB',
  '-----END PUBLIC KEY-----'
].join('\n');

const zp = { token: '', username: '', models: null, modelsAt: 0, jobs: {}, seq: 0, recent: [], lastInput: null };
const RECENT_FILE = path.join(__dirname, 'recent.json');
const LAST_INPUT_FILE = path.join(__dirname, 'last_input.json');

(function loadLastInput() {
  try {
    let raw = fs.readFileSync(LAST_INPUT_FILE, 'utf8').replace(/^\uFEFF/, '');
    const j = JSON.parse(raw);
    if (j && j.local) zp.lastInput = j;
  } catch (e) {}
})();

function saveLastInput(item) {
  zp.lastInput = item;
  try { fs.writeFileSync(LAST_INPUT_FILE, JSON.stringify(item), 'utf8'); } catch (e) {}
}

(function loadRecent() {
  try {
    let raw = fs.readFileSync(RECENT_FILE, 'utf8');
    raw = raw.replace(/^\uFEFF/, '');
    const j = JSON.parse(raw);
    if (Array.isArray(j)) zp.recent = j.slice(0, 10);
  } catch (e) {}
})();

function pushRecent(job) {
  if (job.persisted) return;
  job.persisted = true;
  zp.recent.unshift({
    ts: Date.now(),
    prompt: job.prompt || '',
    modelId: job.modelId || '',
    status: job.status,
    error: job.error || '',
    warning: job.warning || '',
    total: job.total || (job.images || []).length,
    ratio: job.ratio || '',
    res: job.resolution || '',
    count: job.count || job.total || 0,
    bg: job.bg || 'auto',
    inputs: job.inputs || [],
    recordId: job.recordId || '',
    sessionId: job.sessionId || '',
    images: job.images || []
  });
  zp.recent = zp.recent.slice(0, 10);
  try { fs.writeFileSync(RECENT_FILE, JSON.stringify(zp.recent), 'utf8'); } catch (e) {}
}

(function loadSession() {
  try {
    const j = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
    zp.token = j.token || '';
    zp.username = j.username || '';
  } catch (e) {}
})();

function saveSession() {
  try {
    fs.writeFileSync(SESSION_FILE, JSON.stringify({ token: zp.token, username: zp.username }), 'utf8');
  } catch (e) {}
}

function unwrap(j) {
  if (j && typeof j === 'object' && j.success !== undefined && j.data !== undefined) return j.data;
  return j;
}

function apiJson(method, apiPath, bodyObj) {
  return new Promise((resolve, reject) => {
    const payload = bodyObj === undefined ? null : Buffer.from(JSON.stringify(bodyObj), 'utf8');
    const headers = { accept: 'application/json' };
    if (payload) headers['content-type'] = 'application/json';
    if (zp.token) headers.authorization = 'Bearer ' + zp.token;
    const r = requestUpstream(UP, API_PREFIX + apiPath, method, headers, (ur) => {
      const chunks = [];
      ur.on('data', (c) => chunks.push(c));
      ur.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let j = null;
        try { j = JSON.parse(text); } catch (e) {}
        if (ur.statusCode >= 400) {
          const msg = (j && (j.message || j.error)) || 'HTTP ' + ur.statusCode;
          const err = new Error(msg);
          err.status = ur.statusCode;
          err.raw = text.slice(0, 400);
          return reject(err);
        }
        resolve(unwrap(j === null ? text : j));
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

function rsaEncrypt(pw) {
  const key = crypto.createPublicKey(RSA_PUB);
  return crypto.publicEncrypt(
    { key: key, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' },
    Buffer.from(String(pw), 'utf8')
  ).toString('base64');
}

function apiUpload(filePath) {
  return new Promise((resolve, reject) => {
    let buf;
    try { buf = fs.readFileSync(filePath); } catch (e) { return reject(new Error('读不到文件：' + filePath)); }
    const bd = '----zhiyingbridge' + Date.now().toString(16);
    const lower = filePath.toLowerCase();
    const ct = lower.endsWith('.jpg') || lower.endsWith('.jpeg') ? 'image/jpeg'
      : lower.endsWith('.webp') ? 'image/webp' : 'image/png';
    // 站点的 /upload 契约：字段名 files + profile
    const head = Buffer.from(
      '--' + bd + '\r\n' +
      'Content-Disposition: form-data; name="files"; filename="' + path.basename(filePath) + '"\r\n' +
      'Content-Type: ' + ct + '\r\n\r\n', 'utf8');
    const tail = Buffer.from(
      '\r\n--' + bd + '\r\n' +
      'Content-Disposition: form-data; name="profile"\r\n\r\n' +
      'default\r\n' +
      '--' + bd + '--\r\n', 'utf8');
    const body = Buffer.concat([head, buf, tail]);
    const headers = { 'content-type': 'multipart/form-data; boundary=' + bd, 'content-length': body.length };
    if (zp.token) headers.authorization = 'Bearer ' + zp.token;
    const r = requestUpstream(UP, API_PREFIX + '/upload', 'POST', headers, (ur) => {
      const chunks = [];
      ur.on('data', (c) => chunks.push(c));
      ur.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let j = null;
        try { j = JSON.parse(text); } catch (e) {}
        if (ur.statusCode >= 400) return reject(new Error((j && (j.message || j.error)) || 'HTTP ' + ur.statusCode));
        const d = unwrap(j === null ? text : j) || {};
        const first = (d.data && d.data[0]) || (Array.isArray(d) ? d[0] : null) || {};
        const url = first.url || d.url || first.original_url || '';
        if (!url) return reject(new Error('上传未返回地址：' + text.slice(0, 200)));
        resolve({ url: url, thumbnailUrl: first.thumbnailUrl || url });
      });
    });
    r.on('error', reject);
    r.write(body);
    r.end();
  });
}

/* 上游图片地址 → 本地可显示地址（走 /__storage 反代） */
function localImageUrl(u) {
  if (!u) return u;
  const s = String(u);
  const prefix = STORAGE.host + STORAGE.pathname;
  if (s.indexOf(prefix) !== -1) return LOCAL_ORIGIN + STORAGE_ROUTE + s.slice(s.indexOf(prefix) + prefix.length);
  if (s.indexOf(STORAGE.pathname) === 0) return LOCAL_ORIGIN + STORAGE_ROUTE + s.slice(STORAGE.pathname.length);
  if (s.charAt(0) === '/' && s.indexOf('/__storage') !== 0) return LOCAL_ORIGIN + s;
  return s;
}

function zpUuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.random() * 16 | 0;
    const v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}

function modelParamsToObj(list) {
  const o = {};
  (list || []).forEach((p) => { if (p && p.id) o[p.id] = p.defaultValue; });
  return o;
}

function findModel(id) {
  const all = (zp.models || []);
  for (let i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
  return null;
}

function buildGeneratePayload(opts) {
  const gid = 'group-' + zpUuid();
  const nodeIds = (opts.imageUrls || []).map((u, i) => ({
    id: 'node-' + i,
    type: 'image',
    selected: false,
    data: { id: 'node-' + i, type: 'image', url: u, thumbnailUrl: u, uploadStatus: 'done', selected: false }
  }));
  const nodes = [{ id: gid, type: 'group', title: opts.groupTitle || 'G1', selected: false, expanded: true, children: nodeIds }];
  const promptTasks = [{ groupIds: [gid], text: opts.prompt, isAuto: true }];
  const params = Object.assign({}, opts.params || {});
  params.batchSize = Math.max(1, Number(params.batchSize || 1));

  // Nano Banana 全系（2.1 / 3 / …）都走 inputMedia 契约，image_urls 留空；文生图给空列表
  const useInputMedia = /nano-banana/i.test(String(opts.modelId || ''));
  const urls = opts.imageUrls || [];

  const task = {
    clientGroupId: gid,
    groupTitle: opts.groupTitle || 'G1',
    model: opts.modelId,
    provider: opts.provider,
    task_type: 'image',
    prompt: opts.prompt,
    image_urls: useInputMedia ? [] : urls,
    params: params
  };
  if (useInputMedia) task.inputMedia = urls.map((u) => ({ kind: 'image', url: u }));
  return {
    taskSource: 'image_chat',
    sessionId: opts.sessionId,
    workspace: {
      nodes: nodes,
      promptTasks: promptTasks,
      modelId: opts.modelId,
      modelName: opts.modelName || opts.modelId,
      params: Object.assign({}, params),
      task_type: 'image'
    },
    meta: { traceId: zpUuid() },
    tasks: [task]
  };
}

/* 插件固定复用同一个会话，避免站点历史里堆一堆同名「PS 面板」 */
const PS_SESSION_FILE = path.join(__dirname, 'ps_session.json');
let psSessionId = '';

(function loadPsSession() {
  try {
    const j = JSON.parse(fs.readFileSync(PS_SESSION_FILE, 'utf8').replace(/^\uFEFF/, ''));
    psSessionId = (j && j.sessionId) || '';
  } catch (e) {}
})();

function savePsSession(id) {
  psSessionId = id;
  try { fs.writeFileSync(PS_SESSION_FILE, JSON.stringify({ sessionId: id, ts: Date.now() }), 'utf8'); } catch (e) {}
}

async function ensureSession(forceNew) {
  if (!forceNew && psSessionId) {
    try {
      // 用权威接口校验：/generation/session/{id} 404 说明会话已失效
      await apiJson('GET', '/generation/session/' + encodeURIComponent(psSessionId));
      return psSessionId;
    } catch (e) { psSessionId = ''; }
  }
  const d = await apiJson('POST', '/generation/session', { title: 'PS 面板', mode: 'linear' });
  const id = (d && (d.id || d.sessionId)) || (d && d.session && d.session.id);
  if (!id) throw new Error('创建会话失败');
  savePsSession(id);
  log('session created', id);
  return id;
}

function extractResultImages(record) {
  const out = [];
  const groups = (record && record.groups) || (record && record.result && record.result.groups) || [];
  (groups || []).forEach((g) => {
    const imgs = (g && (g.resultImages || g.images)) || [];
    (imgs || []).forEach((im) => {
      if (!im || im.type === 'text') return;
      const u = im.url || im.previewUrl || im.thumbnailUrl;
      if (u) out.push({ url: u, thumbnail: im.thumbnailUrl || im.previewUrl || u });
    });
  });
  const flat = (record && record.result && record.result.images) || [];
  (flat || []).forEach((im) => {
    if (!im || im.type === 'text') return;
    const u = im.url || im.previewUrl || im.thumbnailUrl;
    if (u) out.push({ url: u, thumbnail: im.thumbnailUrl || im.previewUrl || u });
  });
  const seen = {};
  return out.filter((x) => { const k = x.url; if (seen[k]) return false; seen[k] = 1; return true; });
}

function zpFindRecord(list, job) {
  if (!Array.isArray(list)) return null;
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    if (!it) continue;
    if (job.recordId && it.id === job.recordId) return it;
  }
  return list[0] || null;
}

function zpCollectErrors(rec) {
  const raws = [];
  const pushAll = (v) => {
    if (!v) return;
    if (typeof v === 'string') { raws.push(v); return; }
    if (Array.isArray(v)) { v.forEach(pushAll); return; }
    if (typeof v === 'object') { Object.keys(v).forEach((k) => pushAll(v[k])); }
  };
  (rec.groups || []).forEach((g) => pushAll(g.errors));
  pushAll(rec.errors);
  pushAll(rec.statusMessage);
  const text = raws.join(' | ');
  if (/429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(text)) {
    return '上游限流（429 额度/并发超限），稍等 1–2 分钟再试；或把张数改成 1–2 张';
  }
  if (/401|403|unauthor|token/i.test(text)) return '登录状态失效，请退出后重新登录';
  if (/safety|敏感|blocked/i.test(text)) return '内容被安全策略拦截，换个描述再试';
  const first = raws[0] || '';
  return first.length > 160 ? first.slice(0, 160) + '…' : (first || '生成失败');
}

function zpSleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/* ---- 从站点记录里把「输入素材」找回来（老记录没存本地输入时用） ---- */
function walkNodes(list, fn) {
  (list || []).forEach((n) => {
    if (!n) return;
    fn(n);
    if (Array.isArray(n.children)) walkNodes(n.children, fn);
  });
}

function zpPromptOf(rec) {
  const w = (rec && rec.workspace) || {};
  const out = [];
  const push = (t) => { if (t && typeof t === 'string') out.push(t); };
  if (Array.isArray(w.promptTasks)) {
    w.promptTasks.forEach((p) => {
      if (!p) return;
      push(p.text || p.prompt || p.value || (p.data && p.data.text));
    });
  }
  if (Array.isArray(w.nodes)) {
    walkNodes(w.nodes, (n) => { if (n.type === 'text' && n.data) push(n.data.text || n.data.value); });
  }
  if (rec && typeof rec.prompt === 'string') push(rec.prompt);
  return out.join(' ').trim();
}

function zpInputUrls(rec) {
  const got = [];
  const add = (u) => { if (u && typeof u === 'string') got.push(u); };
  ['inputImages', 'inputs', 'inputMedia'].forEach((k) => {
    const v = rec && rec[k];
    if (Array.isArray(v)) {
      v.forEach((x) => {
        if (!x) return;
        if (typeof x === 'string') add(x);
        else add(x.url || x.original_url || (x.data && x.data.url));
      });
    }
  });
  walkNodes(((rec && rec.workspace) || {}).nodes, (n) => {
    if (n.type === 'image' && n.data) add(n.data.url || n.data.assetUrl || n.data.thumbnailUrl);
  });
  const results = {};
  extractResultImages(rec).forEach((x) => { results[x.url] = 1; });
  const seen = {};
  return got.filter((u) => {
    if (results[u] || seen[u]) return false;
    seen[u] = 1;
    return true;
  });
}

/* 站点图片 → 存成本地临时文件，供面板当素材用 */
function zpSaveImageToTemp(url, idx) {
  return new Promise((resolve, reject) => {
    let u = String(url || '');
    const pre = STORAGE.host + STORAGE.pathname;
    if (u.indexOf(pre) !== -1) u = u.slice(u.indexOf(pre) + STORAGE.host.length);
    if (u.charAt(0) !== '/') u = '/' + u.replace(/^\/+/, '');
    const r = requestUpstream(STORAGE, u, 'GET', {}, (ur) => {
      if (ur.statusCode >= 400) { ur.resume(); return reject(new Error('HTTP ' + ur.statusCode)); }
      const chunks = [];
      ur.on('data', (c) => chunks.push(c));
      ur.on('end', () => {
        try {
          const buf = Buffer.concat(chunks);
          if (!buf.length) return reject(new Error('空文件'));
          const ext = (u.match(/\.(png|jpg|jpeg|webp)$/i) || ['.png'])[0].toLowerCase();
          const name = 'hist_' + Date.now().toString(36) + '_' + idx + ext;
          fs.writeFileSync(path.join(TEMP, name), buf);
          let orig = u.split('?')[0].split('/').pop() || name;
          try { orig = decodeURIComponent(orig); } catch (e2) {}
          resolve({ file: name, local: LOCAL_ORIGIN + '/__ps/tmp/' + name, name: orig });
        } catch (e) { reject(e); }
      });
    });
    r.on('error', reject);
    r.end();
  });
}

function zpPartParse(rec) {
  const st = String(rec.status || '').toLowerCase();
  return {
    st,
    terminal: /(completed|success|complete|fail|error|cancel)/.test(st),
    images: extractResultImages(rec),
    err: zpCollectErrors(rec)
  };
}

/* 一个 job 可能拆成多个单张请求（parts），逐个汇总 */
function zpJobTick(job) {
  if (job.status === 'done' || job.status === 'failed' || job.status === 'cancelled') return;
  if (Date.now() - job.startedAt > 600000) {
    job.status = 'failed';
    job.error = '生成超时';
    pushRecent(job);
    return;
  }
  apiJson('GET', '/generation/history?sessionId=' + encodeURIComponent(job.sessionId) + '&page=1&pageSize=50&_=' + Date.now())
    .then((d) => {
      const list = (d && (d.items || d.records || d.list)) || (Array.isArray(d) ? d : []);
      const parts = (job.parts && job.parts.length) ? job.parts : [{ id: job.recordId }];
      const got = [];
      const seen = {};
      let open = 0;
      let failed = 0;
      let firstErr = '';

      parts.forEach((p) => {
        const item = zpFindRecord(list, { recordId: p.id });
        if (!item) { open++; return; }
        const rec = item.record || item;
        const pr = zpPartParse(rec);
        p.terminal = pr.terminal;
        (pr.images || []).forEach((x) => {
          if (!x || !x.url || seen[x.url]) return;
          seen[x.url] = 1;
          got.push(x);
        });
        if (pr.terminal) {
          if (!pr.images.length) { failed++; firstErr = firstErr || pr.err; }
        } else {
          open++;
        }
      });

      // 上游不返回真实进度，用耗时估算一条平滑进度
      const estimate = Math.min(92, Math.round((Date.now() - job.startedAt) / 450));
      job.progress = estimate;
      if (got.length) {
        job.images = got.map((x) => ({
          url: x.url,
          local: localImageUrl(x.url),
          thumb: localImageUrl(x.thumbnail)
        }));
      }

      if (open > 0) {
        job.status = 'running';
        job.statusMessage = '生成中…' + (job.images.length ? '（已出图 ' + job.images.length + '/' + parts.length + '）' : '');
        return;
      }

      // 全部 part 都到终态
      if (job.images.length) {
        job.status = 'done';
        job.progress = 100;
        if (failed) job.warning = '其余 ' + failed + ' 张失败：' + (firstErr || '生成失败');
        pushRecent(job);
        log('job done', job.id, job.images.length, job.warning || '');
      } else {
        job.status = 'failed';
        job.error = firstErr || '生成失败';
        job.progress = 100;
        pushRecent(job);
        log('job failed', job.id, job.error);
      }
    })
    .catch((e) => { job.statusMessage = '同步失败：' + e.message; });
}

function zpStartPolling(job) {
  job.timer = setInterval(() => zpJobTick(job), 2500);
  zpJobTick(job);
}

function zpFetchModels() {
  if (zp.models && Date.now() - zp.modelsAt < 10 * 60 * 1000) return Promise.resolve(zp.models);
  return apiJson('GET', '/models').then((d) => {
    const groups = (d && (d.data || d.groups)) || (Array.isArray(d) ? d : []);
    const list = [];
    (groups || []).forEach((g) => {
      if (!g) return;
      const type = String(g.model_type || '').toLowerCase();
      (g.data || g.models || []).forEach((m) => {
        const mt = String(m.model_type || '').toLowerCase();
        if (mt && mt !== 'image') return;
        if (!mt && type && type !== 'image') return;
        list.push({
          id: m.id, name: m.name || m.id, provider: m.provider,
          params: (m.params || []).map((u) => ({
            id: u.id, label: u.label, type: u.type,
            options: u.options, defaultValue: u.defaultValue,
            min: u.min, max: u.max, step: u.step
          })),
          inputCapabilities: m.inputCapabilities || null
        });
      });
    });
    list.sort((a, b) => (b.id === 'gemini-nano-banana-2.1') - (a.id === 'gemini-nano-banana-2.1'));
    zp.models = list;
    zp.modelsAt = Date.now();
    return list;
  });
}

/* ---------- 路由 ---------- */
const server = http.createServer((req, res) => {
  const u = new URL(req.url, LOCAL_ORIGIN);
  const p = u.pathname;

  // CORS 预检
  if (req.method === 'OPTIONS') {
    log('OPTIONS', p, 'pna=' + (req.headers['access-control-request-private-network'] || '-'), 'origin=' + (req.headers.origin || '-'));
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-allow-headers': 'content-type',
      'access-control-max-age': '86400',
      'access-control-allow-private-network': 'true'
    });
    return res.end();
  }

  /* ---- 桥接接口 ---- */
  if (p === '/__ps/health') {
    return sendJson(res, {
      ok: true,
      app: 'zhiying-ps-bridge',
      port: PORT,
      upstream: CFG.upstream,
      panelOnline: Date.now() - state.panelSeen < 20000,
      queue: state.queue.length
    });
  }

  if (p === '/__ps/bridge.js') {
    res.writeHead(200, {
      'content-type': 'application/javascript; charset=utf-8',
      'cache-control': 'no-store'
    });
    return res.end(BRIDGE_SRC);
  }

  if (p === '/__ps/heartbeat') {
    state.panelSeen = Date.now();
    return sendJson(res, { ok: true });
  }

  if (p === '/__ps/next') {
    const wait = Math.min(Number(u.searchParams.get('wait') || 7000), 20000);
    state.panelSeen = Date.now();
    if (state.queue.length) {
      const item = state.queue.shift();
      return sendJson(res, { item });
    }
    const w = { res, done: false, timer: null };
    w.timer = setTimeout(() => {
      if (w.done) return;
      w.done = true;
      state.waiting = state.waiting.filter((x) => x !== w);
      sendJson(res, { item: null });
    }, wait);
    state.waiting.push(w);
    req.on('close', () => {
      if (w.done) return;
      w.done = true;
      clearTimeout(w.timer);
      state.waiting = state.waiting.filter((x) => x !== w);
    });
    return;
  }

  if (p === '/__ps/ack') {
    return readBody(req, (err, buf) => {
      if (err) return sendJson(res, { ok: false, error: err.message }, 400);
      let j = {};
      try { j = JSON.parse(buf.toString('utf8') || '{}'); } catch (e) {}
      if (!j.id) return sendJson(res, { ok: false, error: 'missing id' }, 400);
      state.results[j.id] = {
        ok: !!j.ok,
        msg: j.msg || '',
        url: j.url || '',
        ts: Date.now()
      };
      state.panelSeen = Date.now();
      log('ack', j.id, j.ok ? 'ok' : 'fail', j.msg || '');
      return sendJson(res, { ok: true });
    });
  }

  if (p === '/__ps/result') {
    const id = u.searchParams.get('id');
    const r = state.results[id];
    if (!r) return sendJson(res, { pending: true });
    return sendJson(res, r);
  }

  if (p === '/__ps/place') {
    return readBody(req, (err, buf) => {
      if (err) return sendJson(res, { ok: false, error: err.message }, 400);
      let j = {};
      try { j = JSON.parse(buf.toString('utf8') || '{}'); } catch (e) {
        return sendJson(res, { ok: false, error: 'bad json' }, 400);
      }
      const done = (e, file, name) => {
        if (e) return sendJson(res, { ok: false, error: e.message }, 400);
        const id = nextId('p');
        state.results[id] = null;
        enqueue({ id, type: 'place', path: file, name: name || path.basename(file), ts: Date.now() });
        return sendJson(res, { ok: true, id });
      };
      if (j.dataUrl) return saveDataUrl(j.dataUrl, done);
      if (j.url) return saveRemote(j.url, done);
      return sendJson(res, { ok: false, error: 'need url or dataUrl' }, 400);
    });
  }

  if (p === '/__ps/request') {
    return readBody(req, (err, buf) => {
      if (err) return sendJson(res, { ok: false, error: err.message }, 400);
      let j = {};
      try { j = JSON.parse(buf.toString('utf8') || '{}'); } catch (e) {}
      if (j.type === 'exportDoc') {
        const id = nextId('e');
        enqueue({ id, type: 'exportDoc', ts: Date.now() });
        return sendJson(res, { ok: true, id });
      }
      if (j.type === 'docInfo') {
        const id = nextId('d');
        enqueue({ id, type: 'docInfo', ts: Date.now() });
        return sendJson(res, { ok: true, id });
      }
      return sendJson(res, { ok: false, error: 'unknown type' }, 400);
    });
  }

  if (p === '/__ps/feedDoc') {
    return readBody(req, (err, buf) => {
      if (err) return sendJson(res, { ok: false, error: err.message }, 400);
      let j = {};
      try { j = JSON.parse(buf.toString('utf8') || '{}'); } catch (e) {}
      if (!j.url) return sendJson(res, { ok: false, error: 'need url' }, 400);
      state.feed = { id: nextId('f'), url: j.url, name: j.name || 'ps-canvas.png', ts: Date.now() };
      log('feed', state.feed.id, j.url);
      return sendJson(res, { ok: true, id: state.feed.id });
    });
  }

  if (p === '/__ps/feed') {
    const f = state.feed;
    if (f && Date.now() - f.ts > 10 * 60 * 1000) state.feed = null;
    return sendJson(res, { feed: state.feed });
  }

  if (p === '/__ps/shutdown') {
    sendJson(res, { ok: true });
    log('shutdown requested');
    setTimeout(() => process.exit(0), 400);
    return;
  }

  if (p === '/__ps/tempdir') {
    return sendJson(res, { ok: true, path: TEMP, url: LOCAL_ORIGIN + '/__ps/tmp/' });
  }

  if (p.startsWith('/__ps/tmp/')) {
    const name = decodeURIComponent(p.slice('/__ps/tmp/'.length));
    const file = path.join(TEMP, path.basename(name));
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    const stat = fs.statSync(file);
    res.writeHead(200, {
      'content-type': name.endsWith('.png') ? 'image/png' : 'application/octet-stream',
      'content-length': stat.size,
      'cache-control': 'no-store',
      'access-control-allow-origin': '*'
    });
    return fs.createReadStream(file).pipe(res);
  }

  /* ---- 织影 API（面板用） ---- */
  if (p === '/__zp/state') {
    return sendJson(res, { ok: true, loggedIn: !!zp.token, username: zp.username });
  }

  // 面板上传外部参考图（base64 → 落到 temp 目录，生成时一起上传给站点）
  if (p === '/__zp/refupload') {
    return readBody(req, (err, buf) => {
      if (err) return sendJson(res, { ok: false, error: err.message }, 400);
      let j = {};
      try { j = JSON.parse(buf.toString('utf8') || '{}'); } catch (e) {}
      const b64 = String(j.b64 || '').replace(/^data:[^,]*,/, '');
      if (!b64) return sendJson(res, { ok: false, error: '没有图片数据' }, 400);
      const ext = /^image\/png/i.test(String(j.type || '')) || !j.type ? '.png' : '.jpg';
      const name = 'ref_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6) + ext;
      try {
        fs.writeFileSync(path.join(TEMP, name), Buffer.from(b64, 'base64'));
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 500);
      }
      sendJson(res, { ok: true, file: name, url: LOCAL_ORIGIN + '/__ps/tmp/' + name });
    });
  }

  // 找回某条历史记录用的输入素材（老记录本地没存，就去站点记录里捞）
  if (p === '/__zp/inputs') {
    if (req.method !== 'POST') return sendJson(res, { ok: false, error: 'POST only' }, 405);
    return readBody(req, async (err, buf) => {
      if (err) return sendJson(res, { ok: false, error: err.message }, 400);
      let j = {};
      try { j = JSON.parse(buf.toString('utf8') || '{}'); } catch (e) {}
      if (!zp.token) return sendJson(res, { ok: false, error: '未登录' }, 401);
      try {
        const sid = j.sessionId || psSessionId || await ensureSession();
        const d = await apiJson('GET', '/generation/history?sessionId=' + encodeURIComponent(sid) + '&page=1&pageSize=50&_=' + Date.now());
        const list = (d && (d.items || d.records || d.list)) || (Array.isArray(d) ? d : []);
        let item = null;
        if (j.recordId) item = list.filter((x) => x && x.id === j.recordId)[0] || null;
        if (!item && j.prompt) {
          const want = String(j.prompt).trim();
          let best = null;
          let bestDt = Infinity;
          list.forEach((x) => {
            const rec = (x && x.record) || x || {};
            const txt = zpPromptOf(rec).trim();
            if (!txt) return;
            const head = want.slice(0, 14);
            if (txt !== want && !txt.startsWith(head)) return;
            const dt = Math.abs((x.createdAt || 0) - (j.ts || 0));
            if (dt < bestDt) { bestDt = dt; best = x; }
          });
          item = best;
        }
        if (!item) {
          return sendJson(res, {
            ok: false, error: '站点里没找到这条记录', sessionId: sid, count: list.length,
            candidates: list.slice(0, 12).map((x) => ({ id: (x && x.id) || '', ts: (x && x.createdAt) || 0, txt: zpPromptOf(((x && x.record) || x) || {}).slice(0, 24) }))
          }, 404);
        }
        const rec = item.record || item;
        // workspace（素材节点树）挂在 items 外层，不在 record 里
        const merged = Object.assign({}, rec, { workspace: item.workspace || rec.workspace || {} });
        const urls = zpInputUrls(merged);
        if (j.dry) {
          return sendJson(res, {
            ok: true, dry: true, id: item.id || '', keys: Object.keys(rec),
            prompt: zpPromptOf(merged), itemKeys: Object.keys(item),
            urls: urls.slice(0, 12),
            outputs: extractResultImages(merged).map((x) => x.url).slice(0, 6)
          });
        }
        if (!urls.length) return sendJson(res, { ok: false, error: '这条记录里没有额外的输入图' }, 404);
        const saved = [];
        for (let i = 0; i < urls.length && i < 9; i++) {
          try { saved.push(await zpSaveImageToTemp(urls[i], i)); } catch (e) { log('input restore failed', e.message); }
        }
        if (!saved.length) return sendJson(res, { ok: false, error: '输入图下载失败' }, 500);
        log('inputs restored', item.id || '', saved.length);
        return sendJson(res, { ok: true, items: saved, recordId: item.id || '' });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 500);
      }
    }, 1 << 20);
  }

  // 正在跑的所有任务（面板重开时一次性接回，支持并发）
  if (p === '/__zp/jobs') {
    const list = Object.keys(zp.jobs || {}).map((k) => zp.jobs[k]).filter((j) => j && (j.status === 'queued' || j.status === 'running'));
    return sendJson(res, {
      ok: true,
      items: list.map((j) => ({
        id: j.id, status: j.status, prompt: j.prompt || '', total: j.total || 0,
        images: j.images || [], progress: j.progress || 0,
        message: j.statusMessage || '', startedAt: j.startedAt || 0
      }))
    });
  }

  // 把某个图片地址（站点图 / 本地代理地址）下载到 temp，供面板当素材用
  if (p === '/__zp/graburl') {
    return readBody(req, async (err, buf) => {
      if (err) return sendJson(res, { ok: false, error: err.message }, 400);
      let j = {};
      try { j = JSON.parse(buf.toString('utf8') || '{}'); } catch (e) {}
      const raw = String(j.url || '').trim();
      if (!raw) return sendJson(res, { ok: false, error: '没有图片地址' }, 400);
      let u = raw;
      const iRoute = u.indexOf(STORAGE_ROUTE + '/');
      if (iRoute !== -1) {
        u = STORAGE.pathname + u.slice(iRoute + STORAGE_ROUTE.length);
      } else if (u.indexOf('http') === 0) {
        try { u = STORAGE.pathname + new URL(u).pathname.replace(STORAGE_ROUTE, ''); } catch (e2) {}
      } else if (u.charAt(0) !== '/') {
        u = '/' + u;
      }
      try {
        const saved = await zpSaveImageToTemp(u, 'drag');
        return sendJson(res, { ok: true, file: saved.file, local: saved.local });
      } catch (e) {
        return sendJson(res, { ok: false, error: '取图失败：' + e.message }, 500);
      }
    }, 1 << 20);
  }

  // 把一张图放进 Windows 剪贴板（面板右键「复制图片」用）
  if (p === '/__zp/copypng') {
    return readBody(req, async (err, buf) => {
      if (err) return sendJson(res, { ok: false, error: err.message }, 400);
      let j = {};
      try { j = JSON.parse(buf.toString('utf8') || '{}'); } catch (e) {}
      let file = '';
      const local = String(j.local || '');
      const m = local.match(/\/__ps\/tmp\/([^?#]+)/);
      if (m) {
        let nm = m[1];
        try { nm = decodeURIComponent(nm); } catch (e2) {}
        const fp = path.join(TEMP, path.basename(nm));
        if (fs.existsSync(fp)) file = fp;
      }
      if (!file && j.url) {
        try {
          const s = await zpSaveImageToTemp(String(j.url), 'copy');
          file = path.join(TEMP, s.file);
        } catch (e) { log('copy download failed', e.message); }
      }
      if (!file || !fs.existsSync(file)) return sendJson(res, { ok: false, error: '找不到这张图（临时文件可能已被清理）' }, 404);
      copyImageToClipboard(file, (ok, msg) => {
        if (!ok) {
          log('copy png failed', msg);
          return sendJson(res, { ok: false, error: '复制失败：' + msg }, 500);
        }
        log('copy png ok', path.basename(file));
        sendJson(res, { ok: true, file: path.basename(file) });
      });
    }, 1 << 20);
  }

  if (p === '/__zp/lastinput') {
    return sendJson(res, { ok: true, item: zp.lastInput || null });
  }

  // 手动开一条新的 PS 会话（想分开记录时用）
  if (p === '/__zp/newsession') {
    return ensureSession(true)
      .then((id) => sendJson(res, { ok: true, sessionId: id }))
      .catch((e) => sendJson(res, { ok: false, error: e.message }, 500));
  }

  if (p === '/__zp/recent') {    // POST = 清空 / 删除单条面板历史（只动本地 recent.json，站点记录不受影响）
    if (req.method === 'POST') {
      return readBody(req, (err, buf) => {
        if (err) return sendJson(res, { ok: false, error: err.message }, 400);
        let j = {};
        try { j = JSON.parse(buf.toString('utf8') || '{}'); } catch (e) {}
        if (j.remove !== undefined && j.remove !== null) {
          const key = String(j.remove);
          const before = (zp.recent || []).length;
          zp.recent = (zp.recent || []).filter((x) => String(x.ts) !== key);
          try { fs.writeFileSync(RECENT_FILE, JSON.stringify(zp.recent || [], null, 2), 'utf8'); } catch (e) {}
          log('recent removed', key, before - (zp.recent || []).length);
          return sendJson(res, { ok: true, removed: before - (zp.recent || []).length, items: zp.recent || [] });
        }
        zp.recent = [];
        try { fs.writeFileSync(RECENT_FILE, '[]', 'utf8'); } catch (e) {}
        log('recent cleared');
        return sendJson(res, { ok: true, cleared: true });
      });
    }
    return sendJson(res, { ok: true, items: zp.recent || [] });
  }

  if (p === '/__zp/login') {
    return readBody(req, (err, buf) => {
      if (err) return sendJson(res, { ok: false, error: err.message }, 400);
      let j = {};
      try { j = JSON.parse(buf.toString('utf8') || '{}'); } catch (e) {}
      if (!j.username || !j.password) return sendJson(res, { ok: false, error: '请输入账号和密码' }, 400);
      let enc;
      try { enc = rsaEncrypt(j.password); } catch (e) { return sendJson(res, { ok: false, error: '加密失败：' + e.message }, 500); }
      apiJson('POST', '/auth/login', { username: j.username, password: enc, rememberMe: true })
        .then((d) => {
          const token = (d && (d.token || d.accessToken)) || (typeof d === 'string' ? d : '');
          if (!token) return sendJson(res, { ok: false, error: '登录未返回 token' }, 401);
          zp.token = token;
          zp.username = j.username;
          saveSession();
          log('login ok', j.username);
          sendJson(res, { ok: true, username: j.username });
        })
        .catch((e) => sendJson(res, { ok: false, error: e.message }, e.status === 401 ? 401 : 500));
    });
  }

  if (p === '/__zp/logout') {
    zp.token = '';
    zp.username = '';
    saveSession();
    return sendJson(res, { ok: true });
  }

  if (p === '/__zp/pinyin') {
    const q = String(u.searchParams.get('q') || '').trim().toLowerCase().slice(0, 40);
    if (!q) return sendJson(res, { ok: true, list: [] });
    return pinyinLookup(q, (list) => sendJson(res, { ok: true, list }));
  }
  if (p === '/__zp/models') {
    const done = () => {
      const list = (zp.models || []).map((m) => ({
        id: m.id, name: m.name, provider: m.provider,
        params: m.params || null, inputCapabilities: m.inputCapabilities || null
      }));
      sendJson(res, { ok: true, models: list });
    };
    return zpFetchModels().then(done).catch((e) => sendJson(res, { ok: false, error: e.message }, 500));
  }

  /* ---- 取消任务：POST /__zp/cancel {id} ----
     站点没有可靠的取消接口，这里只把本地任务摘掉并停掉轮询；已提交的任务照跑、算力照扣。 */
  if (p === '/__zp/cancel' && req.method === 'POST') {
    return readBody(req, (err, buf) => {
      if (err) return sendJson(res, { ok: false, error: err.message }, 400);
      let j = {};
      try { j = JSON.parse(buf.toString('utf8') || '{}'); } catch (e) {}
      const id = String(j.id || '');
      const job = zp.jobs[id];
      if (!job) return sendJson(res, { ok: true, already: true });
      job.status = 'cancelled';
      job.statusMessage = '已取消';
      if (job.timer) { try { clearInterval(job.timer); } catch (e) {} job.timer = null; }
      try { delete zp.jobs[id]; } catch (e) {}
      log('job cancelled', id, job.recordId || '');
      return sendJson(res, { ok: true });
    }, 64 << 10);
  }

  if (p === '/__zp/gen') {
    if (req.method === 'GET') {
      let id = u.searchParams.get('id');
      let job = zp.jobs[id];
      if (id === 'latest' || !job) {
        // 取最新一个任务：面板被重载后用它接回运行中的进度
        job = null;
        Object.keys(zp.jobs).forEach((k) => {
          const x = zp.jobs[k];
          if (!job || x.startedAt > job.startedAt) job = x;
        });
        if (!job && id !== 'latest') return sendJson(res, { ok: false, error: '任务不存在' }, 404);
      }
      if (!job) return sendJson(res, { ok: true, id: '', status: 'idle', progress: 0, message: '', error: '', images: [] });
      return sendJson(res, {
        ok: true, id: job.id, status: job.status, progress: job.progress, startedAt: job.startedAt,
        total: job.total || 0,
        message: job.statusMessage || '', error: job.error || '', warning: job.warning || '', images: job.images || []
      });
    }
    return readBody(req, (err, buf) => {
      if (err) return sendJson(res, { ok: false, error: err.message }, 400);
      let j = {};
      try { j = JSON.parse(buf.toString('utf8') || '{}'); } catch (e) {}
      if (!zp.token) return sendJson(res, { ok: false, error: '未登录' }, 401);
      const prompt = String(j.prompt || '').trim();
      if (!prompt) return sendJson(res, { ok: false, error: '先写提示词' }, 400);
      const files = Array.isArray(j.files) ? j.files.slice(0, 9) : [];
      const jobId = 'j' + (++zp.seq) + Date.now().toString(36);
      const job = {
        id: jobId, status: 'queued', progress: 0, images: [],
        statusMessage: '准备中…', startedAt: Date.now(), sessionId: '', recordId: ''
      };
      zp.jobs[jobId] = job;
      sendJson(res, { ok: true, id: jobId });

      (async () => {
        try {
          job.statusMessage = '准备模型…';
          if (!zp.models || !zp.models.length) await zpFetchModels();
          const model = findModel(j.modelId) || findModel('gemini-nano-banana-2.1');
          if (!model) throw new Error('模型未就绪');
          job.prompt = prompt;
          job.modelId = model.id;

          const params = modelParamsToObj(model.params);
          if (j.batchSize) params.batchSize = Math.max(1, Math.min(6, Number(j.batchSize) || 1));
          if (j.aspectRatio) params.aspectRatio = j.aspectRatio;
          if (j.resolution) {
            // 不同模型的分辨率参数名不一样（Seedream 5.5 用 size，其余多用 resolution）
            const rk = ['resolution', 'size', 'imageSize', 'quality'].find((k) => params[k] !== undefined);
            if (rk) params[rk] = j.resolution;
          }
          // 背景（只有带 background 参数的模型才认）：auto / opaque / transparent
          const bgv = String(j.background || '');
          if ((bgv === 'opaque' || bgv === 'transparent') && params.background !== undefined) {
            params.background = bgv;
            job.bg = bgv;
          } else {
            job.bg = 'auto';
          }
          if (bgv === 'transparent' && params.output_format !== undefined) params.output_format = 'png';

          job.statusMessage = '上传素材…';
          const imageUrls = [];
          const inputMats = [];
          for (let i = 0; i < files.length; i++) {
            const base = path.basename(files[i]);
            const fp = path.join(TEMP, base);
            if (!fs.existsSync(fp)) continue;
            const up = await apiUpload(fp);
            imageUrls.push(up.url);
            inputMats.push({ file: base, url: up.url });
          }
          job.inputs = inputMats;
          if (imageUrls.length) {
            // 记录「上次任务用的那张图」，面板重开时用它当缩略图
            saveLastInput({ url: imageUrls[0], local: localImageUrl(imageUrls[0]), ts: Date.now() });
          }
          // 一次请求提交整批（batchSize=N）：站点里就是「一条记录 N 张图」
          const total = Math.max(1, Math.min(6, Number(j.batchSize) || 1));
          job.sessionId = j.sessionId || await ensureSession();
          job.statusMessage = '提交生成…';
          const makePayload = (forceInputMedia) => {
            const p = buildGeneratePayload({
              sessionId: job.sessionId, prompt: prompt, modelId: model.id,
              modelName: model.name, provider: model.provider,
              params: Object.assign({}, params, { batchSize: total }),
              imageUrls: imageUrls, caps: model.inputCapabilities
            });
            if (forceInputMedia && Array.isArray(p.tasks)) {
              // 站点对部分模型强制 inputMedia 契约：image_urls 留空，参考图全部放进 inputMedia
              p.tasks.forEach((t) => {
                t.image_urls = [];
                t.inputMedia = (imageUrls || []).map((u) => ({ kind: 'image', url: u }));
              });
            }
            return p;
          };
          const payload = makePayload(false);
          let rec = '';
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const d = await apiJson('POST', '/generate', payload);
              rec = (d && (d.recordId || d.id)) || '';
              break;
            } catch (e) {
              const msg = String((e && e.message) || '');
              if (attempt === 0 && /session not found|permission denied|会话/i.test(msg)) {
                log('session invalid, recreate', job.sessionId);
                job.sessionId = await ensureSession(true);
                payload.sessionId = job.sessionId;
                continue;
              }
              if (attempt === 0 && /inputMedia/i.test(msg)) {
                // 站点要求 inputMedia：按该契约重投一次（含文生图空列表）
                log('retry with inputMedia contract', jobId, model.id);
                Object.assign(payload, makePayload(true));
                continue;
              }
              throw e;
            }
          }
          job.recordId = rec;
          job.parts = [{ id: rec }];
          job.total = total;
          job.ratio = j.aspectRatio || params.aspectRatio || '';
          job.resolution = j.resolution || params.resolution || '';
          job.count = total;
          job.status = 'running';
          job.statusMessage = '已提交，等待出图…';
          log('generate submitted', jobId, job.sessionId, job.recordId);
          zpStartPolling(job);
        } catch (e) {
          job.status = 'failed';
          job.error = e.message || String(e);
          log('generate failed', jobId, job.error);
        }
      })();
    });
  }

  /* ---- 图片存储反代 ---- */
  if (p === STORAGE_ROUTE || p.startsWith(STORAGE_ROUTE + '/')) {
    const tail = p.slice(STORAGE_ROUTE.length);
    return proxy(req, res, STORAGE, STORAGE.pathname.replace(/\/$/, '') + tail + u.search);
  }

  /* ---- 站点反代 ---- */
  return proxy(req, res, UP, req.url);
});

server.listen(PORT, BIND, () => {
  log('listen', LOCAL_ORIGIN, '->', CFG.upstream);
  cleanupTemp();
  setInterval(cleanupTemp, 30 * 60 * 1000);
  // 清理过老结果，避免内存增长
  setInterval(() => {
    const now = Date.now();
    Object.keys(state.results).forEach((k) => {
      const r = state.results[k];
      if (r && r.ts && now - r.ts > 3600 * 1000) delete state.results[k];
    });
  }, 10 * 60 * 1000);
});

server.on('error', (e) => {
  log('server error', e.message);
  process.exit(1);
});
