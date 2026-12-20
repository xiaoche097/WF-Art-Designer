import React, { useEffect, useMemo, useRef, useState } from "react";
import { runBananaImage, resolveBananaRunConfig } from "../banana/bananaApi.js";
import { readModelImageOptions } from "../banana/imageModelOptions.js";
import { LIBTV } from "../banana/libtvApi.js";
import { readCompatLocalStorage } from "../utils/storageKeyCompat.js";
import { hostFetch } from "../bridge/hostNetwork.js";
import { composite } from "../../plugin/host/retouch/clothComposite.js";
import { buildGarmentRelief, isLower, renderTone } from "../../plugin/host/retouch/clothTone.js";

const tools = [
    ["debris", "去毛球与灰尘", "Remove isolated lint, hairs, pills and small dust specks without removing weave, print or seams."],
    ["sweat", "去汗渍", "Remove only localized sweat darkening. Restore nearby fabric color and preserve lighting, seams, folds and texture."],
    ["edge", "衣缘修整", "Tidy wrinkles and irregularities just inside the garment edge. Keep the original silhouette and bordering objects fixed."],
    ["garment", "AI 布面重建", "Rebuild the visible fabric underneath small ripples and compression creases, including around the sleeves, underarms, and hem. Keep the original cast-shadow boundaries, the broad highlight and shadow gradients, torso volume, intentional drape, stitching, trims, patterns, lace, weave, color, and fabric silhouette. Keep each retained feature at the same pixel coordinates."],
    ["volume", "裙子蓬松", "Make the skirt look fuller through folds, shading and drape within its original contour. Do not extend its silhouette."],
    ["hem", "裙摆平整", "Smooth the skirt hem and its nearby folds while keeping the existing skirt silhouette fixed."],
    ["shoes", "鞋面去污", "Clean the existing shoes only. Restore the original material, color, details and shoe outlines."],
];

function readProfile() {
    const get = key => JSON.parse(readCompatLocalStorage(key) || "null");
    const selected = get("banana_provider");
    const custom = get("banana_custom_providers");
    const profile = (Array.isArray(custom) ? custom.find(item => item.id === selected) : null) || get("banana_zhiying_profile");
    if (!profile?.model) throw Error("请先在织影账户管理中配置支持图片编辑的模型");
    return resolveBananaRunConfig(profile);
}

function regionFor(tool, source, mask, upperEnabled, lowerEnabled) {
    if (tool === "shoes") return source.approvedShoes;
    if (tool === "garment") return mask && Uint8Array.from(mask, (value, p) =>
        (isLower(source.regions[p]) ? lowerEnabled : upperEnabled) ? value : 0);
    if (tool === "hem" || tool === "volume") return mask && Uint8Array.from(mask, (value, i) =>
        source.regions[i] === 3 || source.regions[i] === 5 ? value : 0);
    if (tool === "edge" && mask) {
        const { width, height } = source.frame;
        const dx = Math.max(2, Math.round(Math.max(width, height) * .012));
        return Uint8Array.from(mask, (value, p) => {
            if (!value) return 0;
            const x = p % width, y = Math.floor(p / width);
            const safe = source.approvedClothing;
            return x < dx || x + dx >= width || y < dx || y + dx >= height ||
                !safe[p - dx] || !safe[p + dx] || !safe[p - dx * width] || !safe[p + dx * width] ? value : 0;
        });
    }
    return mask;
}

function put(canvas, pixels, width, height) {
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    const data = context.createImageData(width, height);
    data.data.set(pixels);
    context.putImageData(data, 0, 0);
}

async function generate(tool, frame, mask, profile) {
    const { width, height, pixels } = frame;
    const garment = tool[0] === "garment";
    const input = new Uint8ClampedArray(pixels.length);
    input.fill(255);
    let left = width, top = height, right = 0, bottom = 0;
    for (let p = 0; p < mask.length; p++) {
        const i = p * 4;
        if (mask[p]) {
            input.set(pixels.subarray(i, i + 4), i);
            const x = p % width, y = Math.floor(p / width);
            left = Math.min(left, x); top = Math.min(top, y);
            right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
        } else if (garment) input.fill(128, i, i + 3);
    }
    if (right <= left || bottom <= top) throw Error("没有可重建的布面区域");
    const padding = Math.ceil(Math.max(right - left, bottom - top) * .05);
    left = garment ? Math.max(0, left - padding) : 0;
    top = garment ? Math.max(0, top - padding) : 0;
    right = garment ? Math.min(width, right + padding) : width;
    bottom = garment ? Math.min(height, bottom + padding) : height;
    const cropWidth = right - left, cropHeight = bottom - top;
    const cutout = document.createElement("canvas");
    put(cutout, input, width, height);
    const canvas = document.createElement("canvas");
    const edge = garment ? 1024 : 640;
    canvas.width = canvas.height = edge;
    const scale = edge / Math.max(cropWidth, cropHeight);
    const w = Math.max(1, Math.round(cropWidth * scale)), h = Math.max(1, Math.round(cropHeight * scale));
    const x = Math.floor((edge - w) / 2), y = Math.floor((edge - h) / 2);
    const context = canvas.getContext("2d");
    const backdrop = garment ? "neutral gray" : "white";
    context.fillStyle = garment ? "#808080" : "white";
    context.fillRect(0, 0, edge, edge);
    context.drawImage(cutout, left, top, cropWidth, cropHeight, x, y, w, h);
    const [, , task] = tool;
    const prompt = `Edit the visible target garment or shoes only. ${task} Keep the square canvas, exact framing and pixel alignment. Leave the ${backdrop} background and all blank gaps unchanged. Return the whole square canvas without cropping or text.`;
    const options = { model: profile.model, prompt, timeoutMs: 120000 };
    if (garment) {
        const { sizes, ratios, openAiSizeMode } = readModelImageOptions(null, profile.model, profile.protocol);
        if (profile.protocol === LIBTV || ratios.includes("1:1")) options.aspectRatio = "1:1";
        options.size = ["1024x1024", "1K"].find(size => sizes.includes(size));
        options.openAiSizeMode = openAiSizeMode;
    }
    const [result] = await runBananaImage(profile, options,
        { mimeType: "image/png", base64: canvas.toDataURL("image/png").split(",")[1], filename: "cloth.png" });
    let data = result;
    if (!result.startsWith("data:")) {
        const reply = await hostFetch(result, { returnBinary: true, timeoutMs: 30000 });
        if (!reply.ok || !reply.bodyBase64 || !/^image\/(png|jpeg|webp)/i.test(reply.contentType || "")) throw Error("无法下载修复结果");
        data = `data:${reply.contentType.split(";")[0]};base64,${reply.bodyBase64}`;
    }
    const image = new Image();
    image.src = data;
    await image.decode();
    const size = image.naturalWidth;
    if (size < 256 || size !== image.naturalHeight) throw Error("模型未返回可对齐的方形图片，已停止写入");
    cutout.width = width;
    cutout.height = height;
    const output = cutout.getContext("2d");
    const ratio = size / edge;
    output.drawImage(image, x * ratio, y * ratio, w * ratio, h * ratio, left, top, cropWidth, cropHeight);
    return output.getImageData(0, 0, width, height).data;
}

export function ClothFinishing({ source, mask, settings, disabled, onWrite }) {
    const [choice, setChoice] = useState("garment");
    const [armed, setArmed] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [generated, setGenerated] = useState(null);
    const [strength, setStrength] = useState(100);
    const [original, setOriginal] = useState(false);
    const canvas = useRef(null);
    const originalCanvas = useRef(null);
    const alive = useRef(true);
    useEffect(() => () => { alive.current = false; }, []);
    const upperEnabled = settings.upper > 0;
    const lowerEnabled = settings.lower > 0;
    const region = useMemo(() => regionFor(choice, source, mask, upperEnabled, lowerEnabled),
        [choice, source, mask, upperEnabled, lowerEnabled]);
    const activeMask = useMemo(() => generated && Uint8Array.from(generated.region, value => Math.round(value * strength / 100)), [generated, strength]);
    useEffect(() => {
        if (!canvas.current || !generated) return;
        const { width, height, pixels } = source.frame;
        const result = original ? pixels : generated.relief
            ? renderTone(pixels, width, height, generated.relief, width, height, activeMask, 100)
            : composite(pixels, generated.pixels, activeMask);
        put(canvas.current, result, width, height);
        if (originalCanvas.current) put(originalCanvas.current, pixels, width, height);
    }, [source, generated, activeMask, original]);

    async function submit() {
        const { profile, region } = armed;
        setArmed(null);
        setBusy(true);
        setError("");
        setGenerated(null);
        try {
            const pixels = await generate(tools.find(tool => tool[0] === choice), source.frame, region, profile);
            if (alive.current) {
                const frame = source.frame;
                const relief = choice === "garment"
                    ? buildGarmentRelief(frame.pixels, pixels, region, frame.width, frame.height, source.regions) : null;
                setGenerated({ pixels, region, relief, scope: choice === "shoes" ? "shoes" : "clothing" });
            }
        } catch (problem) {
            if (alive.current) setError(problem.message);
        } finally {
            if (alive.current) setBusy(false);
        }
    }

    return <details className="wfa-cloth-advanced">
        <summary>{onWrite ? "布面重建与局部修复 · AI" : "布面重建 · AI"}</summary>
        {onWrite && <label className="wfa-retouch-field">修复项目
            <select value={choice} disabled={busy || disabled} onChange={event => {
                setChoice(event.target.value); setGenerated(null); setArmed(null); setError("");
            }}>
                {tools.map(([key, title]) => <option key={key} value={key}>{title}</option>)}
            </select>
        </label>}
        {!region?.some(Boolean) && <p className="wfa-retouch-hint">当前图未识别到此工具的目标区域。</p>}
        {choice === "garment" && <p className="wfa-retouch-hint">用织影重建选中布面的褶皱，再合回原图的布纹和颜色。</p>}
        {choice === "sweat" && <p className="wfa-retouch-hint">可以先用高级蒙版缩小到汗渍位置。</p>}
        {["volume", "hem", "edge"].includes(choice) && <p className="wfa-retouch-hint">效果限定在原有衣物轮廓内。</p>}
        {!armed && <button type="button" disabled={disabled || busy || !region?.some(Boolean)} onClick={() => {
            setError("");
            try { setArmed({ profile: readProfile(), region }); }
            catch (problem) { setError(problem.message); }
        }}>{busy ? "正在生成局部效果…" : "准备局部预览"}</button>}
        {armed && <div className="wfa-retouch-actions">
            <p>只发送已选区域内的图像像素至 {armed.profile.endpointLabel}。</p>
            <button type="button" onClick={() => setArmed(null)}>取消</button>
            <button type="button" disabled={disabled || armed.region !== region} onClick={submit}>发送并生成</button>
        </div>}
        {generated && <>
            <label className="wfa-cloth-strength">局部修复强度 {strength}%
                <input type="range" min="0" max="100" value={strength} onChange={event => setStrength(Number(event.target.value))} />
            </label>
            {onWrite ? <>
                <button type="button" aria-pressed={original} onClick={() => setOriginal(!original)}>{original ? "看修复图" : "看原图"}</button>
                <canvas ref={canvas} aria-label="局部修复预览" />
                <button className="wfa-retouch-primary" type="button"
                disabled={disabled || busy || !strength || generated.region !== region}
                onClick={() => onWrite(generated.pixels, generated.relief ? generated.region : activeMask, generated.scope,
                    generated.relief ? { generatedMode: "garmentRelief", generatedStrength: strength } : {})}>
                    生成局部修复图层到 Photoshop
                </button>
            </> : <div className="wfa-cloth-web-compare">
                <figure><figcaption>原图</figcaption><canvas ref={originalCanvas} aria-label="布面重建原图" /></figure>
                <figure><figcaption>布面重建效果</figcaption><canvas ref={canvas} aria-label="布面重建效果" /></figure>
            </div>}
        </>}
        {error && <p role="alert" className="wfa-retouch-notice" data-error>{error}</p>}
    </details>;
}
