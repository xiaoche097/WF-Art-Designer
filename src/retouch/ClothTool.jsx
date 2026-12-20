import React, { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "../bridge/uxpBridge.js";
import { buildToneBands, combineToneBands, renderTone } from "../../plugin/host/retouch/clothTone.js";
import { insideGarment, resizeMask } from "../../plugin/host/retouch/clothComposite.js";
import { findClothes } from "./clothMask.js";
import { ClothSliders, DEFAULT_CLOTH_SETTINGS, getClothParts, hasClothEffect } from "./ClothSliders.jsx";
import { ClothFinishing } from "./ClothFinishing.jsx";

const decode = value => Uint8ClampedArray.from(atob(value), char => char.charCodeAt(0));

function encode(bytes) {
    const chunks = [];
    for (let offset = 0; offset < bytes.length; offset += 8192) {
        chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
    }
    return btoa(chunks.join(""));
}

async function readWebPhoto(file) {
    const image = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    function readFrame(edge) {
        const scale = Math.min(1, edge / Math.max(image.width, image.height));
        const width = canvas.width = Math.max(1, Math.round(image.width * scale));
        const height = canvas.height = Math.max(1, Math.round(image.height * scale));
        const context = canvas.getContext("2d", { willReadFrequently: true });
        context.drawImage(image, 0, 0, width, height);
        return { width, height, pixels: context.getImageData(0, 0, width, height).data };
    }
    try {
        const analysis = readFrame(640);
        const frame = Math.max(image.width, image.height) > 640 ? readFrame(960) : analysis;
        return { frame, analysis };
    } finally { image.close(); }
}

function Preview({ frame, pixels, overlay, interactive, handlers, label = "衣物美化预览" }) {
    const canvas = useRef(null);
    useEffect(() => {
        const context = canvas.current.getContext("2d");
        const image = context.createImageData(frame.width, frame.height);
        image.data.set(pixels);
        if (overlay) {
            for (let p = 0; p < overlay.length; p++) {
                const i = p * 4;
                const weight = overlay[p] / 680;
                image.data[i] += (70 - image.data[i]) * weight;
                image.data[i + 1] += (160 - image.data[i + 1]) * weight;
                image.data[i + 2] += (255 - image.data[i + 2]) * weight;
            }
        }
        context.putImageData(image, 0, 0);
    }, [frame, pixels, overlay]);
    return <canvas ref={canvas} width={frame.width} height={frame.height}
        className={interactive ? "wfa-cloth-preview" : undefined}
        aria-label={label} {...(interactive ? handlers : {})} />;
}

function brushAt(mask, source, point, radius, add) {
    const { width, height, pixels } = source.frame;
    for (let y = Math.max(0, point.y - radius); y <= Math.min(height - 1, point.y + radius); y++) {
        for (let x = Math.max(0, point.x - radius); x <= Math.min(width - 1, point.x + radius); x++) {
            const strength = Math.min(1, 2 * (1 - Math.hypot(x - point.x, y - point.y) / radius));
            const i = y * width + x;
            if (strength <= 0 || pixels[4 * i + 3] !== 255) continue;
            mask[i] = add ? Math.max(mask[i], source.approvedClothing[i] * strength) : mask[i] * (1 - strength);
        }
    }
}

export function ClothTool({ connected }) {
    const [document, setDocument] = useState(null);
    const [source, setSource] = useState(null);
    const [edit, setEdit] = useState(null);
    const [settings, setSettings] = useState(DEFAULT_CLOTH_SETTINGS);
    const [layerId, setLayerId] = useState("");
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState(null);
    const [showOriginal, setShowOriginal] = useState(false);
    const [showMask, setShowMask] = useState(false);
    const [applied, setApplied] = useState(false);
    const [brush, setBrush] = useState(null);
    const [brushSize, setBrushSize] = useState(36);
    const [past, setPast] = useState([]);
    const [future, setFuture] = useState([]);
    const [draft, setDraft] = useState(null);
    const stroke = useRef(null);
    const pending = useRef(false);
    const webFile = useRef(null);

    const mask = draft || edit?.mask;
    const parts = useMemo(() => getClothParts(edit?.mask, edit?.regions), [edit]);
    const bands = useMemo(() => source?.approvedClothing
        ? buildToneBands(source.frame.pixels, source.approvedClothing, source.frame.width, source.frame.height,
            source.regions, settings.reconstruct, source.fromPhotoshop)
        : null, [source, settings.reconstruct]);
    const field = useMemo(() => bands && combineToneBands(bands, settings, source.regions), [bands, settings, source]);
    const pixels = useMemo(() => {
        if (!source) return null;
        const { pixels, width, height } = source.frame;
        return !field || !mask || showOriginal ? pixels
            : renderTone(pixels, width, height, field, width, height, mask, 100);
    }, [source, field, mask, showOriginal]);

    function notify(text, error = false) {
        setNotice(text ? { text, error } : null);
    }

    async function run(message, task) {
        if (pending.current) return;
        pending.current = true;
        setBusy(true);
        notify(message);
        try { await task(); }
        catch (error) { notify(error.message || String(error), true); }
        finally { setBusy(false); pending.current = false; }
    }

    function resetEdits() {
        setEdit(null);
        setPast([]);
        setFuture([]);
        setDraft(null);
        setBrush(null);
        setShowOriginal(false);
        setShowMask(false);
        setApplied(false);
        stroke.current = null;
    }

    async function readPhoto(scanned, selectedLayer = null, fromPhotoshop = false) {
        if (fromPhotoshop && !scanned.hasSelection && selectedLayer === null) {
            throw Error("请在 Photoshop 中选中要去褶的布面，或选中带有启用像素蒙版的图层。");
        }
        setSource(null);
        resetEdits();
        let target = scanned;
        if (!target.format.ready) {
            if (!target.format.canConvert) throw Error("请在 Photoshop 中将文档副本转换为 8 位 RGB 和 sRGB 后重试。");
            notify("正在准备 Photoshop 工作副本…");
            target = await invoke("cloth.prepareCopy", { docId: target.docId });
        }
        setDocument(target);
        setLayerId(selectedLayer == null ? "" : String(selectedLayer));
        const result = await invoke("cloth.read", { docId: target.docId, layerId: selectedLayer });
        const next = {
            ...result,
            fromPhotoshop,
            frame: { width: result.previewWidth, height: result.previewHeight, pixels: decode(result.rgba) },
            limit: decode(result.constraint),
        };
        if (fromPhotoshop) {
            if (!next.hasMask) throw Error("请先在 Photoshop 中选中要去褶的布面，或选择像素蒙版。");
            if (!next.limit.some(Boolean)) throw Error("当前选区太细，无法在预览中分析。请框选更完整的布面。");
            setSource({ ...next, approvedClothing: next.limit, regions: null });
            setEdit({ mask: next.limit, regions: null });
            setSettings(previous => ({ ...DEFAULT_CLOTH_SETTINGS, fine: previous.fine, coarse: previous.coarse, deep: previous.deep }));
            notify(null);
            return;
        }
        setSource(next);
        notify("正在识别衣物…");
        try {
            const detected = await findClothes(next.frame, next.limit, next.hasMask);
            if (!detected) {
                notify(next.hasMask
                    ? "选定范围内未识别出可靠的衣物。请检查选区或图层蒙版。"
                    : "未识别到可靠的穿着范围。平铺衣物请先框选衣物或使用图层蒙版，再重新读取。", true);
                return;
            }
            const approved = await invoke("cloth.registerScope", {
                id: next.id, mask: encode(detected.mask), regions: encode(detected.regions),
            });
            const approvedClothing = decode(approved.clothing);
            const approvedShoes = decode(approved.shoes);
            setSource({ ...next, approvedClothing, approvedShoes, regions: detected.regions });
            if (approvedClothing.some(Boolean)) setEdit({ mask: approvedClothing, regions: detected.regions });
            else notify("未识别到可安全修饰的衣物范围。", true);
            if (approvedClothing.some(Boolean)) notify(null);
        } catch (error) {
            console.warn("[WF] Clothing recognition failed", error);
            notify("衣物识别失败。请重新读取后再生成图层。", true);
        }
    }

    function chooseImage() {
        if (!connected) { webFile.current.click(); return; }
        run("打开图片…", async () => {
            const opened = await invoke("cloth.openImage");
            if (!opened) { notify(null); return; }
            await readPhoto(opened);
        });
    }

    function readBrowserImage(event) {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (!file) return;
        run("正在识别衣物…", async () => {
            setSource(null);
            resetEdits();
            const { frame, analysis } = await readWebPhoto(file);
            const { width, height } = analysis;
            const limit = Uint8Array.from({ length: width * height }, (_, p) => analysis.pixels[p * 4 + 3]);
            setSource({ frame });
            const detected = await findClothes(analysis, limit, false);
            if (!detected) throw Error("未识别到可靠的衣物。请试用一张衣物和人物清晰可见的照片。");
            const resize = values => resizeMask(values, width, height, frame.width, frame.height);
            const approvedClothing = resize(insideGarment(detected.mask, detected.regions, width, height));
            if (!approvedClothing.some(Boolean)) throw Error("没有检测到可安全修饰的衣物范围。");
            const regions = resize(detected.regions);
            setSource({ frame, approvedClothing, regions });
            setEdit({ mask: approvedClothing, regions });
            notify(null);
        });
    }

    function readCurrent(fromPhotoshop = false) {
        run("正在读取 Photoshop 文档…", async () => {
            const scanned = await invoke("cloth.inspect");
            const activeMask = fromPhotoshop && !scanned.hasSelection &&
                scanned.masks.find(item => item.id === scanned.activeLayerId);
            await readPhoto(scanned, activeMask ? activeMask.id : null, fromPhotoshop);
        });
    }

    function changeMask(next) {
        setPast(items => [...items.slice(-7), edit]);
        setFuture([]);
        setEdit(next);
    }

    function undo() {
        setFuture(items => [edit, ...items]);
        setEdit(past[past.length - 1]);
        setPast(past.slice(0, -1));
    }

    function redo() {
        setPast(items => [...items, edit]);
        setEdit(future[0]);
        setFuture(future.slice(1));
    }

    function pointFromEvent(event) {
        const box = event.currentTarget.getBoundingClientRect();
        return {
            x: Math.min(source.frame.width - 1, Math.max(0, Math.floor((event.clientX - box.left) * source.frame.width / box.width))),
            y: Math.min(source.frame.height - 1, Math.max(0, Math.floor((event.clientY - box.top) * source.frame.height / box.height))),
        };
    }

    function paint(event) {
        const point = pointFromEvent(event);
        const current = stroke.current;
        const radius = brushSize / 2;
        const steps = Math.max(1, Math.ceil(Math.hypot(point.x - current.last.x, point.y - current.last.y) / (radius / 3)));
        for (let s = 1; s <= steps; s++) {
            brushAt(current.mask, source, {
                x: Math.round(current.last.x + (point.x - current.last.x) * s / steps),
                y: Math.round(current.last.y + (point.y - current.last.y) * s / steps),
            }, radius, brush === "add");
        }
        current.last = point;
        setDraft(new Uint8ClampedArray(current.mask));
    }

    const handlers = {
        onPointerDown: event => {
            if (event.button !== 0 || busy || applied || !source.approvedClothing) return;
            stroke.current = {
                last: pointFromEvent(event),
                mask: new Uint8ClampedArray(edit?.mask ?? source.limit.length),
            };
            event.currentTarget.setPointerCapture(event.pointerId);
            paint(event);
        },
        onPointerMove: event => { if (stroke.current) paint(event); },
        onPointerUp: () => {
            if (stroke.current) changeMask({ mask: stroke.current.mask, regions: source.regions });
            stroke.current = null;
            setDraft(null);
        },
        onPointerCancel: () => { stroke.current = null; setDraft(null); },
    };

    function getRequest() {
        if (source.fromPhotoshop) return {
            id: source.id, fromPhotoshop: true,
            mask: edit.mask === source.approvedClothing ? null : encode(edit.mask), settings,
        };
        return { id: source.id, mask: encode(edit.mask), scope: "clothing",
            regions: encode(source.regions), settings };
    }

    async function writeLayer(request) {
        await invoke("cloth.apply", request);
        setApplied(true);
        setBrush(null);
        notify("已应用到新的 Photoshop 图层。");
    }

    function openPreview() {
        run("正在打开大图预览…", async () => {
            const request = getRequest();
            const confirmed = await invoke("cloth.previewDialog", request);
            if (!confirmed) { notify(null); return; }
            setSettings(confirmed);
            notify("正在写入衣物美化图层…");
            await writeLayer({ ...request, settings: confirmed });
        });
    }

    const blocked = !edit || busy || applied || Boolean(draft);
    const canWrite = hasClothEffect(settings, parts);

    return <section className="wfa-retouch-card wfa-cloth-tool" aria-busy={busy}>
        <div className="wfa-retouch-heading">
            <h2>衣物美化</h2>
            {connected && source && <button type="button" aria-pressed={showOriginal} onClick={() => setShowOriginal(!showOriginal)}>
                {showOriginal ? "看效果" : "看原图"}
            </button>}
        </div>
        <div className="wfa-retouch-actions">
            <button type="button" disabled={busy} onClick={chooseImage}>导入图片</button>
            {connected ? <>
                <button type="button" disabled={busy} onClick={() => readCurrent()}>读取当前文档</button>
                <button type="button" disabled={busy} onClick={() => readCurrent(true)}>选区去褶</button>
            </> : <input ref={webFile} type="file" accept="image/*" hidden onChange={readBrowserImage} />}
        </div>
        {source && <>
            <ClothSliders settings={settings} parts={parts} disabled={!edit || busy || applied}
                onChange={next => {
                    setSettings(next);
                    setShowOriginal(false);
                }} />
            {connected && <div className="wfa-retouch-actions">
                <button type="button" disabled={blocked} onClick={openPreview}>打开大图预览</button>
                <button type="button" className="wfa-retouch-primary" disabled={blocked || !canWrite}
                    onClick={() => run("正在写入衣物美化图层…", () => writeLayer(getRequest()))}>
                    {applied ? "已生成图层" : "生成图层到 Photoshop"}
                </button>
            </div>}
            <div className="wfa-retouch-actions">
                {edit && <button type="button" aria-pressed={showMask} onClick={() => setShowMask(value => !value)}>
                    {source.fromPhotoshop ? (showMask ? "隐藏选区" : "查看选区")
                        : (showMask ? "隐藏衣物范围" : "查看衣物范围")}
                </button>}
                {!applied && edit && <button type="button" disabled={busy || Boolean(draft)} aria-pressed={brush === "erase"}
                    onClick={() => { setBrush(brush === "erase" ? null : "erase"); setShowOriginal(false); }}>
                    擦回原图
                </button>}
                {brush && !applied && <button type="button" disabled={busy || Boolean(draft)} onClick={() => setBrush(null)}>结束画笔</button>}
            </div>
            {!applied && (brush || past.length > 0 || future.length > 0) && <div className="wfa-retouch-actions">
                {brush && <label className="wfa-cloth-strength">画笔大小 <output>{brushSize} px</output>
                    <input type="range" min="8" max="120" step="2" value={brushSize} disabled={busy || Boolean(draft)}
                        onChange={event => setBrushSize(Number(event.currentTarget.value))} />
                </label>}
                <button type="button" disabled={busy || Boolean(draft) || !past.length} onClick={undo}>撤销</button>
                <button type="button" disabled={busy || Boolean(draft) || !future.length} onClick={redo}>重做</button>
            </div>}
            {!!source.approvedClothing && !source.fromPhotoshop && <ClothFinishing key={source.id} source={source}
                mask={edit?.mask} settings={settings} disabled={busy || applied || Boolean(draft)}
                onWrite={connected ? (candidate, area, scope, options) =>
                    run("正在写入局部修复图层…", () => writeLayer({
                        id: source.id, mask: encode(area), generated: encode(candidate), scope, settings, ...options,
                    })) : undefined} />}
            {connected ? <Preview frame={source.frame} pixels={pixels} overlay={showMask && mask}
                interactive={Boolean(brush && !applied)} handlers={handlers} /> :
                <div className="wfa-cloth-web-compare">
                    <figure><figcaption>原图</figcaption><Preview frame={source.frame} pixels={source.frame.pixels} label="衣物美化原图" /></figure>
                    <figure><figcaption>{showMask ? "衣物识别范围" : "去褶效果"}</figcaption>
                        <Preview frame={source.frame} pixels={showMask ? source.frame.pixels : pixels} overlay={showMask && mask}
                            label="衣物美化效果" interactive={Boolean(brush)} handlers={handlers} />
                    </figure>
                </div>}
            {!applied && <details className="wfa-cloth-advanced" onToggle={event => {
                if (!event.currentTarget.open) setBrush(null);
            }}>
                <summary>高级 · 蒙版</summary>
                <div className="wfa-retouch-actions">
                    {source.approvedClothing?.some(Boolean) && <button type="button" disabled={busy} onClick={() => {
                        changeMask({ mask: source.approvedClothing, regions: source.regions });
                        notify(null);
                    }}>恢复处理范围</button>}
                    {document?.masks.length > 0 && <label className="wfa-retouch-field">图层蒙版
                        <select value={layerId} disabled={busy} onChange={event => {
                            const id = event.target.value;
                            run("正在读取蒙版…", () => readPhoto(document, id ? Number(id) : null, source.fromPhotoshop));
                        }}>
                            <option value="">{source.fromPhotoshop ? "Photoshop 选区" : "自动识别"}</option>
                            {document.masks.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                        </select>
                    </label>}
                </div>
                <div className="wfa-retouch-actions">
                    <button type="button" disabled={busy || !source.approvedClothing} aria-pressed={brush === "add"} onClick={() => setBrush(brush === "add" ? null : "add")}>恢复画笔</button>
                </div>
            </details>}
        </>}
        {notice && <p className="wfa-retouch-notice" role="status" data-error={notice.error || undefined}>{notice.text}</p>}
    </section>;
}
