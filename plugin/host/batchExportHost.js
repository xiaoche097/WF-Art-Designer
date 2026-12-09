const { app, core, constants } = require("photoshop");
const { storage } = require("uxp");
const { toBase64 } = require("./retouch/retouchHost");

const fs = storage.localFileSystem;
const SRGB = "sRGB IEC61966-2.1";
const jpegQuality = [0, 2, 4, 6, 8, 10, 12];
const scales = [100, 75, 50, 25];
let temporarySequence = 0;

function temporaryName(format = "jpg") {
    return `wf-export-${Date.now()}-${++temporarySequence}.${format}`;
}

function activeDocument(id) {
    const doc = app.documents.length ? app.activeDocument : null;
    if (!doc) throw Error("请先打开要导出的 Photoshop 文档");
    if (id !== undefined && doc.id !== id) throw Error("当前文档已切换，请重新读取图层");
    if (doc.mode !== constants.DocumentMode.RGB || doc.bitsPerChannel !== constants.BitsPerChannelType.EIGHT) {
        throw Error("批量导出需要 8 位 RGB 文档");
    }
    return doc;
}

function selectedLayers(doc) {
    const { NORMAL, SMARTOBJECT, GROUP, TEXT, SOLIDFILL, GRADIENTFILL, PATTERNFILL } = constants.LayerKind;
    const kinds = [NORMAL, SMARTOBJECT, GROUP, TEXT, SOLIDFILL, GRADIENTFILL, PATTERNFILL];
    const selected = Array.from(doc.activeLayers);
    const layers = selected.flatMap(layer => {
        if (!kinds.includes(layer.kind) || layer.isClippingMask || (layer.kind === GROUP && !layer.layers.length)) return [];
        const path = [];
        for (let current = layer; current; current = current.parent) {
            const siblings = Array.from(current.parent?.layers || doc.layers);
            const index = siblings.findIndex(sibling => sibling.id === current.id);
            if (index < 0) throw Error("所选图层已变化，请重新确认数量");
            let first = index;
            while (first > 0 && siblings[first - 1].isClippingMask) first--;
            path.unshift({ first, index });
        }
        return [{ id: layer.id, name: layer.name, group: layer.kind === GROUP, path }];
    });
    layers.sort((a, b) => {
        for (let i = 0; i < Math.min(a.path.length, b.path.length); i++) {
            const difference = a.path[i].index - b.path[i].index;
            if (difference) return difference;
        }
        return a.path.length - b.path.length;
    });
    return { layers, selectedCount: selected.length };
}

function list() {
    const doc = activeDocument();
    const { layers, selectedCount } = selectedLayers(doc);
    return { docId: doc.id, title: doc.title, width: doc.width, height: doc.height, selectedCount,
        layers: layers.map(({ id, name, group }) => ({ id, name, group })) };
}

function isolate(copy, item, changes) {
    let siblings = copy.layers;
    for (const [depth, { first, index }] of item.path.entries()) {
        const layers = Array.from(siblings);
        if (!layers[index]) throw Error("临时副本中找不到对应图层");
        for (const [i, layer] of layers.entries()) {
            const visible = layer.visible;
            const show = i === index || (i >= first && i < index && visible);
            if (visible === show) continue;
            changes.push({ layer, visible });
            layer.visible = show;
        }
        if (depth + 1 < item.path.length) siblings = layers[index].layers;
    }
}

async function withCopy(doc, context, operation) {
    const copy = await doc.duplicate("WF 批量导出 · 临时副本", false);
    try {
        await context.hostControl.registerAutoCloseDocument(copy.id);
    } catch (error) {
        await copy.closeWithoutSaving();
        throw error;
    }
    return operation(copy);
}

function dimensions(doc, ratio) {
    return [Math.max(1, Math.round(doc.width * ratio)), Math.max(1, Math.round(doc.height * ratio))];
}

async function preview({ docId, layerId, format }) {
    return core.executeAsModal(async context => {
        const doc = activeDocument(docId);
        const item = selectedLayers(doc).layers.find(layer => layer.id === layerId);
        if (!item) throw Error("所选图层已变化，请重新预览");
        return withCopy(doc, context, async copy => {
            isolate(copy, item, []);
            const ratio = Math.min(1, 460 / Math.max(copy.width, copy.height));
            if (ratio < 1) await copy.resizeImage(...dimensions(copy, ratio));
            if (copy.colorProfileName !== SRGB) await copy.convertProfile(SRGB, constants.Intent.RELATIVECOLORIMETRIC, true, false);
            const temporary = await fs.getTemporaryFolder();
            const png = format === "png";
            const file = await temporary.createFile(temporaryName(png ? "png" : "jpg"), { overwrite: false });
            try {
                if (png) await copy.saveAs.png(file, {}, true);
                else await copy.saveAs.jpg(file, { quality: 7, embedColorProfile: true, matteColor: constants.MatteColor.WHITE }, true);
                const pixels = new Uint8Array(await file.read({ format: storage.formats.binary }));
                return { uri: `data:image/${png ? "png" : "jpeg"};base64,${toBase64(pixels)}` };
            } finally {
                await file.delete();
            }
        });
    }, { commandName: "批量导出 · 预览" });
}

function fileName(name, format) {
    const clean = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\s*\.(?:jpe?g|png)$/i, "").trim().slice(0, 100).replace(/[. ]+$/, "");
    const stem = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(clean) ? `_${clean}` : clean || "图层";
    return `${stem}.${format}`;
}

async function run({ docId, ids, selectedCount, folderToken, format, quality, scale, convertSRGB }, onProgress) {
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
        !["jpg", "png"].includes(format) || (format === "jpg" && (!Number.isInteger(quality) || quality < 1 || quality > 7)) ||
        !scales.includes(scale) || typeof convertSRGB !== "boolean") {
        throw Error("请确认导出的图层、格式和比例");
    }
    const folder = await fs.getEntryForPersistentToken(folderToken).catch(() => null);
    if (!folder?.isFolder) throw Error("输出文件夹无法访问，请重新选择");
    return core.executeAsModal(async context => {
        const doc = activeDocument(docId);
        const current = selectedLayers(doc);
        const items = current.layers;
        if (current.selectedCount !== selectedCount || items.length !== ids.length || items.some((item, index) => item.id !== ids[index])) {
            throw Error("Photoshop 中选中的图层已变化，请重新确认数量后导出");
        }
        const names = items.map(item => fileName(item.name, format));
        const paths = new Set();
        for (const name of names) {
            const key = name.toLowerCase();
            if (paths.has(key)) throw Error(`本批次有多个选中项将导出为「${name}」，请先调整图层名称。`);
            paths.add(key);
        }
        const subfolders = new Set((await folder.getEntries()).filter(entry => entry.isFolder).map(entry => entry.name.toLowerCase()));
        return withCopy(doc, context, async copy => {
            if (scale !== 100) await copy.resizeImage(...dimensions(copy, scale / 100));
            if (convertSRGB && copy.colorProfileName !== SRGB) {
                await copy.convertProfile(SRGB, constants.Intent.RELATIVECOLORIMETRIC, true, false);
            }
            const files = [], failures = [];
            const changes = [];
            for (const [index, item] of items.entries()) {
                if (context.isCancelled) break;
                for (const { layer, visible } of changes.reverse()) layer.visible = visible;
                changes.length = 0;
                let output;
                try {
                    const name = names[index];
                    if (subfolders.has(name.toLowerCase())) throw Error(`输出目录已有名为「${name}」的子文件夹`);
                    isolate(copy, item, changes);
                    output = await folder.createFile(temporaryName(format), { overwrite: false });
                    if (format === "png") await copy.saveAs.png(output, {}, true);
                    else await copy.saveAs.jpg(output, { quality: jpegQuality[quality - 1], embedColorProfile: true, matteColor: constants.MatteColor.WHITE }, true);
                    await folder.renameEntry(output, name, { overwrite: true });
                    files.push(name);
                } catch (error) {
                    let detail = error.message || String(error);
                    if (output) {
                        try { await output.delete(); }
                        catch (cleanup) { detail += `，且无法删除未完成的文件（${cleanup.message || String(cleanup)}）`; }
                    }
                    if (context.isCancelled && !output) break;
                    failures.push({ name: item.name, detail });
                }
                const done = files.length + failures.length;
                onProgress({ done, total: items.length });
                if (!context.isCancelled) context.reportProgress({ value: done / items.length });
            }
            return { files, failures, cancelled: context.isCancelled };
        });
    }, { commandName: `批量导出 ${format.toUpperCase()}` });
}

module.exports = { list, preview, run };
