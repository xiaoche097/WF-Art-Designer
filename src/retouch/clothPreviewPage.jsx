import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import ReactDOM from "react-dom";
import { buildToneBands, combineToneBands, renderTone } from "../../plugin/host/retouch/clothTone.js";
import { ClothSliders, getClothParts, hasClothEffect } from "./ClothSliders.jsx";
import { readRecolorSample, renderRecolorPreview } from "./recolorImages.js";
import "./clothPreviewPage.css";

const decode = value => {
    const decoded = Uint8Array.fromBase64?.(value);
    return decoded ? new Uint8ClampedArray(decoded.buffer) : Uint8ClampedArray.from(atob(value), char => char.charCodeAt(0));
};

function draw(canvas, pixels, width, height) {
    const context = canvas.getContext("2d");
    const data = context.createImageData(width, height);
    data.data.set(pixels);
    context.putImageData(data, 0, 0);
}

function ComparisonCanvas({ pixels, width, height, label }) {
    const canvas = useRef(null);
    useLayoutEffect(() => draw(canvas.current, pixels, width, height), [pixels, width, height]);
    return <canvas ref={canvas} width={width} height={height} aria-label={label} />;
}

function PreviewComparison({ before, after, afterLabel, overlay, reference, children, footer }) {
    const [mode, setMode] = useState("split");
    const [split, setSplit] = useState(50);
    const [zoom, setZoom] = useState("fit");
    const showingReference = mode === "reference";
    const { width, height } = showingReference ? reference : before;
    const modes = [["split", "分屏对比"], ["before", "原图"], ["after", "效果"]];
    if (reference) modes.push(["reference", "SKU 参考图"]);
    return <div className="cloth-workspace">
        <header className="cloth-toolbar">
            <div role="group" aria-label="对比方式">
                {modes.map(([key, label]) =>
                    <button key={key} type="button" aria-pressed={mode === key} onClick={() => setMode(key)}>{label}</button>)}
            </div>
            <div role="group" aria-label="预览缩放">
                {[["fit", "适合窗口"], ["actual", "预览 1:1"], ["double", "预览 2×"]].map(([key, label]) =>
                    <button key={key} type="button" aria-pressed={zoom === key} onClick={() => setZoom(key)}>{label}</button>)}
            </div>
        </header>
        <div className="cloth-stage" data-zoom={zoom}>
            <div className="cloth-photo" style={{
                "--photo-width": `${width}px`, "--photo-ratio": width / height,
                "--preview-scale": zoom === "double" ? 2 : 1, "--split": `${split}%`,
            }} data-mode={mode}>
                {showingReference ? <img src={reference.url} alt="SKU 参考图" /> : <>
                    <ComparisonCanvas pixels={before.data} width={width} height={height} label="原始图像" />
                    <ComparisonCanvas pixels={after} width={width} height={height} label={afterLabel} />
                    {overlay && <ComparisonCanvas pixels={overlay} width={width} height={height} label="衣物识别区域蒙版" />}
                    {mode === "split" && <>
                        <div className="cloth-divider" aria-hidden="true" />
                        <span className="cloth-image-label">原图</span>
                        <span className="cloth-image-label cloth-result-label">效果</span>
                    </>}
                </>}
            </div>
        </div>
        <aside className="cloth-inspector">
            {children}
            {mode === "split" && <label className="wfa-cloth-strength">
                <span>对比分界 <output>{split}%</output></span>
                <input aria-label="对比分界" type="range" min="0" max="100" value={split}
                    onInput={event => setSplit(Number(event.currentTarget.value))}
                    onChange={event => setSplit(Number(event.currentTarget.value))} />
            </label>}
        </aside>
        <footer className="cloth-footer">{footer}</footer>
    </div>;
}

function ClothWorkspace({ frame }) {
    const { pixels, mask, analysisMask, width, height, regions, nonce } = frame;
    const send = message => window.uxpHost?.postMessage({ ...message, nonce });
    const [settings, setSettings] = useState(frame.settings);
    const [after, setAfter] = useState(pixels);
    const [showMask, setShowMask] = useState(false);
    const [error, setError] = useState("");
    const isolateRegions = frame.isolateRegions || settings.lowerFine !== undefined;
    const bands = useMemo(() =>
        buildToneBands(pixels, analysisMask, width, height, isolateRegions ? regions : null, settings.reconstruct, frame.fromPhotoshop),
        [pixels, analysisMask, width, height, regions, isolateRegions, settings.reconstruct, frame.fromPhotoshop]);
    const parts = useMemo(() => getClothParts(mask, regions), [mask, regions]);

    const overlay = useMemo(() => {
        if (!showMask) return null;
        const colors = new Uint8ClampedArray(mask.length * 4);
        for (let p = 0; p < mask.length; p++) {
            const lower = regions?.[p] === 2 || regions?.[p] === 5;
            colors[p * 4] = lower ? 255 : 70;
            colors[p * 4 + 1] = lower ? 174 : 164;
            colors[p * 4 + 2] = lower ? 48 : 255;
            colors[p * 4 + 3] = mask[p] * .45;
        }
        return colors;
    }, [mask, regions, showMask]);
    useLayoutEffect(() => {
        const request = requestAnimationFrame(() => {
            const field = combineToneBands(bands, settings, regions);
            setAfter(renderTone(pixels, width, height, field, width, height, mask, 100));
        });
        return () => cancelAnimationFrame(request);
    }, [bands, pixels, width, height, mask, settings, regions]);
    useLayoutEffect(() => {
        const receive = ({ data }) => { if (data?.type === "clothPreview.error") setError(data.message); };
        const escape = event => { if (event.key === "Escape") send({ type: "clothPreview.cancel" }); };
        window.addEventListener("message", receive);
        window.addEventListener("keydown", escape);
        return () => {
            window.removeEventListener("message", receive);
            window.removeEventListener("keydown", escape);
        };
    }, []);

    return <PreviewComparison before={{ data: pixels, width, height }} after={after}
        afterLabel="衣物美化后的图像" overlay={overlay} footer={<>
            <span>预览 ${width} × ${height} · 写入原图尺寸 ${frame.originalWidth} × ${frame.originalHeight}</span>
            <div>
                <button type="button" onClick={() => send({ type: "clothPreview.cancel" })}>取消</button>
                <button type="button" className="cloth-confirm" disabled={!hasClothEffect(settings, parts)}
                    onClick={() => send({ type: "clothPreview.confirm", settings })}>应用到 Photoshop</button>
            </div>
        </>}>
            <h1>衣物调整</h1>
            <ClothSliders settings={settings} parts={parts} onChange={setSettings} />
            <label className="cloth-mask-toggle"><input type="checkbox" checked={showMask}
                onChange={event => setShowMask(event.target.checked)} />查看衣物识别区域</label>
            {showMask && !frame.fromPhotoshop && <p className="cloth-mask-key">蓝色为上装或连衣裙，橙色为下装。</p>}
            <button type="button" onClick={() => setSettings({
                ...settings, fine: 0, coarse: 0,
                ...(settings.lowerFine === undefined ? {} : { lowerFine: 0, lowerCoarse: 0 }),
            })}>重置调整</button>
            {error && <p role="alert">{error}</p>}
    </PreviewComparison>;
}

function RecolorWorkspace({ frame, before, weight }) {
    const [settings, setSettings] = useState(frame.settings);
    const [preview, setPreview] = useState(() => ({
        settings, image: renderRecolorPreview(before, weight, frame.stats, settings),
    }));
    const [error, setError] = useState("");
    const send = (type, extra) => window.uxpHost?.postMessage({ type, nonce: frame.nonce, ...extra });
    const close = () => send("clothPreview.cancel");
    useLayoutEffect(() => {
        const escape = event => { if (event.key === "Escape") close(); };
        const receive = ({ data }) => { if (data?.type === "clothPreview.error") setError(data.message); };
        window.addEventListener("keydown", escape);
        window.addEventListener("message", receive);
        return () => {
            window.removeEventListener("keydown", escape);
            window.removeEventListener("message", receive);
        };
    }, []);
    useLayoutEffect(() => {
        if (preview.settings === settings) return;
        const timer = setTimeout(() => {
            try {
                setPreview({ settings, image: renderRecolorPreview(before, weight, frame.stats, settings) });
                setError("");
            } catch (failure) {
                setError(failure.message || String(failure));
            }
        }, 65);
        return () => clearTimeout(timer);
    }, [settings, preview, before, weight, frame.stats]);

    function range(label, field) {
        const percent = Math.round(settings[field] * 100);
        return <label className="wfa-cloth-strength">
            <span>{label} <output>{percent}%</output></span>
            <input type="range" aria-label={label} min="0" max="100" value={percent}
                onChange={event => setSettings({ ...settings, [field]: Number(event.currentTarget.value) / 100 })} />
        </label>;
    }

    return <PreviewComparison before={before} after={preview.image.data} afterLabel="调色效果" reference={frame.reference}
        footer={<>
            <span>预览 {before.width} × {before.height}</span>
            <div>
                <button type="button" onClick={close}>取消</button>
                <button type="button" className="cloth-confirm" disabled={preview.settings !== settings}
                    onClick={() => send("clothPreview.confirm", { settings })}>保存到当前 SKU</button>
            </div>
        </>}>
        <h1>批量调色预览</h1>
        <dl className="cloth-recolor-details">
            <dt>SKU</dt><dd>{frame.label.sku}</dd>
            <dt>调色方式</dt><dd>{frame.label.mode}</dd>
        </dl>
        {range("颜色强度", "colorStrength")}
        {settings.solidFill !== undefined && range("纯色填充", "solidFill")}
        {error && <p role="alert">{error}</p>}
    </PreviewComparison>;
}

const root = document.getElementById("cloth-preview-root");
try {
    const payload = JSON.parse(document.getElementById("cloth-data").textContent);
    if (payload.kind === "recolor") {
        document.title = "批量调色预览";
        const { image, weight } = readRecolorSample(payload.sample);
        ReactDOM.render(<RecolorWorkspace frame={payload} before={image} weight={weight} />, root);
    } else {
        const mask = decode(payload.mask);
        ReactDOM.render(<ClothWorkspace frame={{ ...payload, pixels: decode(payload.rgba), mask,
            analysisMask: payload.analysisMask ? decode(payload.analysisMask) : mask,
            regions: payload.regions ? decode(payload.regions) : null }} />, root);
    }
} catch (error) {
    root.textContent = "无法加载大图。请关闭窗口，在插件面板查看预览或生成图层。";
    console.error("[WF] Retouch preview failed", error);
}
