import React, { useEffect, useMemo, useRef, useState } from "react";
import { invoke, isInWebView } from "../bridge/uxpBridge.js";
import { WorkspaceHeader } from "../components/WorkspaceHeader.jsx";
import { ClothTool } from "./ClothTool.jsx";
import { EdgePushTool } from "./EdgePushTool.jsx";
import { SizeChart } from "./sizeChart/SizeChart.jsx";
import { TextLayerTool } from "./TextLayerTool.jsx";
import recolor from "./recolorCore.js";
import { analyzeUpperGarmentReference, readRecolorSample, referenceFromFile, renderRecolorPreview } from "./recolorImages.js";
import { rgbaToBase64PNG } from "../utils/imageEncoder.js";
import "./RetouchShell.css";

const DEFAULT_MODE = "mode5";
const MODES = [
    ["mode5", "色阶调色"],
    ["mode1", "柔和曲线"],
    ["mode2", "可选颜色"],
    ["mode3", "渐变映射"],
    ["mode4", "通道混合"],
];
const LIMIT = 40;
const skuKey = name => name.trim().normalize("NFC").toLowerCase();
const needsReview = ref => Boolean(ref.stats?.uncertain && !ref.confirmed);

function solidFillFor(reference) {
    if (reference?.mode === "mode1") return reference.solidFill ?? 100;
    if (reference?.mode === "mode2") return reference.solidFill ?? 35;
    return undefined;
}

function recolorSettings(mode, strength, fill) {
    return { matchMode: mode, colorStrength: strength / 100, solidFill: fill === undefined ? undefined : fill / 100 };
}

function CanvasImage({ image, label, canvasProps }) {
    const canvasRef = useRef(null);
    useEffect(() => {
        if (!image) return;
        const canvas = canvasRef.current;
        const ctx = canvas.getContext("2d");
        const pixels = ctx.createImageData(image.width, image.height);
        pixels.data.set(image.data);
        ctx.putImageData(pixels, 0, 0);
    }, [image]);
    return <canvas ref={canvasRef} width={image.width} height={image.height} role="img" aria-label={label} {...canvasProps} />;
}

function rectangle(a, b) {
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

function ReferencePreview({ reference, onRegion, disabled }) {
    const start = useRef(null);
    const [draft, setDraft] = useState(null);
    const [showArea, setShowArea] = useState(true);
    const { image } = reference;
    const region = draft || (showArea && reference.region);
    const overlay = useMemo(() => {
        if (!showArea || !reference.sampleMask || draft) return null;
        const data = new Uint8ClampedArray(image.width * image.height * 4);
        for (let p = 0; p < reference.sampleMask.length; p++) {
            const i = p * 4;
            data[i] = 72;
            data[i + 1] = 151;
            data[i + 2] = 255;
            data[i + 3] = reference.sampleMask[p] * .36;
        }
        return { width: image.width, height: image.height, data };
    }, [showArea, reference.sampleMask, draft, image]);
    function point(event) {
        const rect = event.currentTarget.getBoundingClientRect();
        return {
            x: Math.max(0, Math.min(image.width, Math.round((event.clientX - rect.left) * image.width / rect.width))),
            y: Math.max(0, Math.min(image.height, Math.round((event.clientY - rect.top) * image.height / rect.height))),
        };
    }
    return <>
        <div className="wfa-retouch-reference">
            <CanvasImage image={image} label="参考图，拖动框选服装取色" canvasProps={{
                onPointerDown: event => {
                    if (disabled || event.button !== 0) return;
                    start.current = point(event);
                    event.currentTarget.setPointerCapture(event.pointerId);
                },
                onPointerMove: event => {
                    if (start.current) setDraft(rectangle(start.current, point(event)));
                },
                onPointerUp: event => {
                    if (!start.current) return;
                    const area = rectangle(start.current, point(event));
                    start.current = null;
                    setDraft(null);
                    if (area.width >= 3 && area.height >= 3) onRegion(area);
                },
                onPointerCancel: () => { start.current = null; setDraft(null); },
            }} />
            {overlay && <CanvasImage image={overlay} label="上衣自动取色范围" canvasProps={{ className: "wfa-retouch-sample-mask" }} />}
            {region && <span aria-hidden="true" className="wfa-retouch-region" style={{
                left: `${region.x / image.width * 100}%`, top: `${region.y / image.height * 100}%`,
                width: `${region.width / image.width * 100}%`, height: `${region.height / image.height * 100}%`,
            }} />}
        </div>
        {(reference.sampleMask || reference.region) && <label className="wfa-retouch-area-toggle">
            <input type="checkbox" checked={showArea} onChange={event => setShowArea(event.target.checked)} />
            显示取色范围
        </label>}
    </>;
}

function BatchRecolor({ connected }) {
    const [document, setDocument] = useState(null);
    const [groupId, setGroupId] = useState("");
    const [source, setSource] = useState(null);
    const [references, setReferences] = useState([]);
    const [selected, setSelected] = useState(null);
    const [preview, setPreview] = useState(null);
    const [notice, setNotice] = useState(null);
    const [busy, setBusy] = useState(false);
    const [choosingCollision, setChoosingCollision] = useState(false);
    const lock = useRef(false);
    const nextId = useRef(0);
    const current = references.find(ref => ref.id === selected);
    const currentStats = current?.stats;
    const currentMode = current?.mode;
    const currentStrength = current?.strength;
    const currentFill = solidFillFor(current);
    const comparison = preview?.source === source && preview?.stats === currentStats &&
        preview?.mode === currentMode && preview?.strength === currentStrength && preview?.fill === currentFill ? preview : null;
    const enabled = references.filter(ref => ref.enabled);
    const ready = enabled.filter(ref => ref.stats && !needsReview(ref) && ref.name.trim());
    const duplicateNames = new Set(ready.map(ref => skuKey(ref.name))).size < ready.length;
    const conflicts = ready.flatMap(ref => {
        const matches = source?.existingSkus.filter(group => skuKey(group.name) === skuKey(ref.name)) ?? [];
        return matches.length ? [{ name: ref.name.trim(), updatable: matches.length === 1 && matches[0].managed }] : [];
    });
    const canWrite = !busy && source && ready.length > 0 && ready.length === enabled.length && !duplicateNames;

    useEffect(() => {
        if (!source || !currentStats) {
            setPreview(null);
            return;
        }
        const timer = setTimeout(() => {
            const identity = { source, stats: currentStats, mode: currentMode, strength: currentStrength, fill: currentFill };
            try {
                const image = renderRecolorPreview(source.image, source.weight, { src: source.stats, ref: currentStats },
                    recolorSettings(currentMode, currentStrength, currentFill));
                setPreview({ ...identity, image });
            } catch (error) {
                setPreview({ ...identity, error: error.message || String(error) });
            }
        }, 80);
        return () => clearTimeout(timer);
    }, [source, currentStats, currentMode, currentStrength, currentFill]);

    function notify(text, error = false) { setNotice({ text, error }); }

    async function run(label, work) {
        if (lock.current) return;
        lock.current = true;
        setBusy(true);
        notify(label);
        try {
            await work();
        } catch (error) {
            notify(error.message || String(error), true);
        } finally {
            lock.current = false;
            setBusy(false);
        }
    }

    function clearSource() {
        setSource(null);
        setPreview(null);
        setChoosingCollision(false);
        setReferences(items => items.map(ref => ({ ...ref, stats: null, sampleMask: null, confirmed: false, failed: false, message: "" })));
    }

    function updateReference(id, changes) {
        setChoosingCollision(false);
        setReferences(items => items.map(ref => ref.id === id ? { ...ref, ...changes } : ref));
    }

    /* 参考图多的时候逐个点 × 太慢，这里一次性清空整批 */
    function clearReferences() {
        const count = references.length;
        setChoosingCollision(false);
        setReferences([]);
        setSelected(null);
        setPreview(null);
        notify(`已清理 ${count} 张 SKU 参考图。`);
    }

    function syncSettings() {
        setReferences(items => items.map(ref => ref.enabled ? {
            ...ref, mode: currentMode, strength: currentStrength,
            ...(currentFill === undefined ? {} : { solidFill: currentFill }),
        } : ref));
        notify(`已同步调色参数到 ${enabled.length} 个勾选的 SKU。`);
    }

    function scanDocument() {
        run("正在扫描 Photoshop 文档…", async () => {
            clearSource();
            setDocument(null);
            setGroupId("");
            const doc = await invoke("retouch.inspect");
            const group = doc.groups.find(entry => entry.enabled);
            setDocument(doc);
            setGroupId(group ? String(group.id) : "");
            notify(group ? "选择服装蒙版组后读取原图。" : "请在 Photoshop 中创建带启用像素蒙版的服装图层组。", !group);
        });
    }

    function readSource() {
        run("正在读取合成图和蒙版…", async () => {
            clearSource();
            const target = { docId: document.docId, layerId: Number(groupId) };
            const sample = await invoke("retouch.read", target);
            const { image, weight } = readRecolorSample(sample);
            setSource({ target, revision: sample.revision, existingSkus: sample.existingSkus ?? [],
                image, weight, stats: recolor.analyzeSource(image, weight) });
            notify("已读取原图，可以分析参考图。");
        });
    }

    function importReferences(event) {
        const files = Array.from(event.target.files);
        event.target.value = "";
        run("正在读取参考图…", async () => {
            const added = [];
            const errors = [];
            const available = LIMIT - references.length;
            for (const file of files.slice(0, available)) {
                try {
                    const image = await referenceFromFile(file);
                    added.push({
                        id: ++nextId.current, image, file, name: (file.name.replace(/\.[^.]+$/, "").trim() || "新 SKU").slice(0, 160),
                        enabled: true, mode: DEFAULT_MODE, strength: 100, region: null,
                    });
                } catch (error) { errors.push(`${file.name}：${error.message}`); }
            }
            setReferences(items => [...items, ...added]);
            if (!selected && added.length) setSelected(added[0].id);
            if (files.length > available) errors.push("每批最多 40 张参考图");
            notify(`已加入 ${added.length} 张参考图。${errors.join(" · ")}`, errors.length > 0);
        });
    }

    function analyze() {
        run("正在分析参考图…", async () => {
            let count = 0;
            const analyzed = [];
            for (const ref of references) {
                if (!ref.enabled || ref.stats) {
                    analyzed.push(ref);
                    continue;
                }
                notify(`正在分析 ${ref.name}…`);
                await new Promise(resolve => setTimeout(resolve, 0));
                try {
                    const { sampleMask = null, ...stats } = ref.region
                        ? recolor.analyzeReference(ref.image, ref.region)
                        : await analyzeUpperGarmentReference(ref.image);
                    analyzed.push({ ...ref, stats, sampleMask, confirmed: false,
                        message: stats.uncertain ? "上衣取色面积较小，请确认" : ref.region ? "手动取色完成" : "上衣自动取色完成" });
                    count++;
                } catch (error) {
                    analyzed.push({ ...ref, stats: null, sampleMask: null, confirmed: false, message: error.message, failed: true });
                }
            }
            setReferences(analyzed.map(ref => ref.stats ? { ...ref, failed: false } : ref));
            notify(count ? `已分析 ${count} 张参考图。` : "参考图分析失败，请查看各 SKU 的提示。", !count);
        });
    }

    function openPreview() {
        run("正在打开调色大图…", async () => {
            const { data, width, height } = await referenceFromFile(current.file, 960);
            const url = await rgbaToBase64PNG(data, width, height);
            const confirmed = await invoke("retouch.previewDialog", {
                target: { ...source.target, revision: source.revision },
                stats: { src: source.stats, ref: current.stats },
                settings: recolorSettings(currentMode, currentStrength, currentFill),
                reference: { url, width, height },
                label: { sku: current.name || "当前 SKU", mode: MODES.find(([id]) => id === current.mode)?.[1],
                    strength: current.strength, fill: currentFill },
            });
            if (confirmed) {
                updateReference(current.id, {
                    strength: Math.round(confirmed.colorStrength * 100),
                    ...(confirmed.solidFill === undefined ? {} : { solidFill: Math.round(confirmed.solidFill * 100) }),
                });
                notify(`已保存「${current.name || "当前 SKU"}」的预览参数。`);
            } else setNotice(null);
        });
    }

    function apply(collision) {
        setChoosingCollision(false);
        run("正在创建 Photoshop 调整层…", async () => {
            const items = ready.map(ref => ({
                name: ref.name.trim(),
                recipe: recolor.buildNativeRecipe({ src: source.stats, ref: ref.stats },
                    recolorSettings(ref.mode, ref.strength, solidFillFor(ref))),
            }));
            const result = await invoke("retouch.apply", { ...source.target, revision: source.revision, collision, items });
            if (Number.isInteger(result.source?.revision)) {
                setSource({ ...source, ...result.source });
            } else clearSource();
            const updated = result.updated ? `其中 ${result.updated} 个同名旧组已隐藏备份。` : "";
            notify(`已写入 ${result.count} 个可编辑 SKU 组。${updated}首组可见，其余可在图层面板切换。`);
        });
    }

    return (
        <>
            <section className="wfa-retouch-card">
                <h2>调色原图</h2>
                <button type="button" disabled={!connected || busy} onClick={scanDocument}>扫描 Photoshop 文档</button>
                {document && <p className="wfa-retouch-hint">{document.name} · {document.width} × {document.height}</p>}
                {document?.groups.some(group => group.enabled) && <div className="wfa-retouch-actions">
                    <label className="wfa-retouch-field">服装蒙版组
                        <select value={groupId} disabled={busy} onChange={event => { setGroupId(event.target.value); clearSource(); }}>
                            {document.groups.map(group => <option key={group.id} value={group.id} disabled={!group.enabled}>{group.path}</option>)}
                        </select>
                    </label>
                    <button type="button" disabled={busy || !groupId} onClick={readSource}>读取原图</button>
                </div>}
            </section>
            <section className="wfa-retouch-card">
                <div className="wfa-retouch-heading">
                    <h2>SKU 参考图</h2>
                    <div className="wfa-retouch-heading-tools">
                        <span>{references.length} / {LIMIT}</span>
                        {references.length > 0 && <button type="button" disabled={busy} onClick={clearReferences}>全部清理</button>}
                    </div>
                </div>
                <label className="wfa-retouch-field">批量添加 PNG、JPG 或 WebP
                    <input type="file" multiple accept="image/png,image/jpeg,image/webp" onChange={importReferences} disabled={busy || references.length >= LIMIT} />
                </label>
                {references.length > 0 && <>
                    <ul className="wfa-retouch-list">
                        {references.map(ref => <li key={ref.id}>
                            <input type="checkbox" aria-label={`加入批次：${ref.name}`} checked={ref.enabled} disabled={busy}
                                onChange={event => updateReference(ref.id, { enabled: event.target.checked })} />
                            <button type="button" disabled={busy} aria-pressed={ref.id === selected} onClick={() => setSelected(ref.id)}>
                                <span>{ref.name || "未命名 SKU"}</span>
                                {ref.message && <small data-error={ref.failed || undefined}>{ref.message}</small>}
                            </button>
                            <button type="button" aria-label={`移除 ${ref.name}`} disabled={busy} onClick={() => {
                                const remaining = references.filter(item => item.id !== ref.id);
                                setChoosingCollision(false);
                                setReferences(remaining);
                                if (ref.id === selected) setSelected(remaining[0]?.id ?? null);
                            }}>×</button>
                        </li>)}
                    </ul>
                    {current && <>
                        <label className="wfa-retouch-field">SKU 名称
                            <input value={current.name} maxLength={160} disabled={busy} onChange={event => updateReference(current.id, { name: event.target.value })} />
                        </label>
                        <div className="wfa-retouch-actions">
                            <label className="wfa-retouch-field">调色方式
                                <select value={current.mode} disabled={busy} onChange={event => updateReference(current.id, { mode: event.target.value })}>
                                    {MODES.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                                </select>
                            </label>
                            <label className="wfa-retouch-field">颜色强度 {current.strength}%
                                <input type="range" min="0" max="100" value={current.strength} disabled={busy} onChange={event => updateReference(current.id, { strength: Number(event.target.value) })} />
                            </label>
                        </div>
                        {currentFill !== undefined && <label className="wfa-retouch-field">
                            <span>纯色填充 {currentFill}%</span>
                            <input type="range" aria-label="纯色填充" min="0" max="100" value={currentFill} disabled={busy}
                                onChange={event => updateReference(current.id, { solidFill: Number(event.target.value) })} />
                        </label>}
                        {enabled.some(ref => ref.id !== current.id) && <button type="button" disabled={busy} onClick={syncSettings}>
                            将当前参数应用到勾选的 SKU
                        </button>}
                        <p className="wfa-retouch-hint">自动取色仅识别上衣。识别不清时，可在参考图上框选一块上衣布料。</p>
                        <div className="wfa-retouch-images" role="group" aria-label={`${current.name || "当前 SKU"} 图像对比`}>
                            <figure>
                                <figcaption>SKU 参考图</figcaption>
                                <ReferencePreview key={current.id} reference={current} disabled={busy}
                                    onRegion={region => updateReference(current.id, {
                                        region, stats: null, sampleMask: null, confirmed: false, message: "", failed: false,
                                    })} />
                                {currentStats && <div className="wfa-retouch-swatch">
                                    <span aria-hidden="true" style={{ backgroundColor: `rgb(${currentStats.rgb.join(",")})` }} />
                                    <span>取色色样 {currentStats.coverage === undefined ? "" : `· 覆盖参考图 ${currentStats.coverage}%`}</span>
                                </div>}
                            </figure>
                            <figure>
                                <figcaption>调色效果</figcaption>
                                {comparison?.image ? <CanvasImage image={comparison.image} label="调色效果" /> :
                                    <p className="wfa-retouch-hint" role="status" data-error={Boolean(comparison?.error) || undefined}>
                                        {comparison?.error || (source && currentStats ? "正在生成预览…" : "分析当前 SKU 后显示")}
                                    </p>}
                            </figure>
                        </div>
                        <div className="wfa-retouch-actions">
                            <button type="button" disabled={busy || !comparison?.image} onClick={openPreview}>打开大图预览</button>
                            {needsReview(current) && <button type="button" disabled={busy} onClick={() =>
                                updateReference(current.id, { confirmed: true, message: "已确认自动取色" })}>确认此 SKU 的自动取色</button>}
                            {current.region && <button type="button" disabled={busy} onClick={() => updateReference(current.id, {
                                region: null, stats: null, sampleMask: null, confirmed: false, message: "", failed: false,
                            })}>恢复自动取色</button>}
                        </div>
                    </>}
                    <div className="wfa-retouch-actions">
                        <button type="button" disabled={busy || !source || !references.some(ref => ref.enabled && !ref.stats)} onClick={analyze}>分析参考图</button>
                        <button className="wfa-retouch-primary" type="button" disabled={!canWrite} onClick={() =>
                            conflicts.length ? setChoosingCollision(true) : apply("add")}>
                            写入 Photoshop（{ready.length}）
                        </button>
                    </div>
                    {enabled.some(needsReview) && <p className="wfa-retouch-hint">请检查并确认待确认的取色，或取消勾选对应 SKU。</p>}
                    {duplicateNames && <p className="wfa-retouch-hint">勾选的 SKU 有重名，请先修改名称。</p>}
                    {choosingCollision && canWrite && conflicts.length > 0 && <fieldset className="wfa-retouch-collisions">
                        <legend>处理同名 SKU</legend>
                        <p>{conflicts.map(item => item.name).join("、")}</p>
                        <div className="wfa-retouch-actions">
                            <button type="button" disabled={conflicts.some(item => !item.updatable)} onClick={() => apply("update")}>更新同名组并保留旧组备份</button>
                            <button type="button" onClick={() => apply("add")}>另存为新组</button>
                            <button type="button" onClick={() => setChoosingCollision(false)}>取消</button>
                        </div>
                        {conflicts.some(item => !item.updatable) && <p className="wfa-retouch-hint">同名组无法唯一识别，请另存为新组。</p>}
                    </fieldset>}
                </>}
            </section>
            {notice && <p role="status" className="wfa-retouch-notice" data-error={notice.error || undefined}>{notice.text}</p>}
        </>
    );
}

function QualityCheck({ connected }) {
    const [report, setReport] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    async function check() {
        setBusy(true);
        setReport(null);
        setError("");
        try {
            setReport(await invoke("retouch.check"));
        } catch (failure) {
            setError(failure.message || String(failure));
        } finally {
            setBusy(false);
        }
    }
    return <section className="wfa-retouch-card">
        <h2>成片质检</h2>
        <p className="wfa-retouch-hint">按白底商品图检查当前 Photoshop 合成图。</p>
        <button className="wfa-retouch-primary" type="button" disabled={!connected || busy} onClick={check}>{busy ? "正在检查…" : "检查当前文档"}</button>
        {error && <p role="status" data-error>{error}</p>}
        {report && <>
            <p role="status">{report.name} · {report.errors} 项未达标，{report.warns} 项建议复核</p>
            <ul className="wfa-retouch-report">
                {report.items.map(item => <li key={item.id} data-level={item.level}><strong>{item.name}</strong><span>{item.detail}</span></li>)}
            </ul>
        </>}
    </section>;
}

export function RetouchShell({ initialTool = "recolor" }) {
    const [tool, setTool] = useState(initialTool);
    const connected = isInWebView();
    return <div className="wfa-retouch">
        <WorkspaceHeader title="提效工具" />
        <nav className="wfa-retouch-tools" aria-label="提效工具">
            <button type="button" aria-pressed={tool === "recolor"} onClick={() => setTool("recolor")}>调色</button>
            <button type="button" aria-pressed={tool === "quality"} onClick={() => setTool("quality")}>质检</button>
            <button type="button" aria-pressed={tool === "cloth"} onClick={() => setTool("cloth")}>修图</button>
            <button type="button" aria-pressed={tool === "edgePush"} onClick={() => setTool("edgePush")}>推边</button>
            <button type="button" aria-pressed={tool === "sizeChart"} onClick={() => setTool("sizeChart")}>尺码表</button>
            <button type="button" aria-pressed={tool === "textLayer"} onClick={() => setTool("textLayer")}>文本识别</button>
        </nav>
        {!connected && tool !== "cloth" && tool !== "sizeChart" && <p className="wfa-retouch-notice">读取、调整及质检 Photoshop 文档需在插件面板中完成。</p>}
        <div hidden={tool !== "recolor"}><BatchRecolor connected={connected} /></div>
        <div hidden={tool !== "quality"}><QualityCheck connected={connected} /></div>
        <div hidden={tool !== "cloth"}><ClothTool connected={connected} /></div>
        <div hidden={tool !== "sizeChart"}><SizeChart active={tool === "sizeChart"} connected={connected} /></div>
        <div hidden={tool !== "edgePush"}><EdgePushTool connected={connected} /></div>
        <div hidden={tool !== "textLayer"}><TextLayerTool connected={connected} /></div>
    </div>;
}
