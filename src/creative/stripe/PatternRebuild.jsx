import React, { useEffect, useRef, useState } from "react";
import { invoke } from "../../bridge/uxpBridge.js";
import { blendPattern, measurePattern, renderPattern, verifyPattern } from "./patternGeometry.js";
import { describePattern, patternPrompt, resolvePatternSpec } from "./patternSpec.js";
import { encodePixels, putPatternFrame, readPatternTarget, referenceModelId, requestPatternCandidate } from "./patternPhotoshop.js";
import { loadStripeFile, loadStripePhotoshopFile } from "./stripeImage.js";

const initialRoi = { x: .16, y: .16, width: .68, height: .68 };
const ignore = () => {};
const kind = { stripe: "条纹", dot: "波点" };

function Preview({ frame, label }) {
    const canvas = useRef(null);
    useEffect(() => { putPatternFrame(canvas.current, frame); }, [frame]);
    return <canvas ref={canvas} className="wfa-pattern-preview" role="img" aria-label={label} />;
}

function maskedFrame(frame, mask) {
    const data = new Uint8ClampedArray(frame.data);
    for (let p = 0; p < mask.length; p++) if (mask[p] < 250) data[p * 4 + 3] = 0;
    return { ...frame, data };
}

export function PatternRebuild({ Region, imageRequestRef, inPhotoshop }) {
    const [target, setTarget] = useState(null);
    const [targetRoi, setTargetRoi] = useState(initialRoi);
    const [reference, setReference] = useState(null);
    const [referenceRoi, setReferenceRoi] = useState(initialRoi);
    const [type, setType] = useState("stripe");
    const [source, setSource] = useState("original");
    const [piece, setPiece] = useState("");
    const [instruction, setInstruction] = useState("");
    const [ratio, setRatio] = useState("1");
    const [size, setSize] = useState("");
    const [unit, setUnit] = useState("percent");
    const [angle, setAngle] = useState("");
    const [masks, setMasks] = useState(null);
    const [layerId, setLayerId] = useState("");
    const [prepared, setPrepared] = useState(null);
    const [result, setResult] = useState(null);
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const blocked = useRef(false);
    const activeRun = useRef(null);
    useEffect(() => () => activeRun.current?.abort(), []);

    function update(setter, value) {
        if (blocked.current) return;
        setter(value);
        setPrepared(null);
        setResult(null);
        setError("");
        setNotice("");
    }

    async function run(label, work) {
        if (blocked.current) return;
        blocked.current = true;
        setBusy(label);
        setError("");
        setNotice("");
        try { await work(); }
        catch (failure) { setError(failure?.message || String(failure)); }
        finally { blocked.current = false; setBusy(""); }
    }

    function readTarget() {
        return run("正在读取衣片选区…", async () => {
            setPrepared(null);
            setResult(null);
            setTarget(null);
            const next = await readPatternTarget(layerId ? Number(layerId) : undefined);
            setTarget(next);
            setTargetRoi(initialRoi);
        });
    }

    function loadFile(file, forReference) {
        return run("正在读取图片…", async () => {
            const next = await (/\.(?:psd|psb)$/i.test(file.name) ? loadStripePhotoshopFile(file) : loadStripeFile(file));
            if (forReference) {
                setReference(next);
                setReferenceRoi(initialRoi);
                setRatio("1");
            } else {
                setTarget({ id: null, title: file.name, frame: next.frame,
                    mask: Uint8ClampedArray.from({ length: next.frame.width * next.frame.height }, (_, p) => next.frame.data[p * 4 + 3]) });
                setTargetRoi(initialRoi);
            }
            setPrepared(null);
            setResult(null);
        });
    }

    function prepare() {
        return run("正在测量纹理与生成预览…", async () => {
            setPrepared(null);
            setResult(null);
            await new Promise(resolve => setTimeout(resolve, 0));
            const headingOverride = angle.trim() === "" ? undefined : Number(angle);
            if (headingOverride !== undefined && (!Number.isFinite(headingOverride) || Math.abs(headingOverride) > 180)) {
                throw Error("衣片方向必须在 -180° 到 180° 之间");
            }
            const original = measurePattern(maskedFrame(target.frame, target.mask), targetRoi, type, { angle: headingOverride });
            const fromReference = source === "reference";
            if (fromReference && !reference) throw Error("请先导入图二并框选一块平整的纹理");
            const measured = fromReference ? measurePattern(reference.frame, referenceRoi, type) : original;
            if (measured.reason) throw Error(measured.reason);
            const u = (measured.angle || 0) * Math.PI / 180 + (type === "stripe" ? -Math.PI / 2 : 0);
            const nativeScale = fromReference ? 1 / Math.hypot(
                Math.cos(u) * reference.frame.width / reference.sourceWidth,
                Math.sin(u) * reference.frame.height / reference.sourceHeight) : 1;
            const spec = resolvePatternSpec({ instruction, type, piece, source, measured, size, unit,
                pixelsPerReferencePixel: fromReference ? nativeScale * Number(ratio) : 1 });
            const layout = !original.reason ? original : { angle: measured.angle };
            const heading = headingOverride ?? layout.angle;
            const candidate = renderPattern(target.frame, target.mask, targetRoi, spec,
                heading === layout.angle ? layout : { ...layout, angle: heading, field: undefined }, original.reason ? null : original);
            const preview = blendPattern(target.frame, candidate, target.mask);
            const verification = verifyPattern(maskedFrame(preview, target.mask), targetRoi, spec);
            setPrepared({ spec, candidate, preview, verification,
                prompt: patternPrompt(instruction, spec, source, target.frame.width, target.frame.height) });
        });
    }

    function generate() {
        return run("正在将精准提示词和纹理提交给织影…", async () => {
            setResult(null);
            const controller = new AbortController();
            activeRun.current = controller;
            try {
                const model = imageRequestRef?.current;
                if (!referenceModelId(model?.task.model)) throw Error("请先在织影选择 GPT 图像模型或 Nano Banana 2.1");
                const candidate = await requestPatternCandidate(model, prepared.prompt, prepared.spec,
                    target, source === "reference" ? reference.frame : null, controller.signal);
                if (controller.signal.aborted) return;
                const preview = candidate ? blendPattern(target.frame, candidate, target.mask) : null;
                const checked = preview && verifyPattern(maskedFrame(preview, target.mask), targetRoi, prepared.spec);
                if (checked?.ok) {
                    setResult({ candidate, preview });
                    setNotice("模型回图的纹理尺寸已通过校验");
                } else if (prepared.verification.ok) {
                    setResult({ candidate: prepared.candidate, preview: prepared.preview });
                    setNotice("模型回图的对位或尺寸未达标，已使用本地校正，尺寸复测通过");
                } else {
                    throw Error(checked?.measured.reason || prepared.verification.measured.reason ||
                        "模型回图和本地校正的尺寸均未达标，请调整取样区域或目标尺寸");
                }
            } catch (failure) {
                if (!controller.signal.aborted) throw failure;
                setNotice("已取消生成");
            } finally {
                activeRun.current = null;
            }
        });
    }

    const readFile = forReference => event => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void loadFile(file, forReference);
    };
    const shown = result?.preview || prepared?.preview;
    const currentModel = imageRequestRef?.current?.task.model;
    return <>
        <section className="wfa-creative-card">
            <h3>衣片印花重构</h3>
            <div className="wfa-creative-buttons">
                <label>印花类型<select disabled={!!busy} value={type} onChange={event => update(setType, event.target.value)}>
                    <option value="stripe">条纹</option><option value="dot">波点</option>
                </select></label>
                <label>纹理来源<select disabled={!!busy} value={source} onChange={event => update(setSource, event.target.value)}>
                    <option value="original">缩放图一原有印花</option><option value="reference">用图二替换印花</option>
                </select></label>
            </div>
            {inPhotoshop ? <>
                <p>先在 Photoshop 用选区或像素蒙版圈出一块衣片。扣件、缝线和遮挡处留在范围外。</p>
                <div className="wfa-creative-buttons">
                    <button type="button" disabled={!!busy} onClick={readTarget}>读取图一衣片</button>
                    <button type="button" disabled={!!busy} onClick={() => run("正在扫描蒙版…", async () => {
                        const doc = await invoke("cloth.inspect");
                        setMasks(doc.masks || []);
                        setLayerId("");
                        setTarget(null);
                        setPrepared(null);
                        setResult(null);
                    })}>扫描图层蒙版</button>
                </div>
                {masks && <label>衣片范围<select value={layerId} disabled={!!busy} onChange={event => {
                    update(setLayerId, event.target.value);
                    setTarget(null);
                }}>
                    <option value="">Photoshop 当前选区</option>
                    {masks.map(mask => <option key={mask.id} value={mask.id}>{mask.name}</option>)}
                </select></label>}
            </> : <label>导入裁好的图一衣片（预览）<input type="file" accept="image/png,image/jpeg,image/webp,.psd,.psb" disabled={!!busy} onChange={readFile(false)} /></label>}
            {target && <>
                <p>在图一拖框标记平整的测量区域。写入范围以 Photoshop 选区或蒙版为准。</p>
                <Region image={target} roi={targetRoi} onChange={busy ? ignore : value => update(setTargetRoi, value)} label="图一衣片测量范围" />
            </>}
            {source === "reference" && <>
                <label>图二纹理参考<input type="file" accept="image/png,image/jpeg,image/webp,.psd,.psb" disabled={!!busy} onChange={readFile(true)} /></label>
                {reference && <>
                    <p>在图二框入多组完整印花，避开阴影和遮挡。</p>
                    <Region image={reference} roi={referenceRoi} onChange={busy ? ignore : value => update(setReferenceRoi, value)} label="图二纹理取样范围" />
                    <label>图二 1 px 对应图一（px）<input type="number" step="any" min="0.01" max="100" value={ratio} disabled={!!busy}
                        onChange={event => update(setRatio, event.target.value)} placeholder="同尺度时填写 1" /></label>
                </>}
            </>}
            <div className="wfa-creative-buttons">
                <label>尺寸单位<select value={unit} disabled={!!busy} onChange={event => {
                    update(setUnit, event.target.value);
                    setSize("");
                }}>
                    <option value="percent">缩放百分比</option><option value="px">目标像素</option>
                </select></label>
                <label>{type === "stripe" ? "条纹周期" : "波点直径"}（{unit === "px" ? "px" : "%"}）
                    <input type="number" min="0.01" step="any" value={size} disabled={!!busy}
                        onChange={event => update(setSize, event.target.value)} placeholder={unit === "percent" ? "100" : "沿用测量值"} />
                </label>
            </div>
            {type === "dot" && source === "original" && <p>默认保留原圆心和间距，只调整完整波点的直径。</p>}
            <details><summary>方向与提示词</summary>
                {(type === "stripe" || source === "reference") &&
                    <label>纹理方向（°）<input type="number" min="-180" max="180" step="any" value={angle} disabled={!!busy}
                        onChange={event => update(setAngle, event.target.value)} placeholder="自动，0° 为水平" /></label>}
                <label>作用衣片<input value={piece} maxLength={60} disabled={!!busy} onChange={event => update(setPiece, event.target.value)} placeholder="例如左袖（选填）" /></label>
                <label>精准提示词<textarea rows={3} value={instruction} disabled={!!busy} onChange={event => update(setInstruction, event.target.value)}
                    placeholder={type === "stripe" ? "例如条纹宽度缩小 30%" : "例如波点直径放大 1.5 倍，间距不变"} /></label>
            </details>
            <button type="button" disabled={!!busy || !target || source === "reference" && !reference} onClick={prepare}>计算尺寸并预览</button>
        </section>
        {prepared && <section className="wfa-creative-card">
            <h3>{kind[type]}目标尺寸</h3>
            <p>{describePattern(prepared.spec)}</p>
            {prepared.candidate.resizedDots && <p>已按原圆心调整 {prepared.candidate.resizedDots} 个完整波点。</p>}
            {!prepared.candidate.resizedDots &&
                <p>{prepared.verification.ok ? "预览复测通过" : "已按目标数值绘制，请核对印花与衣片边缘。"}</p>}
            <div className="wfa-pattern-compare">
                <figure><figcaption>原图</figcaption><Preview frame={target.frame} label="原图衣片" /></figure>
                <figure><figcaption>{result ? "已校验结果" : "尺寸预览"}</figcaption><Preview frame={shown} label="重构结果衣片" /></figure>
            </div>
            <div className="wfa-creative-buttons">
                {type === "stripe" && source === "original" && referenceModelId(currentModel) &&
                    <button type="button" disabled={!!busy} onClick={generate}>AI 试修并校验</button>}
                {result && <button type="button" disabled={!!busy} onClick={() => setResult(null)}>使用本地预览</button>}
                {activeRun.current && <button type="button" onClick={() => { activeRun.current.abort(); setBusy("正在取消…"); }}>取消生成</button>}
                {inPhotoshop && <button type="button" className="wfa-creative-primary" disabled={!!busy || !target.id}
                    onClick={() => run("正在写入 Photoshop 图层…", async () => {
                        const pixels = (result?.candidate ?? prepared.candidate).data;
                        await invoke("cloth.apply", { id: target.id, patternPixels: encodePixels(pixels) });
                        setNotice("已写入独立图层");
                        setResult(null);
                        setPrepared(null);
                    })}>写入 Photoshop 新图层</button>}
            </div>
        </section>}
        {(busy || notice) && <p role="status">{busy || notice}</p>}
        {error && <p role="alert">{error}</p>}
    </>;
}
