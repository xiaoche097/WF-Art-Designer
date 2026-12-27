/**
 * 图层文本识别（本地离线引擎）
 *
 * 能力来自「本文图层识别插件 / TypeLift 2.0.1」：RapidOCR 找文字块 + LaMa 修补原字区域，
 * 再由宿主按识别结果在原位重建可编辑文字层。面板与引擎用文件 IPC：
 * 面板把 tl<时间戳>.req（JSON）与 tl<时间戳>.rgb（原始像素）写进本插件自己的 PluginData 目录，
 * 后台 Python 助手（services\typelift\bridge.py）轮询该目录，把结果写回 tl<时间戳>.out。
 *
 * 引擎运行时（便携 Python + LaMa 模型，约 600MB）不随安装包分发，放在
 * C:\ProgramData\WF美工助手\typelift，由「安装识别引擎」从共享盘带进度复制。
 *
 * 注意：UXP 宿主 bundle 里没有 Node 的 fs/path，只能用 localFileSystem 判存在与读写。
 */
const { app, core, imaging, constants } = require("photoshop");
const storage = require("uxp").storage;
const shell = require("uxp").shell;
const lfs = storage.localFileSystem;

const PROGRAM_DATA = process.env.ProgramData || "C:\\ProgramData";
const WFA_HOME = PROGRAM_DATA + "\\WF美工助手";
const ENGINE_DIR = WFA_HOME + "\\typelift";
const SCRIPT_DIR = WFA_HOME + "\\services\\typelift";

const PROFILE = "sRGB IEC61966-2.1";
const MAX_PIXELS = 6000000;
const MAX_SIDE = 8000;
const TIMEOUT_PING = 6000;
const TIMEOUT_AUTO = 240000;
const TIMEOUT_CHOOSE = 600000;

/** pdftotext 风格的字体名 → Photoshop 里能识别的 PostScript 名 */
const FONT_ALIASES = {
    "JuliusSansOne-Regular": "JuliusSansOne-Regular",
    "Montserrat-Light": "Montserrat-Light",
    "Montserrat-Regular": "Montserrat-Regular",
    "Montserrat-ExtraLight": "Montserrat-ExtraLight",
    "Lato-Light": "Lato-Light",
    "Raleway-Light": "Raleway-Light",
    Candaral: "Candara-Light",
    "Cinzel-Regular": "Cinzel-Regular",
    PERTILI: "PerpetuaTitlingMT-Light",
    FELIXTI: "FelixTitlingMT",
    GOTHIC: "CenturyGothic",
    arial: "ArialMT",
    arialbd: "Arial-BoldMT",
    ariali: "Arial-ItalicMT",
    arialbi: "Arial-BoldItalicMT",
    arialn: "ArialNarrow",
    arialnb: "ArialNarrow-Bold",
    calibri: "Calibri",
    calibrib: "Calibri-Bold",
    calibril: "Calibri-Light",
    segoeui: "SegoeUI",
    segoeuib: "SegoeUI-Bold",
    segoeuil: "SegoeUI-Light",
    tahoma: "Tahoma",
    tahomabd: "Tahoma-Bold",
    verdana: "Verdana",
    verdanab: "Verdana-Bold",
    times: "TimesNewRomanPSMT",
    timesbd: "TimesNewRomanPS-BoldMT",
    georgia: "Georgia",
    georgiab: "Georgia-Bold",
    msyh: "MicrosoftYaHei",
    msyhbd: "MicrosoftYaHei-Bold",
    simsun: "SimSun",
    simhei: "SimHei",
};

function sleep(ms) {
    return new Promise((done) => setTimeout(done, ms));
}

async function fileExists(absPath) {
    const forward = String(absPath).replace(/\\/g, "/");
    for (const url of ["file:/" + forward, "file:///" + forward]) {
        try {
            await lfs.getEntryWithUrl(url);
            return true;
        } catch (_) { /* 换下一种写法 */ }
    }
    return false;
}

/** 引擎运行时是否已安装到本机 */
export async function engineInstalled() {
    return (await fileExists(ENGINE_DIR + "\\python\\pythonw.exe"))
        && (await fileExists(ENGINE_DIR + "\\LaMa14\\engine.py"))
        && (await fileExists(ENGINE_DIR + "\\TypeLift-1.9"));
}

/** base64 → 原始字节（UXP 宿主里没有 Buffer/atob 保证） */
function decodeBase64(text) {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const clean = String(text || "").replace(/=+$/, "");
    const bytes = new Uint8Array(Math.floor(clean.length * 6 / 8));
    let bits = 0;
    let value = 0;
    let index = 0;
    for (let i = 0; i < clean.length; i++) {
        const at = chars.indexOf(clean[i]);
        if (at < 0) continue;
        value = (value << 6) | at;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            bytes[index++] = (value >> bits) & 255;
        }
    }
    return bytes;
}

/**
 * 发一次文件 IPC 请求。
 * raw 为像素字节时先写 .rgb，再写 .req，然后轮询同名的 .out。
 */
async function request({ mode, w = 0, h = 0, c = 1, raw = null, targets = null, timeoutMs = TIMEOUT_AUTO }) {
    const root = await lfs.getDataFolder();
    const key = "tl" + Date.now() + Math.floor(Math.random() * 1000000);
    let input = null;
    let job = null;
    let output = null;
    try {
        if (raw) {
            input = await root.createFile(key + ".rgb", { overwrite: false });
            await input.write(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength), { format: storage.formats.binary });
        }
        job = await root.createFile(key + ".req", { overwrite: false });
        await job.write(JSON.stringify({ mode, w, h, c, targets }));
        const until = Date.now() + timeoutMs;
        while (Date.now() < until) {
            await sleep(mode === "choose" ? 550 : 240);
            const entries = await root.getEntries();
            const hit = entries.find((entry) => entry.name === key + ".out");
            if (hit) {
                output = hit;
                const reply = JSON.parse(await hit.read());
                if (reply && reply.error) throw Error(reply.error);
                return reply;
            }
        }
        throw Error("本地识别引擎没有响应。请点「启动引擎」，或重装识别引擎。数据目录：" + root.nativePath);
    } finally {
        for (const file of [output, job, input]) {
            if (!file) continue;
            try { await file.delete(); } catch (_) { /* 已删除或不可删，忽略 */ }
        }
    }
}

async function helperAlive() {
    try {
        const reply = await request({ mode: "ping", timeoutMs: TIMEOUT_PING });
        return { ok: !!(reply && reply.ok), version: (reply && reply.version) || "" };
    } catch (_) {
        return { ok: false, version: "" };
    }
}

async function requireHelper() {
    if (!(await engineInstalled())) {
        throw Error("还没有安装本地识别引擎（约 600MB）。请先点「安装识别引擎」，从共享盘复制到本机后即可离线识别。");
    }
    const alive = await helperAlive();
    if (!alive.ok) {
        throw Error("识别引擎没在运行。点「启动引擎」后再试（首次启动约 5 秒）。");
    }
    return alive;
}

async function openScript(name) {
    const candidates = [SCRIPT_DIR + "\\" + name + ".vbs", SCRIPT_DIR + "\\" + name + ".cmd"];
    for (const file of candidates) {
        if (!(await fileExists(file))) continue;
        const failure = await shell.openPath(file, "WF美工助手 · 图层文本识别");
        if (failure) throw Error(String(failure));
        return { ok: true, path: file };
    }
    throw Error("找不到脚本：" + SCRIPT_DIR + "\\" + name + ".*，请重装安装包。");
}

/** 面板打开或刷新时用：引擎是否装好、助手是否在跑 */
export async function status() {
    const installed = await engineInstalled();
    const alive = installed ? await helperAlive() : { ok: false, version: "" };
    return {
        ok: true,
        installed,
        running: alive.ok,
        version: alive.version,
        engineDir: ENGINE_DIR,
        scriptDir: SCRIPT_DIR,
    };
}

export async function startEngine() {
    if (!(await engineInstalled())) {
        throw Error("还没有安装本地识别引擎，请先点「安装识别引擎」。");
    }
    const opened = await openScript("start-helper");
    await sleep(1200);
    const alive = await helperAlive();
    if (!alive.ok) throw Error("启动脚本已打开，但引擎还没响应。等 5 秒再点「刷新状态」；仍不行请点「安装识别引擎」修复。");
    return { ok: true, version: alive.version, script: opened.path };
}

export async function stopEngine() {
    await openScript("stop-helper");
    return { ok: true };
}

/** 打开带进度的安装窗口（从共享盘复制 600MB 运行时） */
export async function installEngine() {
    const opened = await openScript("install-engine");
    return { ok: true, path: opened.path, note: "已打开安装窗口，复制进度在外部窗口里显示。" };
}

/** 把识别结果建层并放到顶层，撤销时一次性回退 */
async function runRecognize(ctx, mode) {
    const doc = app.activeDocument;
    if (!doc) throw Error("请先打开一张图片");
    const sel = doc.selection.bounds;
    const box = sel || { left: 0, top: 0, right: doc.width, bottom: doc.height };
    const scope = sel ? "选区" : "整图";
    const w = Math.round(box.right - box.left);
    const h = Math.round(box.bottom - box.top);
    if (w * h > MAX_PIXELS || w > MAX_SIDE || h > MAX_SIDE) {
        throw Error(scope + "过大，请分区框选（每次不超过 600 万像素，单边不超过 8000）");
    }
    if (w < 15 || h < 10) throw Error("识别区域过小，请重新框选");

    const { imageData } = await imaging.getPixels({
        documentID: doc.id,
        sourceBounds: { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
        colorSpace: "RGB",
        colorProfile: PROFILE,
        componentSize: 8,
        applyAlpha: false,
    });
    let raw;
    let components;
    try {
        if (imageData.width !== w || imageData.height !== h) throw Error("选区超出画布");
        components = imageData.components;
        raw = new Uint8Array(await imageData.getData({ chunky: true }));
    } finally {
        imageData.dispose();
    }

    const result = await request({ mode, w, h, c: components, raw, timeoutMs: TIMEOUT_AUTO });
    const only = mode === "text";
    const pixels = only ? null : decodeBase64(result.patch);
    if ((!only && pixels.length !== w * h * 4) || !result.blocks || !result.blocks.length) {
        throw Error("引擎返回的修补像素不完整，请重试或缩小选区");
    }
    if (ctx.isCancelled) return { cancelled: true };

    const control = ctx.hostControl;
    const history = await control.suspendHistory({ documentID: doc.id, name: "WF美工助手 · 图层文本识别" });
    let ok = false;
    try {
        const layers = [];
        let fix = null;
        if (!only) {
            fix = await doc.createLayer({ name: "原字修补 · 隐藏可对比" });
            const patch = await imaging.createImageDataFromBuffer(pixels, {
                width: w, height: h, components: 4, chunky: true, colorSpace: "RGB", colorProfile: PROFILE,
            });
            try {
                await imaging.putPixels({ documentID: doc.id, layerID: fix.id, imageData: patch, targetBounds: { left: box.left, top: box.top }, replace: true });
            } finally {
                patch.dispose();
            }
            layers.push(fix);
        }

        let original = null;
        if (result.ink) {
            original = await doc.createLayer({ name: "原笔迹参考 · 像素层" });
            const ink = await imaging.createImageDataFromBuffer(decodeBase64(result.ink), {
                width: w, height: h, components: 4, chunky: true, colorSpace: "RGB", colorProfile: PROFILE,
            });
            try {
                await imaging.putPixels({ documentID: doc.id, layerID: original.id, imageData: ink, targetBounds: { left: box.left, top: box.top }, replace: true });
            } finally {
                ink.dispose();
            }
            layers.push(original);
        }

        for (const block of result.blocks.slice().reverse()) {
            layers.push(await place(doc, box, block));
        }

        const head = String(result.blocks[0].text || "").replace(/\r/g, " ").slice(0, 38) || "文字";
        const group = await doc.createLayerGroup({
            fromLayers: layers,
            name: "图层文本识别 · " + head + (only ? " · 纯文字" : ""),
        });
        if (!group) throw Error("建立图层组失败");
        if (doc.layers[0].id !== group.id) await group.move(doc.layers[0], constants.ElementPlacement.PLACEBEFORE);
        if (doc.layers[0].id !== group.id || group.parent) throw Error("新组没能移到顶层，本次改动已撤回");
        if (fix && group.layers[group.layers.length - 1].id !== fix.id) {
            await fix.move(group.layers[group.layers.length - 1], constants.ElementPlacement.PLACEAFTER);
        }
        if (original) original.visible = false;
        ok = true;
    } finally {
        await control.resumeHistory(history, ok);
    }

    return {
        ok: true,
        scope,
        width: w,
        height: h,
        blocks: result.blocks.length,
        hasInk: !!result.ink,
        group: "图层文本识别 · " + (String(result.blocks[0].text || "").replace(/\r/g, " ").slice(0, 38) || "文字"),
    };
}

/** 建一层文字并拟合到识别出的包围盒里 */
async function place(doc, box, block) {
    const color = new app.SolidColor();
    color.rgb.red = block.color[0];
    color.rgb.green = block.color[1];
    color.rgb.blue = block.color[2];
    const opts = {
        contents: block.text,
        fontName: block.font.indexOf("ps:") === 0 ? block.font.slice(3) : (FONT_ALIASES[block.font] || "ArialMT"),
        fontSize: block.size,
        position: { x: box.left + block.x, y: box.top + block.y + block.size },
        textColor: color,
    };
    const family = /palatino|perpetua|times|bask|georgia|garamond|bodoni|oldstandard|bellmt|serif|baiti|sylfaen|calisto|cambria|constantia|playfair/i
        .test(opts.fontName);
    const choices = [opts.fontName].concat(
        block.script ? ["AlexBrush-Regular", "EdwardianScriptITC"] : family ? ["BellMT", "TimesNewRomanPSMT"] : ["ArialMT"]
    );

    const layer = await doc.createTextLayer({ ...opts, fontName: "ArialMT" });
    if (!layer) throw Error("无法创建文字层");
    let matched = false;
    for (const font of choices) {
        try {
            layer.textItem.characterStyle.font = font;
            if (layer.textItem.characterStyle.font === font) {
                matched = true;
                if (font !== opts.fontName) block.confidence = 0;
                break;
            }
        } catch (_) { /* 试下一个候选字体 */ }
    }
    if (!matched) throw Error("Photoshop 无法加载所选字体，未修改原图");

    const item = layer.textItem;
    const character = item.characterStyle;
    item.paragraphStyle.justification = constants.Justification[block.align];
    character.tracking = 0;
    character.horizontalScale = 100;
    character.verticalScale = 100;
    if (block.leading) {
        // 属性名在不同 UXP 版本里有 useAutoLeading / autoLeading 两种，取能用的那个，都不支持就只设行距
        try {
            character.useAutoLeading = false;
        } catch (_) {
            try { character.autoLeading = false; } catch (__) { /* 只需下面的固定行距 */ }
        }
        character.leading = block.leading * 72 / doc.resolution;
    }

    let bounds = layer.bounds;
    const lines = block.text.split("\r").length;
    if (bounds.bottom > bounds.top) {
        const target = block.h - block.leading * (lines - 1);
        const actual = bounds.bottom - bounds.top - block.leading * (lines - 1);
        if (actual > 0) character.size = character.size * Math.max(0.65, Math.min(1.45, target / actual));
    }

    const span = Math.max(...block.text.split("\r").map((line) => line.length)) - 1;
    bounds = layer.bounds;
    if (!block.script && span > 0) {
        const minTrack = /[a-z]/.test(block.text) ? -12 : -18;
        const minSize = character.size * 0.915;
        for (let i = 0; i < 4; i++) {
            bounds = layer.bounds;
            const width = bounds.right - bounds.left;
            const delta = block.w - width;
            if (Math.abs(delta) <= 1) break;
            const px = character.size * doc.resolution / 72;
            const next = Math.round(character.tracking + 1000 * delta / (span * px));
            if (next < minTrack && character.size > minSize + 0.02 && i < 3) {
                const factor = block.w / Math.max(1, width + (minTrack - character.tracking) * span * px / 1000);
                character.size = Math.max(minSize, character.size * factor);
                continue;
            }
            character.tracking = Math.max(minTrack, Math.min(450, next));
        }
    }

    bounds = layer.bounds;
    const ratio = block.w / Math.max(1, bounds.right - bounds.left);
    if (block.script && Math.abs(1 - ratio) > 0.015) {
        character.horizontalScale = Math.max(72, Math.min(140, 100 * ratio));
    }

    bounds = layer.bounds;
    const offset = block.align === "CENTER" ? 0.5 : block.align === "RIGHT" ? 1 : 0;
    await layer.translate(
        Math.round(box.left + block.x - bounds.left + offset * (block.w - bounds.right + bounds.left)),
        Math.round(box.top + block.y - bounds.top)
    );
    layer.name = (block.confidence < 0.9 ? "[校对] " : "") + block.text.replace(/\r/g, " ");
    return layer;
}

/** 面板「一键还原」 */
export async function recognize(payload = {}) {
    const mode = payload.mode === "text" ? "text" : "auto";
    await requireHelper();
    const started = Date.now();
    let summary = null;
    await core.executeAsModal(async (ctx) => {
        summary = await runRecognize(ctx, mode);
    }, { commandName: "WF 美工助手 · 图层文本识别" });
    return { ...(summary || {}), elapsedMs: Date.now() - started };
}

function collectTexts(node) {
    const texts = [];
    let reference = null;
    function add(layer) {
        if (layer.kind === constants.LayerKind.TEXT) {
            texts.push({ id: layer.id, text: layer.textItem.contents, font: layer.textItem.characterStyle.font });
        } else if (layer.kind === constants.LayerKind.GROUP) {
            for (const child of layer.layers) add(child);
        } else if (layer.name.indexOf("原笔迹参考") === 0) {
            reference = layer;
        }
    }
    add(node);
    return { texts, reference };
}

async function alphaOf(doc, reference) {
    if (!reference) return {};
    try {
        const box = reference.bounds;
        const w = box.right - box.left;
        const h = box.bottom - box.top;
        if (w * h > 2000000 || !w || !h) return {};
        const { imageData } = await imaging.getPixels({
            documentID: doc.id,
            layerID: reference.id,
            sourceBounds: { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
            componentSize: 8,
            colorSpace: "RGB",
            applyAlpha: false,
        });
        try {
            if (imageData.components !== 4) return {};
            const source = await imageData.getData({ chunky: true });
            const raw = new Uint8Array(imageData.width * imageData.height);
            for (let i = 0; i < raw.length; i++) raw[i] = source[i * 4 + 3];
            return { w: imageData.width, h: imageData.height, raw };
        } finally {
            imageData.dispose();
        }
    } catch (_) {
        return {};
    }
}

function findLayer(node, id) {
    for (const layer of node.layers) {
        if (layer.id === id) return layer;
        if (layer.kind === constants.LayerKind.GROUP) {
            const hit = findLayer(layer, id);
            if (hit) return hit;
        }
    }
    return null;
}

async function applyFont(ctx, docId, groupId, targets, choice) {
    const doc = app.activeDocument;
    if (!doc || doc.id !== docId || doc.activeLayers.length !== 1 || doc.activeLayers[0].id !== groupId) {
        throw Error("选中的组已改变，没有改图层，请重新选中");
    }
    const group = doc.activeLayers[0];
    const chosen = targets.filter((item) => choice.ids.includes(item.id));
    if (!chosen.length || chosen.length !== choice.ids.length) throw Error("选中的文字已改变");

    const control = ctx.hostControl;
    const history = await control.suspendHistory({ documentID: doc.id, name: "WF美工助手 · 重选字体" });
    let ok = false;
    try {
        for (const target of chosen) {
            const layer = group.id === target.id ? group : findLayer(group, target.id);
            if (!layer || layer.kind !== constants.LayerKind.TEXT
                || layer.textItem.contents !== target.text
                || layer.textItem.characterStyle.font !== target.font) {
                throw Error("原文字已变动，请重新选择");
            }
            const before = layer.bounds;
            const character = layer.textItem.characterStyle;
            const script = /script|brush|whisper|sacramento|carattere|allura|parisienne|vibes|haviland|delafield|windsong|nautigal|qwigley|ephesis|euphoria|meow|islandmoments|beaurivage|arizonia|bilbo|splash|allison|inspiration|norican|cookie|quarrel|waterfall|tangerine|sendflowers|msmadi|passionsconflict|italian|ladoulaise/i
                .test(choice.font);
            character.font = choice.font;
            if (layer.textItem.characterStyle.font !== choice.font) throw Error("Photoshop 还没加载这个字体");
            if (script) character.tracking = 0;
            character.horizontalScale = 100;
            const boxed = layer.bounds;
            const ratio = Math.min(
                (before.right - before.left) / Math.max(1, boxed.right - boxed.left),
                (before.bottom - before.top) / Math.max(1, boxed.bottom - boxed.top)
            );
            character.size = Math.max(0.1, Math.min(1296, character.size * Math.max(0.4, Math.min(2, ratio))));
            const now = layer.bounds;
            await layer.translate(
                Math.round((before.left + before.right - now.left - now.right) / 2),
                Math.round((before.top + before.bottom - now.top - now.bottom) / 2)
            );
            if (layer.textItem.contents !== target.text || layer.textItem.characterStyle.font !== choice.font) {
                throw Error("字体没生效");
            }
        }
        ok = true;
    } finally {
        await control.resumeHistory(history, ok);
    }
}

/** 面板「重选字体」：由 Python 端弹出字体窗口，选完回写并应用 */
export async function swapFont() {
    await requireHelper();
    const doc = app.activeDocument;
    if (!doc || doc.activeLayers.length !== 1) throw Error("请先选中一个文字组或文字层");
    const group = doc.activeLayers[0];
    const groupId = group.id;
    const docId = doc.id;

    let texts = [];
    let alpha = {};
    await core.executeAsModal(async () => {
        const collected = collectTexts(group);
        texts = collected.texts;
        if (!texts.length) throw Error("选中的组里没有可编辑文字");
        if (texts.length > 80) throw Error("请选择更小的文字组（单次不超过 80 层）");
        alpha = await alphaOf(doc, texts.length === 1 ? collected.reference : null);
    }, { commandName: "WF 美工助手 · 读取文字层" });

    const choice = await request({
        mode: "choose",
        w: alpha.w || 0,
        h: alpha.h || 0,
        c: 1,
        raw: alpha.raw || null,
        targets: texts,
        timeoutMs: TIMEOUT_CHOOSE,
    });
    if (!choice || choice.cancel) return { ok: true, cancelled: true };
    if (choice.installed) await sleep(1600);

    await core.executeAsModal(async (ctx) => {
        await applyFont(ctx, docId, groupId, texts, choice);
    }, { commandName: "WF 美工助手 · 重选字体" });

    return { ok: true, font: choice.full, fontName: choice.font, count: choice.ids.length };
}

/** 打开引擎目录，便于排查日志 */
export async function openEngineFolder() {
    try {
        if (await fileExists(ENGINE_DIR)) {
            await shell.openPath(ENGINE_DIR);
            return { ok: true, path: ENGINE_DIR };
        }
        await shell.openPath(SCRIPT_DIR);
        return { ok: true, path: SCRIPT_DIR };
    } catch (error) {
        throw Error("无法打开目录：" + String((error && error.message) || error));
    }
}

export default { status, recognize, swapFont, startEngine, stopEngine, installEngine, openEngineFolder };
