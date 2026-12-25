// 织影 → OpenAI 兼容生图中转（本机服务，供 magpie 作为自定义供应商调用）
// 入口：GET /v1/models、POST /v1/images/generations、GET /healthz
import http from "node:http"
import { readFileSync, appendFileSync, existsSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { publicEncrypt, constants, randomUUID } from "node:crypto"

const HERE = dirname(fileURLToPath(import.meta.url))
const CONFIG_PATH = join(HERE, "config.json")
const CONFIG_TEMPLATE = {
  baseUrl: "http://172.21.13.26:3000/api",
  fileBase: "http://172.21.13.26:10000",
  username: "",
  password: "",
  token: "",
  port: 8791,
  host: "127.0.0.1",
  sessionTitle: "magpie",
  pollIntervalMs: 2000,
  timeoutSeconds: 900,
  debugLog: "relay.log",
}
function loadConfig() {
  try {
    return { ...CONFIG_TEMPLATE, ...JSON.parse(readFileSync(CONFIG_PATH, "utf8")) }
  } catch (_) {
    return { ...CONFIG_TEMPLATE }
  }
}
const cfg = loadConfig()
function saveConfig() {
  try {
    const { username, password, baseUrl, fileBase, port, host, sessionTitle, pollIntervalMs, timeoutSeconds, debugLog } = cfg
    writeFileSync(CONFIG_PATH, JSON.stringify({ baseUrl, fileBase, username, password, token: "", port, host, sessionTitle, pollIntervalMs, timeoutSeconds, debugLog }, null, 2), "utf8")
    return true
  } catch (_) {
    return false
  }
}
const LOG_PATH = join(HERE, cfg.debugLog || "relay.log")

const PUBLIC_KEY = readFileSync(join(HERE, "zhiying-public-key.pem"), "utf8")

const log = (...args) => {
  const line = `[${new Date().toISOString()}] ${args.join(" ")}`
  try {
    appendFileSync(LOG_PATH, line + "\n")
  } catch {}
  console.log(line)
}

const logJSON = (tag, obj) => log(tag, JSON.stringify(obj).slice(0, 6000))

// 排查客户端到底传了哪些参数用：把请求体写进日志，但把 data URL / base64 截断
const logBody = (tag, body) => {
  try {
    const seen = new WeakSet()
    const text = JSON.stringify(body, (k, v) => {
      if (typeof v === "string" && v.length > 160) return v.slice(0, 80) + `…(${v.length} 字符)`
      if (v && typeof v === "object") {
        if (seen.has(v)) return "[循环]"
        seen.add(v)
      }
      return v
    })
    log(tag, (text || "").slice(0, 4000))
  } catch (e) {
    log(tag + " 序列化失败", e.message)
  }
}

// ---------- 织影客户端 ----------
let token = cfg.token || ""
let tokenExp = 0
let sessionId = ""
let catalog = null
let catalogFetchedAt = 0
// 目录缓存有效期：到期后重新向上游拉取一次，避免新上线模型一直拉不到
const CATALOG_TTL_MS = Number(cfg.catalogTtlMs) || 5 * 60 * 1000

const rsaEncrypt = (plain) =>
  publicEncrypt(
    { key: PUBLIC_KEY, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha1" },
    Buffer.from(plain, "utf8")
  ).toString("base64")

async function zyFetch(path, { method = "GET", body, auth = true, timeoutMs = 60000, raw = false } = {}) {
  const headers = {}
  if (body !== undefined) headers["content-type"] = "application/json"
  if (auth && token) headers["authorization"] = `Bearer ${token}`
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetch(cfg.baseUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ac.signal,
    })
    const text = await res.text()
    if (!res.ok) {
      const err = new Error(`织影 ${method} ${path} -> ${res.status}: ${text.slice(0, 500)}`)
      err.status = res.status
      throw err
    }
    if (raw) return text
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  } finally {
    clearTimeout(t)
  }
}

const dig = (obj, key) => {
  // 在嵌套对象里找第一个出现的 key
  const seen = new Set()
  const walk = (v) => {
    if (!v || typeof v !== "object" || seen.has(v)) return undefined
    seen.add(v)
    if (Array.isArray(v)) {
      for (const item of v) {
        const hit = walk(item)
        if (hit !== undefined) return hit
      }
      return undefined
    }
    if (key in v && v[key] !== undefined && v[key] !== null) return v[key]
    for (const k of Object.keys(v)) {
      const hit = walk(v[k])
      if (hit !== undefined) return hit
    }
    return undefined
  }
  return walk(obj)
}

async function login(force = false) {
  if (!force && token && (tokenExp === 0 || Date.now() < tokenExp - 60_000)) return token
  if (!cfg.username || !cfg.password) throw new Error("config.json 里没有填 username / password")
  log("login: 用用户名密码换 token")
  const res = await zyFetch("/auth/login", {
    method: "POST",
    auth: false,
    body: { username: cfg.username, password: rsaEncrypt(cfg.password), rememberMe: true },
  })
  const tok = dig(res, "token")
  if (!tok) throw new Error("登录返回里没有 token: " + JSON.stringify(res).slice(0, 300))
  token = tok
  const expiresIn = Number(dig(res, "expiresIn") || dig(res, "expires_in") || 0)
  tokenExp = expiresIn ? Date.now() + expiresIn * 1000 : 0
  log(`login: ok (expiresIn=${expiresIn || "n/a"})`)
  return token
}

async function callWithAuth(path, opts = {}) {
  try {
    await login()
    return await zyFetch(path, opts)
  } catch (e) {
    if (e.status === 401) {
      log("401，重新登录后重试")
      token = ""
      await login(true)
      return await zyFetch(path, opts)
    }
    throw e
  }
}

async function getCatalog() {
  if (catalog && Date.now() - catalogFetchedAt < CATALOG_TTL_MS) return catalog
  const res = await zyFetch("/models", { auth: false })
  const groups = dig(res, "data") || []
  catalog = new Map()
  for (const g of Array.isArray(groups) ? groups : []) {
    if (g.model_type !== "image") continue
    for (const m of g.data || []) {
      if (m.isActive === false) continue
      const params = {}
      for (const p of m.params || []) {
        // options 可能是字符串数组，也可能是 {label,value} 对象数组，统一成字符串值
        const values = Array.isArray(p.options)
          ? p.options
              .map((o) => (o && typeof o === "object" ? (o.value ?? o.label) : o))
              .filter((v) => v !== undefined && v !== null && v !== "")
              .map(String)
          : []
        if (values.length || p.defaultValue !== null && p.defaultValue !== undefined) {
          params[p.id] = { type: p.type, options: values, defaultValue: p.defaultValue }
        }
      }
      catalog.set(m.id, { id: m.id, name: m.name, provider: m.provider, params })
    }
  }
  catalogFetchedAt = Date.now()
  log(`catalog: ${catalog.size} 个图像模型 (${[...catalog.keys()].join(", ")})`)
  return catalog
}

async function ensureSession() {
  if (sessionId) return sessionId
  const res = await callWithAuth("/generation/session", {
    method: "POST",
    body: { title: cfg.sessionTitle || "magpie", mode: "linear" },
  })
  const id = dig(res, "id")
  if (!id) throw new Error("创建会话失败: " + JSON.stringify(res).slice(0, 300))
  sessionId = id
  log("session: " + id)
  return id
}

const ASPECTS = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9", "1:2", "2:1", "9:21"]

// Nano Banana 全系列（2.1 / 3 / 后续新版本）都走 inputMedia + gemini-image-v2 契约，
// 不要按小版本号写死，织影上新模型就不会再被错发成 image_urls。
const isNanoModel = (id) => /^gemini-nano-banana/i.test(String(id || ""))

// 织影的 params.options 有两种形态：字符串数组，或 {label,value} 对象数组
function optValues(param) {
  const raw = param?.options
  if (Array.isArray(raw)) {
    return raw
      .map((o) => (o && typeof o === "object" ? (o.value ?? o.label) : o))
      .filter((v) => v !== undefined && v !== null && v !== "")
      .map(String)
  }
  return []
}

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase()
const findOpt = (list, want) => list.find((v) => same(v, want)) || null

function pickAspect(size, model) {
  const param = model.params?.aspectRatio
  const allowed = optValues(param)
  const list = allowed.length ? allowed : ASPECTS
  const dflt = param?.defaultValue
  const auto = () => findOpt(list, "Auto") || (dflt && findOpt(list, dflt)) || list[0]
  if (size === undefined || size === null || size === "" || same(size, "auto")) return auto()

  let ratio = null
  let w = 0
  let h = 0
  const s = String(size).trim()
  if (/^[0-9]+:[0-9]+$/.test(s)) {
    ratio = s
    ;[w, h] = s.split(":").map(Number)
  } else if (/^[0-9]+x[0-9]+$/i.test(s)) {
    ;[w, h] = s.toLowerCase().split("x").map(Number)
    const g = (a, b) => (b === 0 ? a : g(b, a % b))
    const d = g(w, h) || 1
    ratio = `${w / d}:${h / d}`
  } else {
    return auto()
  }
  const hit = findOpt(list, ratio)
  if (hit) return hit
  // 请求的比例不在模型支持列表里，挑最接近的
  let best = null
  let bestDiff = Infinity
  for (const cand of list) {
    if (!/^[0-9]+:[0-9]+$/.test(cand)) continue
    const [a, b] = cand.split(":").map(Number)
    const diff = Math.abs(a / b - w / h)
    if (diff < bestDiff) {
      bestDiff = diff
      best = cand
    }
  }
  return best || auto()
}

// 客户端各家把画质档叫法不一，还可能嵌在 imageConfig / image_config 里，
// 统一扫一遍 body（跳过 messages/prompt 这类正文），抽出 分辨率 / 比例 / 像素尺寸
const RES_TOKEN = /^(auto|1k|1.5k|2k|4k)$/i
const ASPECT_TOKEN = /^[0-9]+:[0-9]+$/
const PIXEL_TOKEN = /^[0-9]+x[0-9]+$/
function extractImageParams(body) {
  const out = {}
  if (!body || typeof body !== "object") return out
  const skipKeys = /^(messages|prompt|text|content|input|reference_images|images)$/i
  const walk = (obj, depth) => {
    if (!obj || typeof obj !== "object" || depth > 3 || Array.isArray(obj)) return
    for (const [k, v] of Object.entries(obj)) {
      if (skipKeys.test(k)) continue
      if (typeof v === "string") {
        const s = v.trim()
        if (!out.resolution && RES_TOKEN.test(s)) out.resolution = s
        else if (!out.aspect && ASPECT_TOKEN.test(s)) out.aspect = s
        else if (!out.size && PIXEL_TOKEN.test(s.toLowerCase())) out.size = s.toLowerCase()
      } else if (v && typeof v === "object") {
        walk(v, depth + 1)
      }
    }
  }
  walk(body, 0)
  return out
}

// 按总像素（宽×高）把像素尺寸归到织影分辨率档位。
// 参考火山 Seedream 各比例官方出图尺寸的总像素边界：
//   1K ≲ 1.14MP；1.5K ≈ 1.14MP~2.41MP；2K ≳ 4.15MP；4K 为 3K/4K 档
function tierFromPixels(w, h) {
  const total = w * h
  if (total >= 3000 * 3000) return "4K"
  if (total >= 3000000) return "2K"
  if (total >= 1150000) return "1.5K"
  return "1K"
}

function pickResolution(resolution, size, param) {
  const list = optValues(param)
  const allowed = list.length ? list : ["Auto", "1K", "2K", "4K"]
  const dflt = param?.defaultValue
  const rawSize = size === undefined || size === null ? "" : String(size).trim()
  const askRaw =
    resolution ??
    (/^(auto|1k|1.5k|2k|4k)$/i.test(rawSize) ? rawSize : rawSize || undefined)

  if (askRaw !== undefined) {
    const ask = String(askRaw).trim()
    const hit = findOpt(allowed, ask)
    if (hit) return hit
    if (/^[0-9]+x[0-9]+$/i.test(ask)) {
      const [w, h] = ask.toLowerCase().split("x").map(Number)
      const tier = tierFromPixels(w, h)
      const t = findOpt(allowed, tier)
      if (t) return t
      // 模型档位不含 1.5K 时（如只给 1K/2K），向上就近匹配
      const tierRank = { "1K": 1, "1.5K": 2, "2K": 3, "4K": 4 }
      const want = tierRank[tier] || 1
      const up = allowed
        .filter((v) => /^(1K|1.5K|2K|4K)$/i.test(v))
        .sort((a, b) => (tierRank[a] || 0) - (tierRank[b] || 0))
      const near = up.find((v) => (tierRank[v] || 0) >= want) || up[up.length - 1]
      if (near) return near
    }
    if (!same(ask, "auto")) {
      // 例如只要 1K 的模型被要求 2K：退到最接近的更大/可用档位
      const tiers = allowed.filter((v) => /^(1K|1.5K|2K|4K)$/i.test(v))
      if (tiers.length) return tiers[tiers.length - 1]
    }
  }
  return findOpt(allowed, "Auto") || (dflt && findOpt(allowed, dflt)) || allowed[0]
}

function buildParams(model, { n, size, quality, background, resolution, extra = {} }) {
  const out = {}
  const p = model.params || {}
  if (p.batchSize) {
    const max = optValues(p.batchSize)
      .map(Number)
      .filter((x) => !Number.isNaN(x))
    const cap = max.length ? Math.max(...max) : 4
    out.batchSize = String(Math.min(Math.max(1, Number(n) || 1), cap))
  }
  if (p.aspectRatio) out.aspectRatio = pickAspect(size, model)
  if (p.resolution) {
    out.resolution = pickResolution(resolution, size, p.resolution)
  } else if (p.size) {
    // 有的模型（Seedream 5.0 Pro）把画质档挂在 size 上：options = ["1K","2K"]
    const vals = optValues(p.size)
    const isTier = vals.length > 0 && vals.every((v) => /^(auto|512px|1k|1.5k|2k|4k)$/i.test(v))
    out.size = isTier ? pickResolution(resolution, size, p.size) : p.defaultValue || vals[vals.length - 1]
  }
  // 画质（GPT 图像模型）：客户端未指定时默认拉高到「超高画质」xhigh；
  // 模型档位不含 xhigh 时（如 gpt-image-2 只有 low/medium/high），取最高可用档。
  if (p.quality) {
    const qOpts = optValues(p.quality)
    const qRank = { auto: 0, low: 1, medium: 2, high: 3, xhigh: 4, max: 5 }
    const rankOf = (v) => qRank[String(v).toLowerCase()] || 0
    const ordered = qOpts
      .filter((v) => /^(auto|low|medium|high|xhigh|max)$/i.test(v))
      .sort((a, b) => rankOf(a) - rankOf(b))
    let qHit = null
    if (quality) {
      qHit = findOpt(qOpts, quality) // 客户端显式指定，优先尊重
    } else {
      qHit = ordered.find((v) => rankOf(v) >= 4) || ordered[ordered.length - 1] // 默认超高，缺档向上就近
    }
    if (qHit) out.quality = String(qHit).toLowerCase()
  }
  // 思考强度（Nano Banana 全系列）：目录下发了 thinkingLevel 选项时，客户端显式指定就尊重，
  // 未指定默认 high，避免默认 medium 影响出图质量；目录没下发该参数（如旧版 2.1）也补 high。
  if (p.thinkingLevel) {
    const hit = findOpt(optValues(p.thinkingLevel), extra.thinkingLevel)
    out.thinkingLevel = hit || (isNanoModel(model.id) ? "high" : p.thinkingLevel.defaultValue)
  } else if (isNanoModel(model.id)) {
    out.thinkingLevel = "high"
  }
  // 网页搜索 / 图片工具：目录有该参数且客户端传了合法值才透传，不合法忽略
  if (p.searchMode) {
    const hit = findOpt(optValues(p.searchMode), extra.searchMode)
    if (hit) out.searchMode = hit
  }
  if (p.imageTool) {
    const hit = findOpt(optValues(p.imageTool), extra.imageTool)
    if (hit) out.imageTool = hit
  }
  if (p.background && background) {
    const hit = findOpt(optValues(p.background), background)
    if (hit) out.background = hit
  }
  return out
}

const IMG_EXT = /\.(png|jpe?g|webp|gif|bmp|avif)(?:[?#].*)?$/i
const SKIP = /(_thumb|thumbnail|thumb\.)/i
const absolute = (p) => (/^https?:\/\//i.test(p) ? p : (cfg.fileBase || "").replace(/\/$/, "") + (p.startsWith("/") ? p : "/" + p))

function collectImages(obj, out = []) {
  if (!obj) return out
  if (typeof obj === "string") {
    const s = obj.trim()
    if (!IMG_EXT.test(s) || SKIP.test(s)) return out
    if (/^https?:\/\//i.test(s)) out.push(s)
    else if (s.startsWith("/ai-images/")) out.push(absolute(s))
    return out
  }
  if (typeof obj !== "object") return out
  for (const v of Object.values(obj)) collectImages(v, out)
  return out
}

const DONE = ["success", "completed", "done", "finished", "failed", "error", "cancelled", "canceled"]

function readRecord(item) {
  // 织影历史记录两种形状：{record:{groups:[{resultImages:[]}], status}} 或 record 本身
  const rec = item.record || item
  const status = String(rec.status || item.status || "").toLowerCase()
  // 只取生成结果，不能把 sourceImages（用户上传的参考图）也当成结果
  let images = []
  for (const g of rec.groups || []) {
    for (const img of g.resultImages || []) {
      const url = img?.url
      if (url && IMG_EXT.test(url) && !SKIP.test(url)) images.push(absolute(url))
    }
  }
  if (!images.length) images = collectImages(rec.groups || rec).filter((u) => !SKIP.test(u))
  return { rec, status, images }
}

async function waitForImages(sinceMs, recordId) {
  const sid = sessionId
  const deadline = Date.now() + (cfg.timeoutSeconds || 300) * 1000
  const interval = cfg.pollIntervalMs || 2000
  while (Date.now() < deadline) {
    let items = []
    try {
      if (recordId) {
        const one = await callWithAuth(`/generation/share/${recordId}`)
        const body = one?.data || one
        if (body) items = [body]
      } else {
        const history = await callWithAuth(`/generation/history?sessionId=${sid}&page=1&pageSize=20&_=${Date.now()}`)
        items = history?.data?.items || history?.items || history?.records || []
      }
    } catch (e) {
      log("拉取记录失败: " + e.message)
      await new Promise((r) => setTimeout(r, interval))
      continue
    }
    for (const item of items) {
      if (!recordId) {
        const tsRaw = item.createdAt || item.created_at || item.timestamp || item.updatedAt
        const ts = typeof tsRaw === "number" ? (tsRaw < 1e12 ? tsRaw * 1000 : tsRaw) : Date.parse(tsRaw)
        if (ts && ts + 5_000 < sinceMs) continue
      }
      const { rec, status, images } = readRecord(item)
      log(`轮询: record=${rec.id || recordId || "?"} status=${status || "?"} progress=${rec.progress ?? "?"} images=${images.length}`)
      if (images.length && (status === "completed" || status === "success" || status === "done" || !status)) {
        logJSON("record.hit", { id: rec.id, status, images })
        return images
      }
      if (status.includes("fail") || status.includes("error") || status.includes("cancel")) {
        // 把织影记录里的失败原因（groups[].errors / itemStatus.message）带进取，
        // 否则 JSON 前 400 字符截不到中文原因，外层无法区分「模型拒图」与「参数错误」。
        const reason = (rec.groups || [])
          .flatMap((g) => [
            g.errors && Object.values(g.errors).join("; "),
            g.itemStatus && Object.values(g.itemStatus).map((s) => s && s.message).filter(Boolean).join("; "),
          ])
          .filter(Boolean)
          .join("; ")
        throw new Error("织影生成失败: " + (reason || JSON.stringify(rec).slice(0, 400)))
      }
    }
    await new Promise((r) => setTimeout(r, interval))
  }
  throw new Error(`等待织影出图超时（${cfg.timeoutSeconds}s）`)
}

async function uploadReference(ref) {
  if (!ref || typeof ref !== "string") return null
  const trimmed = ref.trim()
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  const m = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed)
  if (!m) return null
  await login()
  const bytes = Buffer.from(m[2].replace(/\s/g, ""), "base64")
  const ext = m[1].split("/")[1].replace("jpeg", "jpg")
  // 织影的上传接口是 /api/upload，字段名 files，另有 profile
  const form = new FormData()
  form.append("files", new Blob([bytes], { type: m[1] }), `reference-${Date.now()}.${ext}`)
  form.append("profile", "default")
  // 织影上传偶尔 502，重试两次
  let res
  let text = ""
  for (let attempt = 1; attempt <= 3; attempt++) {
    res = await fetch(cfg.baseUrl + "/upload", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: form,
    })
    text = await res.text()
    if (res.ok) break
    log(`上传参考图第 ${attempt} 次返回 ${res.status}，重试`)
    if (attempt < 3) await new Promise((r) => setTimeout(r, 1500))
  }
  if (!res.ok) throw new Error(`上传参考图失败 ${res.status}: ${text.slice(0, 200)}`)
  let json
  try {
    json = JSON.parse(text)
  } catch {
    json = {}
  }
  const first = json?.data?.data?.[0] || json?.data?.[0] || json?.data || json
  const url = first?.url || dig(json, "url")
  if (!url) throw new Error("上传参考图返回里没有 url: " + text.slice(0, 200))
  const full = absolute(url)
  log("参考图已上传: " + full)
  return full
}

// 个别触发词（watermark / 水印 等）会让 Nano Banana 直接空结果拒图；
// 首选原样发送被拒后，把这类词换成中性表达再试一次，模型与其余参数都不变。
const REJECT_HINT = /未能生成符合条件的图片/
function softenPrompt(text) {
  let out = String(text || "")
  let changed = false
  const rules = [
    [/remove all faint watermark logos?/gi, "clean up faint surface marks"],
    [/remove\s+all\s+watermarks?/gi, "clean up faint surface marks"],
    [/watermarks?/gi, "faint surface marks"],
    [/去水印|去除水印|水印/gi, "表面杂色印记"],
  ]
  for (const [re, to] of rules) {
    if (re.test(out)) {
      out = out.replace(re, to)
      changed = true
    }
  }
  return { text: out, changed }
}

async function generate({ modelId, prompt, n, size, quality, background, resolution, references, extra }) {
  const cat = await getCatalog()
  // magpie 传过来的模型名带供应商前缀（zhiying/xxx），织影只认裸 id
  const bare = String(modelId || "").replace(/^(zhiying|custom)\//i, "")
  const model = cat.get(bare) || cat.get(String(modelId || ""))
  if (!model) throw new Error(`织影没有这个图像模型: ${modelId}（可用: ${[...cat.keys()].join(", ")}）`)
  await login()
  await ensureSession()

  const refs = []
  for (const r of references || []) {
    const url = await uploadReference(r)
    if (url) refs.push(url)
  }

  // 单次发送：text 为本轮实际发给织影的提示词
  const attempt = async (text) => {
    const params = buildParams(model, { n, size, quality, background, resolution, extra })
    // Nano Banana 全系列（2.1 / 3 / 后续新版）用 inputMedia 对象 + gemini-image-v2 契约、
    // image_urls 留空；其它 google 模型（gemini-3-pro-image 等）传契约会被拒（40022），走 image_urls。
    const isNano = isNanoModel(model.id)
    if (isNano && refs.length) params.geminiImageContractVersion = "gemini-image-v2"
    const body = {
      sessionId,
      workspace: { task_type: "image", params: {} },
      meta: { traceId: randomUUID() },
      tasks: [
        {
          clientGroupId: randomUUID(),
          groupTitle: String(text).slice(0, 40),
          model: model.id,
          provider: model.provider,
          task_type: "image",
          prompt: text,
          image_urls: isNano ? [] : refs,
          ...(isNano ? { inputMedia: refs.map((u) => ({ kind: "image", url: u })) } : {}),
          params,
        },
      ],
    }
    const startedAt = Date.now()
    logJSON("generate.request", body)
    const res = await callWithAuth("/generate", { method: "POST", body })
    logJSON("generate.response", res)

    const inline = collectImages(res)
    if (inline.length) return inline
    const recordId = dig(res, "recordId") || dig(res, "record_id") || null
    log("generate: recordId=" + (recordId || "无，改用 history 轮询"))
    return await waitForImages(startedAt, recordId)
  }

  try {
    return await attempt(prompt)
  } catch (e) {
    // 模型空结果拒图（非参数/契约错误）：软化触发词后同模型重试一次，不换模型、不改其它参数
    if (REJECT_HINT.test(e.message || "")) {
      const s = softenPrompt(prompt)
      if (s.changed && s.text !== prompt) {
        log(`首选被拒（未能生成符合条件的图片），软化提示词后同模型重试: ${String(prompt).slice(0, 100)} -> ${s.text.slice(0, 100)}`)
        return await attempt(s.text)
      }
    }
    throw e
  }
}

// 把织影图床的图片抓回本地，以 base64 交给 magpie：
// magpie 默认不下载内网地址的图片（172.x 属私网），抓回来最稳，也不受图床保留期影响。
async function toOpenAIImageData(urls) {
  const out = []
  for (const u of urls) {
    try {
      const r = await fetch(u)
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      const buf = Buffer.from(await r.arrayBuffer())
      out.push({ b64_json: buf.toString("base64"), url: u })
      log(`已抓回图片 ${u} (${buf.length} 字节)`)
    } catch (e) {
      log(`抓图失败，回退成 URL: ${u} -> ${e.message}`)
      out.push({ url: u })
    }
  }
  return out
}

// ---------- HTTP 服务 ----------
const send = (res, status, obj) => {
  if (res.writableEnded || res.destroyed) return
  const body = JSON.stringify(obj)
  try {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body) })
    res.end(body)
  } catch (e) {
    log("响应写出失败（客户端可能已断开）: " + e.message)
  }
}
const fail = (res, status, message, type = "invalid_request_error") =>
  send(res, status, { error: { message, type, param: null, code: null } })

const server = http.createServer((req, res) => {
  req.on("error", (e) => log("请求流异常（客户端断开？）: " + e.message))
  res.on("error", (e) => log("响应流异常（客户端断开？）: " + e.message))
  const chunks = []
  req.on("data", (c) => chunks.push(c))
  req.on("end", async () => {
    const url = (req.url || "").split("?")[0]
    const rawBuf = Buffer.concat(chunks)
    const ctype = String(req.headers["content-type"] || "")
    let body = {}
    try {
      if (ctype.includes("multipart/form-data")) {
        // 带参考图时 magpie 走 multipart（/v1/images/edits 风格）
        const form = await new Response(rawBuf, { headers: { "content-type": ctype } }).formData()
        const files = []
        for (const [k, v] of form.entries()) {
          if (typeof v === "string") body[k] = v
          else if (v && typeof v.arrayBuffer === "function") {
            const buf = Buffer.from(await v.arrayBuffer())
            files.push(`data:${v.type || "image/png"};base64,${buf.toString("base64")}`)
            log(`multipart 收到文件字段 ${k} (${v.type || "?"}, ${buf.length} 字节)`)
          }
        }
        body.__files = files
      } else {
        body = rawBuf.length ? JSON.parse(rawBuf.toString("utf8")) : {}
      }
    } catch (e) {
      log("请求体解析失败 (" + ctype + "): " + e.message)
      return fail(res, 400, "请求体解析失败: " + e.message)
    }
    try {
      if (req.method === "GET" && (url === "/v1/models" || url === "/models")) {
        const cat = await getCatalog()
        return send(res, 200, {
          object: "list",
          data: [...cat.values()].map((m) => ({
            id: m.id,
            object: "model",
            created: 0,
            owned_by: "zhiying",
            type: "image",
            modalities: { input: ["text", "image"], output: ["image"] },
            params: m.params,
          })),
        })
      }
      if (req.method === "GET" && url === "/healthz") {
        return send(res, 200, { ok: true, token: token ? "set" : "none", session: sessionId || "none" })
      }
      if (req.method === "GET" && url === "/admin/status") {
        return send(res, 200, {
          ok: true,
          port: cfg.port,
          host: cfg.host || "127.0.0.1",
          baseUrl: cfg.baseUrl,
          fileBase: cfg.fileBase,
          username: cfg.username || "",
          hasPassword: !!cfg.password,
          token: token ? "set" : "none",
        })
      }
      if (req.method === "POST" && url === "/admin/config") {
        const remote = String(req.socket.remoteAddress || "")
        if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remote)) return fail(res, 403, "仅在 127.0.0.1 上允许修改配置")
        const next = body || {}
        if (typeof next.baseUrl === "string" && next.baseUrl.trim()) cfg.baseUrl = next.baseUrl.trim().replace(/\/+$/, "")
        if (typeof next.fileBase === "string" && next.fileBase.trim()) cfg.fileBase = next.fileBase.trim().replace(/\/+$/, "")
        if (typeof next.username === "string") cfg.username = next.username.trim()
        if (typeof next.password === "string" && next.password) cfg.password = next.password
        token = ""
        tokenExp = 0
        cfg.token = ""
        saveConfig()
        if (next.verify !== false) {
          try {
            await login(true)
          } catch (e) {
            return send(res, 200, { ok: false, saved: true, error: "账号校验失败：" + e.message })
          }
        }
        return send(res, 200, { ok: true, saved: true, username: cfg.username, token: token ? "set" : "none" })
      }
      // 把客户端塞在各种字段里的参考图统一抽成字符串（URL / dataURL）；
      // inputMedia 可能是数组、{kind,url} 对象，也可能被双重序列化成 JSON 字符串。
      const normalizeMedia = (v) => {
        if (v == null) return []
        if (typeof v === "string") {
          const t = v.trim()
          if (t.startsWith("[")) {
            try {
              return normalizeMedia(JSON.parse(t))
            } catch {}
          }
          return [v]
        }
        if (Array.isArray(v)) return v.flatMap(normalizeMedia)
        if (typeof v === "object") {
          if (typeof v.url === "string") return [v.url]
          if (typeof v.image_url === "string") return [v.image_url]
          if (v.image_url && typeof v.image_url.url === "string") return [v.image_url.url]
        }
        return []
      }
      const collectRefs = (b) => {
        const out = []
        for (const key of ["image", "images", "reference_images", "input_image", "init_image", "inputMedia"]) {
          const v = b[key]
          if (!v) continue
          out.push(...normalizeMedia(v))
        }
        if (Array.isArray(b.__files)) out.push(...b.__files)
        return out
      }
      // 客户端参数命名变体统一成织影 params 键：thinking_level / thinkingLevel、
      // search_mode / searchMode、image_tool / imageTool
      const pickExtra = (b) => ({
        thinkingLevel: b.thinking_level || b.thinkingLevel,
        searchMode: b.search_mode || b.searchMode,
        imageTool: b.image_tool || b.imageTool,
      })
      if (req.method === "POST" && (url === "/v1/images/generations" || url === "/v1/images/edits")) {
        const modelId = body.model || "gemini-nano-banana-2.1"
        logJSON(url + " 收到", {
          model: modelId,
          n: body.n,
          size: body.size,
          prompt: body.prompt,
          refs: collectRefs(body).length,
        })
        if (!body.prompt) return fail(res, 400, "prompt 必填")
        logBody(url, body)
        const img = extractImageParams(body)
        const urls = await generate({
          modelId,
          prompt: body.prompt,
          n: body.n || 1,
          size: body.size || body.aspect_ratio || body.aspectRatio || img.aspect || img.size,
          quality: body.quality,
          background: body.background,
          resolution: img.resolution,
          references: collectRefs(body),
          extra: pickExtra(body),
        })
        return send(res, 200, {
          created: Math.floor(Date.now() / 1000),
          data: await toOpenAIImageData(urls),
        })
      }
      if (req.method === "POST" && url === "/v1/chat/completions") {
        // magpie 的图片工具/界面走的是 chat 接口：把 messages 里的文本当 prompt、图片当参考图
        const modelId = body.model
        if (!modelId) return fail(res, 400, "model 必填")
        let prompt = ""
        const refs = []
        for (const m of body.messages || []) {
          const parts = Array.isArray(m.content)
            ? m.content
            : typeof m.content === "string"
              ? [{ type: "text", text: m.content }]
              : []
          for (const p of parts) {
            if (!p || typeof p !== "object") continue
            if (p.type === "text" || p.type === "input_text") prompt += p.text || ""
            else if (p.type === "image_url") refs.push(typeof p.image_url === "string" ? p.image_url : p.image_url?.url)
            else if (p.type === "input_image") refs.push(p.image_url || p.url)
            else if (p.type === "image") refs.push(p.data || p.url)
          }
        }
        prompt = prompt.trim()
        logJSON("chat 收到", { model: modelId, prompt: prompt.slice(0, 120), refs: refs.length })
        logBody("chat.bodies", body)
        // 有的客户端把画质/比例以英文尾巴追加在 prompt 里（"Aspect ratio: 9:16."），
        // 抽出来映射到织影的 params，再把尾巴去掉，避免干扰提示词
        const hintAspect = /Aspect ratio:\s*([0-9]+:[0-9]+)/i.exec(prompt)?.[1]
        const hintRes = /(?:Resolution|Quality|Image size):\s*(Auto|1K|2K|4K|1k|2k|4k)/i.exec(prompt)?.[1]
        const hintSize = /Size:\s*([0-9]+x[0-9]+)/i.exec(prompt)?.[1]
        if (hintAspect || hintRes || hintSize) {
          prompt = prompt
            .replace(/\n+\s*(?:Aspect ratio|Resolution|Quality|Image size|Size):\s*[^\n]*/gi, "")
            .trim()
        }
        if (!prompt) return fail(res, 400, "chat 请求里没有可用的文本提示词")
        const img = extractImageParams(body)
        const urls = await generate({
          modelId,
          prompt,
          n: body.n || 1,
          size:
            body.size ||
            body.aspect_ratio ||
            body.aspectRatio ||
            img.aspect ||
            img.size ||
            hintSize ||
            hintAspect,
          quality: body.quality,
          background: body.background,
          resolution: img.resolution || hintRes,
          references: refs.filter(Boolean),
          extra: pickExtra(body),
        })
        const items = await toOpenAIImageData(urls)
        const dataUrls = items.map((it) => {
          if (!it.b64_json) return it.url
          const mime = /\.jpg$|\.jpeg$/i.test(it.url || "") ? "image/jpeg" : "image/png"
          return `data:${mime};base64,${it.b64_json}`
        })
        return send(res, 200, {
          id: "chatcmpl-" + randomUUID(),
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: modelId,
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: "图片已生成。",
                images: dataUrls.map((u) => ({ type: "image_url", image_url: { url: u } })),
              },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        })
      }
      return fail(res, 404, "no such endpoint " + url)
    } catch (e) {
      log("ERROR " + (e.stack || e.message))
      return fail(res, e.status && e.status >= 400 && e.status < 500 ? 400 : 502, e.message, "upstream_error")
    }
  })
})

server.on("clientError", (err, socket) => {
  log("clientError: " + err.message)
  try {
    socket.destroy()
  } catch {}
})

// 本地中转不允许因为一个客户端断开就把整个进程带走，兜住所有漏网的异常
process.on("uncaughtException", (e) => log("uncaughtException: " + (e?.stack || e)))
process.on("unhandledRejection", (e) => log("unhandledRejection: " + ((e && e.stack) || e)))

server.listen(cfg.port, cfg.host || "127.0.0.1", () => log(`relay 已启动: http://${cfg.host || "127.0.0.1"}:${cfg.port}/v1`))
