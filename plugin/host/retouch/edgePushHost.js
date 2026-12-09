const { app, action, core, imaging, constants } = require("photoshop");
const { readRegion, makePreview, captureRegion } = require("./clothHost");
const { toBase64 } = require("./retouchHost");
const { detectPush } = require("./edgePushCore");

const COPY_NAME = "自动推边 · 原图";
const PROFILE = "sRGB IEC61966-2.1";
let current;
let sequence = 0;

async function layerInfo(doc, layer) {
    const [info] = await action.batchPlay([{ _obj: "get", _target: [
        { _ref: "layer", _id: layer.id }, { _ref: "document", _id: doc.id },
    ] }], {});
    if (!info || info._obj === "error") throw Error(info?.message || "无法读取图层");
    return info;
}

async function read() {
    current = null;
    return core.executeAsModal(async () => {
        const doc = app.documents.length ? app.activeDocument : null;
        if (!doc || doc.quickMaskMode) throw Error("请打开 Photoshop 文档并退出快速蒙版");
        if (doc.mode !== constants.DocumentMode.RGB || doc.bitsPerChannel !== constants.BitsPerChannelType.EIGHT) {
            throw Error("自动推边需要 RGB 8 位文档");
        }
        const [selected] = doc.activeLayers;
        if (doc.activeLayers.length !== 1) throw Error("请选择一个调色组或组内图层");
        let group = selected.kind === constants.LayerKind.GROUP ? selected : selected.parent;
        let info;
        while (group) {
            info = await layerInfo(doc, group);
            if (info.hasUserMask) break;
            group = group.parent;
        }
        if (!group?.visible || !group.layers.length || group.locked) {
            throw Error("请选择可见且含有调色图层的大组");
        }
        if (!info.hasUserMask || info.userMaskEnabled === false || info.hasVectorMask) {
            throw Error("大组需要启用像素蒙版，且不能带有矢量蒙版");
        }
        if (info.mode?._value && info.mode._value !== "passThrough") throw Error("请将大组混合模式设为「穿透」");
        const siblings = Array.from(group.parent?.layers || doc.layers);
        const groupIndex = siblings.findIndex(layer => layer.id === group.id);
        const below = groupIndex < 0 ? null : siblings[groupIndex + 1];
        const bottom = group.layers[group.layers.length - 1];
        const pixelKind = constants.LayerKind.NORMAL;
        const copy = bottom.kind === pixelKind && (bottom.name === COPY_NAME || (below && (
            bottom.name === `${below.name} 拷贝` || bottom.name === `${below.name} 副本` || bottom.name === `${below.name} copy`
        ))) ? bottom : null;
        if (bottom.kind === pixelKind && !copy) throw Error("大组底部已有其他像素层，请先确认原图拷贝的位置");
        const source = copy || below;
        if (!source || source.kind !== pixelKind || !source.visible || source.opacity !== 100) {
            throw Error("请把可见且不透明度为 100% 的原图像素层放在大组正下方");
        }
        const sourceInfo = await layerInfo(doc, source);
        if (sourceInfo.hasUserMask || sourceInfo.hasVectorMask || source.isClippingMask ||
            (sourceInfo.mode?._value && sourceInfo.mode._value !== "normal")) {
            throw Error("用于推边的原图像素层需要普通混合模式，且不带独立蒙版或剪贴关系");
        }
        const revision = doc.activeHistoryState?.id;
        if (!Number.isInteger(revision)) throw Error("无法确认 Photoshop 历史状态");
        const { bounds, width, height } = captureRegion(doc);
        const args = { documentID: doc.id, sourceBounds: bounds };
        const color = { ...args, componentSize: 8, colorSpace: "RGB", colorProfile: PROFILE, applyAlpha: false };
        const original = await readRegion(await imaging.getPixels({ ...color, layerID: source.id }), bounds, 4);
        const composite = await readRegion(await imaging.getPixels(color), bounds, 4);
        const mask = await readRegion(await imaging.getLayerMask({ ...args, layerID: group.id, kind: "user" }), bounds, 1);
        const selection = doc.selection.bounds ? await readRegion(await imaging.getSelection(args), bounds, 1) : null;
        const preview = makePreview(original, width, height, 720);
        current = { id: ++sequence, docId: doc.id, revision, selectedId: selected.id, group, source, copy,
            original, composite, mask, selection, width, height, preview };
        return { id: current.id, width: preview.w, height: preview.h, original: toBase64(preview.bytes), groupName: group.name, sourceName: source.name, hasSelection: Boolean(selection) };
    }, { commandName: "自动推边：读取调色组" });
}

function requireCurrent(id) {
    const doc = app.documents.length ? app.activeDocument : null;
    if (!current || current.id !== id || doc?.id !== current.docId || doc.quickMaskMode ||
        doc.activeHistoryState?.id !== current.revision || doc.activeLayers.length !== 1 ||
        doc.activeLayers[0].id !== current.selectedId) throw Error("文档、历史状态或所选图层已变化，请重新检测");
    return { doc, image: current };
}

function detect({ id, encoded, reach }) {
    const { image } = requireCurrent(id);
    const { w, h } = image.preview;
    if (typeof encoded !== "string" || encoded.length !== Math.ceil(w * h / 3) * 4) throw Error("衣物检测结果尺寸不匹配");
    const evidence = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    if (evidence.some(value => ![0, 1, 2, 3, 5].includes(value))) throw Error("衣物检测结果无效");
    const result = detectPush(image, evidence, w, h, reach);
    image.result = result;
    const preview = makePreview(image.composite, image.width, image.height, 720);
    const scaleX = w / image.width, scaleY = h / image.height;
    if (result.reviewCount) {
        for (let p = 0; p < result.review.length; p++) {
            if (!result.review[p]) continue;
            const offset = (Math.floor(Math.floor(p / image.width) * scaleY) * w + Math.floor((p % image.width) * scaleX)) * 4;
            preview.bytes.set([178, 115, 255, 255], offset);
        }
    }
    for (const p of result.samples.keys()) {
        const offset = (Math.floor(Math.floor(p / image.width) * scaleY) * w + Math.floor((p % image.width) * scaleX)) * 4;
        preview.bytes.set([255, 159, 62, 255], offset);
    }
    if (result.bounds) {
        const { left, top, right, bottom } = result.bounds;
        for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
            const p = y * image.width + x;
            if (result.output[p] === image.mask[p]) continue;
            const offset = (Math.floor(y * scaleY) * w + Math.floor(x * scaleX)) * 4;
            preview.bytes.set([255, 159, 62, 255], offset);
        }
    }
    return { count: result.count, fringeCount: result.samples.size, reviewCount: result.reviewCount, marked: toBase64(preview.bytes) };
}

async function writeFringe(doc, image, copy, samples) {
    let left = image.width, top = image.height, right = 0, bottom = 0;
    for (const p of samples.keys()) {
        const x = p % image.width, y = Math.floor(p / image.width);
        left = Math.min(left, x); top = Math.min(top, y);
        right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
    }
    const width = right - left, height = bottom - top;
    const rgba = new Uint8Array(width * height * 4);
    for (const [p, inside] of samples) {
        const i = ((Math.floor(p / image.width) - top) * width + p % image.width - left) * 4;
        rgba.set(image.original.subarray(inside * 4, inside * 4 + 4), i);
    }
    const data = await imaging.createImageDataFromBuffer(rgba, { width, height, components: 4,
        colorSpace: "RGB", colorProfile: PROFILE, chunky: true });
    try {
        const layer = await doc.createPixelLayer({ name: "自动推边 · 白边修复" });
        await layer.move(copy, constants.ElementPlacement.PLACEBEFORE);
        const layers = image.group.layers;
        if (layers[layers.length - 2]?.id !== layer.id || layers[layers.length - 1]?.id !== copy.id) {
            throw Error("无法将修复图层放到调色组内的原图拷贝上方");
        }
        await imaging.putPixels({ documentID: doc.id, layerID: layer.id, imageData: data, targetBounds: { left, top } });
        const [selection] = await action.batchPlay([{ _obj: "select", _target: [{ _ref: "layer", _id: layer.id }], makeVisible: false }], {});
        if (selection?._obj === "error") throw Error(selection.message || "无法选中修复图层");
    } finally {
        data.dispose();
    }
}

async function apply({ id }) {
    return core.executeAsModal(async ({ hostControl }) => {
        const { doc, image } = requireCurrent(id);
        const result = image.result;
        if (!result || (!result.count && !result.samples.size)) throw Error("没有已检测到的可修复边缘");
        const history = await hostControl.suspendHistory({ documentID: doc.id, name: "WF 美工助手 · 自动推边" });
        let success = false, data;
        try {
            let copy = image.copy;
            if (!copy) {
                const last = image.group.layers[image.group.layers.length - 1];
                copy = await image.source.duplicate();
                copy.name = COPY_NAME;
                await copy.move(last, constants.ElementPlacement.PLACEAFTER);
                const groupBottom = image.group.layers[image.group.layers.length - 1];
                if (groupBottom?.id !== copy.id) throw Error("无法将原图拷贝放到调色组底部");
            }
            if (result.count) {
                const { left, top, right, bottom } = result.bounds;
                const width = right - left, height = bottom - top;
                const patch = new Uint8Array(width * height);
                for (let y = 0; y < height; y++) {
                    const offset = (top + y) * image.width + left;
                    patch.set(result.output.subarray(offset, offset + width), y * width);
                }
                data = await imaging.createImageDataFromBuffer(patch, { width, height, components: 1, colorSpace: "Grayscale", chunky: false });
                await imaging.putLayerMask({ documentID: doc.id, layerID: image.group.id, imageData: data, kind: "user",
                    replace: false, targetBounds: { left, top } });
            }
            if (result.samples.size) await writeFringe(doc, image, copy, result.samples);
            success = true;
            return { count: result.count, fringeCount: result.samples.size, reviewCount: result.reviewCount };
        } finally {
            try { data?.dispose(); }
            finally {
                await hostControl.resumeHistory(history, success);
                if (success) current = null;
            }
        }
    }, { commandName: "自动推边：修复边缘" });
}

module.exports = { read, detect, apply };
