// 法线推边宿主命令：把所选普通像素层沿方向蒙版边界向内/外推移像素，不动蒙版。
// 能力来源：com.doubao.edgelab.uxp 原型；纯算法在 edgePushNormalCore.js。
const { app, action, core, imaging, constants } = require("photoshop");
const { shiftPixels } = require("./edgePushNormalCore");

const LIMIT = 12000000;
const PROFILE = "sRGB IEC61966-2.1";
const MIN_AMOUNT = 0.2;
const MAX_AMOUNT = 5;

function num(v) {
    return Number(v && typeof v === "object" && "value" in v ? v.value : v);
}

function rectOf(b) {
    return { left: num(b.left), top: num(b.top), right: num(b.right), bottom: num(b.bottom) };
}

function toArray(coll) {
    if (!coll) return [];
    try {
        if (Array.isArray(coll)) return coll;
        if (typeof coll.length === "number") {
            const a = [];
            for (let i = 0; i < coll.length; i++) a.push(coll[i]);
            return a;
        }
        if (typeof coll.forEach === "function") {
            const a = [];
            coll.forEach(item => a.push(item));
            return a;
        }
    } catch { /* 层集合类型不确定时按空处理 */ }
    return [];
}

function kindOf(layer) {
    try { return layer.kind || ""; } catch { return ""; }
}

function isGroup(layer) {
    return kindOf(layer) === constants.LayerKind.GROUP || Array.isArray(layer.layers);
}

async function descriptor(docId, layerId) {
    const [info] = await action.batchPlay([{
        _obj: "get",
        _target: [{ _ref: "layer", _id: layerId }, { _ref: "document", _id: docId }],
        _options: { dialogOptions: "dontDisplay" },
    }], {});
    if (!info || info._obj === "error") throw Error(info?.message || "无法读取图层属性");
    return info;
}

// PS 层集合是「上到下」排序，与图层面板一致。
function targetPath(layers, targetId, path) {
    const arr = toArray(layers);
    for (let i = 0; i < arr.length; i++) {
        const layer = arr[i];
        const next = path.concat([{ layer, siblings: arr, index: i }]);
        if (layer.id === targetId) return next;
        if (isGroup(layer)) {
            const found = targetPath(layer.layers, targetId, next);
            if (found) return found;
        }
    }
    return null;
}

// 找方向蒙版：先最近祖先组，再同级「上方」的组。
async function findMask(doc, target) {
    const path = targetPath(doc.layers, target.id, []);
    if (!path) throw Error("无法在当前文档中定位所选层");

    const asMask = async layer => {
        if (!isGroup(layer)) return null;
        const desc = await descriptor(doc.id, layer.id);
        if (!desc.hasUserMask) return null;
        if (desc.userMaskEnabled === false) throw Error(`组「${layer.name}」的像素蒙版被禁用，请先启用`);
        return { layer, desc };
    };

    for (let level = path.length - 2; level >= 0; level--) {
        const mask = await asMask(path[level].layer);
        if (mask) return mask;
    }
    for (let level = path.length - 1; level >= 0; level--) {
        const entry = path[level];
        for (let i = entry.index - 1; i >= 0; i--) {
            const mask = await asMask(entry.siblings[i]);
            if (mask) return mask;
        }
    }
    throw Error("没找到方向蒙版：把带蒙版的组放到所选层上方，或把所选层放进该组");
}

async function push({ dir, amount } = {}) {
    const direction = Number(dir);
    if (direction !== -1 && direction !== 1) throw Error("推边方向无效");
    const step = Number(amount);
    if (!Number.isFinite(step) || step < MIN_AMOUNT || step > MAX_AMOUNT) {
        throw Error(`推边幅度需在 ${MIN_AMOUNT}–${MAX_AMOUNT} 像素之间`);
    }

    return core.executeAsModal(async context => {
        const doc = app.documents.length ? app.activeDocument : null;
        if (!doc || doc.quickMaskMode) throw Error("请打开 Photoshop 文档并退出快速蒙版");
        if (doc.mode !== constants.DocumentMode.RGB) throw Error("法线推边只支持 RGB 文档");
        if (doc.bitsPerChannel !== constants.BitsPerChannelType.EIGHT) throw Error("法线推边只支持 8 位/通道文档");

        const selected = toArray(doc.activeLayers);
        if (selected.length !== 1) throw Error("请只选择一个普通像素层");
        const target = selected[0];

        if (isGroup(target)) throw Error("请选普通像素层，不要选组");
        let isBackground = false;
        try { isBackground = Boolean(target.isBackgroundLayer); } catch { isBackground = false; }
        if (isBackground) throw Error("请选普通像素层，不要选背景层");
        let locked = false;
        try { locked = Boolean(target.locked || target.allLocked || target.pixelsLocked); } catch { locked = false; }
        if (locked) throw Error("操作层已锁定，请先解锁");

        const targetInfo = await descriptor(doc.id, target.id);
        if (targetInfo.hasUserMask || targetInfo.hasVectorMask || targetInfo.layerEffects) {
            throw Error("操作层本身带蒙版 / 样式，方向蒙版要放在组上");
        }

        let bounds = null;
        try { bounds = target.boundsNoEffects; } catch { bounds = null; }
        if (!bounds) bounds = target.bounds;
        const rect = rectOf(bounds);
        const docW = Math.round(num(doc.width));
        const docH = Math.round(num(doc.height));
        if (!(rect.right > rect.left && rect.bottom > rect.top)) throw Error("操作层没有可处理的像素范围");
        rect.left = Math.max(0, Math.floor(rect.left));
        rect.top = Math.max(0, Math.floor(rect.top));
        rect.right = Math.min(docW, Math.ceil(rect.right));
        rect.bottom = Math.min(docH, Math.ceil(rect.bottom));
        const area = (rect.right - rect.left) * (rect.bottom - rect.top);
        if (area > LIMIT) throw Error("操作层超过 1200 万像素，请先缩小测试副本");

        const mask = await findMask(doc, target);
        const density = mask.desc.userMaskDensity === undefined ? 255 : num(mask.desc.userMaskDensity);
        const feather = mask.desc.userMaskFeather === undefined ? 0 : num(mask.desc.userMaskFeather);
        if (density !== 255 || feather !== 0) throw Error("方向蒙版带密度或羽化，暂不处理");

        const band = Math.max(4, step + 2);
        let sourceImage = null;
        let maskImage = null;
        let outputImage = null;
        let suspension = null;
        try {
            const pixelsResponse = await imaging.getPixels({
                documentID: doc.id,
                layerID: target.id,
                sourceBounds: rect,
                componentSize: 8,
                applyAlpha: false,
                colorSpace: "RGB",
                colorProfile: PROFILE,
            });
            sourceImage = pixelsResponse.imageData;
            const sourceBounds = rectOf(pixelsResponse.sourceBounds);
            const width = Math.floor((sourceBounds.right - sourceBounds.left) || sourceImage.width);
            const height = Math.floor((sourceBounds.bottom - sourceBounds.top) || sourceImage.height);
            if (width < 3 || height < 3) throw Error("读到的像素范围太小");
            if (width * height > LIMIT) throw Error("像素量超过上限");
            if (sourceImage.componentSize !== 8 || !(sourceImage.components === 3 || sourceImage.components === 4)) {
                throw Error("像素格式不支持");
            }

            const raw = new Uint8Array(await sourceImage.getData({ chunky: true }));
            const components = sourceImage.components;
            const rgba = new Uint8ClampedArray(width * height * 4);
            for (let i = 0; i < width * height; i++) {
                rgba[i * 4] = raw[i * components];
                rgba[i * 4 + 1] = raw[i * components + 1];
                rgba[i * 4 + 2] = raw[i * components + 2];
                rgba[i * 4 + 3] = components === 4 ? raw[i * components + 3] : 255;
            }

            const maskResponse = await imaging.getLayerMask({
                documentID: doc.id,
                layerID: mask.layer.id,
                kind: "user",
                sourceBounds: sourceBounds,
            });
            maskImage = maskResponse.imageData;
            const maskBounds = rectOf(maskResponse.sourceBounds);
            const maskRaw = new Uint8Array(await maskImage.getData({ chunky: true }));
            if (maskImage.components !== 1 || maskImage.componentSize !== 8) {
                throw Error("方向蒙版不是 8 位灰度数据");
            }
            const defaultColor = mask.desc.userMaskDefaultColor === undefined ? 0 : num(mask.desc.userMaskDefaultColor);
            const gray = new Uint8Array(width * height);
            gray.fill(defaultColor);
            const maskWidth = maskImage.width;
            const maskHeight = maskImage.height;
            for (let y = 0; y < maskHeight; y++) {
                for (let x = 0; x < maskWidth; x++) {
                    const xx = x + Math.floor(maskBounds.left - sourceBounds.left);
                    const yy = y + Math.floor(maskBounds.top - sourceBounds.top);
                    if (xx >= 0 && yy >= 0 && xx < width && yy < height) gray[yy * width + xx] = maskRaw[y * maskWidth + x];
                }
            }

            const result = shiftPixels(rgba, gray, width, height, { amount: step, band, dir: direction });
            if (result.changed === 0) {
                return { changed: 0, width, height, target: target.name, mask: mask.layer.name, amount: step };
            }

            const encoded = new Uint8Array(width * height * components);
            for (let i = 0; i < width * height; i++) {
                encoded[i * components] = result.rgba[i * 4];
                encoded[i * components + 1] = result.rgba[i * 4 + 1];
                encoded[i * components + 2] = result.rgba[i * 4 + 2];
                if (components === 4) encoded[i * components + 3] = raw[i * components + 3];
            }
            let profile = PROFILE;
            try { if (sourceImage.colorProfile) profile = sourceImage.colorProfile; } catch { profile = PROFILE; }
            outputImage = await imaging.createImageDataFromBuffer(encoded, {
                width, height, components, chunky: true, colorSpace: "RGB", colorProfile: profile,
            });

            suspension = await context.hostControl.suspendHistory({
                documentID: doc.id,
                name: "WF 美工助手 · 法线推边",
            });
            await imaging.putPixels({
                documentID: doc.id,
                layerID: target.id,
                imageData: outputImage,
                replace: true,
                targetBounds: { left: sourceBounds.left, top: sourceBounds.top },
            });
            await context.hostControl.resumeHistory(suspension, true);
            suspension = null;
            return { changed: result.changed, width, height, target: target.name, mask: mask.layer.name, amount: step };
        } catch (error) {
            if (suspension !== null) {
                try { await context.hostControl.resumeHistory(suspension, false); } catch { /* 撤销兜底失败不再抛出 */ }
            }
            throw error;
        } finally {
            for (const image of [sourceImage, maskImage, outputImage]) {
                if (image) { try { image.dispose(); } catch { /* 资源释放忽略 */ } }
            }
        }
    }, { commandName: "自动推边：法线推边" });
}

module.exports = { push };
