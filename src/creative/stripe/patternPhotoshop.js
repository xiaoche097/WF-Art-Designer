import { runBananaImage } from "../../banana/bananaApi.js";
import { hostFetch } from "../../bridge/hostNetwork.js";
import { invoke } from "../../bridge/uxpBridge.js";
import { patternSampler } from "./patternGeometry.js";
import { describePattern } from "./patternSpec.js";

export const decodePixels = value => Uint8ClampedArray.from(atob(value), char => char.charCodeAt(0));

export function encodePixels(bytes) {
    const chunks = [];
    for (let offset = 0; offset < bytes.length; offset += 8192) chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
    return btoa(chunks.join(""));
}

export function putPatternFrame(canvas, frame) {
    canvas.width = frame.width;
    canvas.height = frame.height;
    const ctx = canvas.getContext("2d");
    const data = ctx.createImageData(frame.width, frame.height);
    data.data.set(frame.data);
    ctx.putImageData(data, 0, 0);
    return ctx;
}

export async function readPatternTarget(layerId) {
    const document = await invoke("cloth.inspect");
    const data = await invoke("cloth.read", { docId: document.docId, layerId, pattern: true });
    return { id: data.id, title: data.title, mask: decodePixels(data.constraint),
        frame: { width: data.width, height: data.height, data: decodePixels(data.rgba) } };
}

export function referenceModelId(id) {
    const model = String(id || "").split("/").at(-1);
    return /^(?:gpt-image-|chatgpt-image-)/i.test(model) || /^(?:gemini[-_])?nano[-_]?banana[-_]?2[._-]1(?:$|[-_])/i.test(model);
}

function modelImage(canvas, filename) {
    return { base64: canvas.toDataURL("image/png").split(",")[1], mimeType: "image/png", filename };
}

export function textureGuide(spec) {
    const canvas = document.createElement("canvas");
    const stepX = spec.type === "dot" ? spec.spacingX : 64;
    const stepY = spec.type === "dot" ? spec.spacingY : spec.period;
    canvas.width = Math.ceil(stepX * 3);
    canvas.height = Math.ceil(stepY * (spec.stagger ? 4 : 3));
    const ctx = canvas.getContext("2d");
    const tiles = ctx.createImageData(canvas.width, canvas.height);
    const sample = patternSampler(spec, { angle: 0 }, { x: 0, y: 0, width: 1, height: 1 }, canvas.width, canvas.height);
    for (let y = 0, i = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++, i += 4) {
        tiles.data.set([...sample(x + .5, y + .5), 255], i);
    }
    ctx.putImageData(tiles, 0, 0);
    return canvas;
}

export async function requestPatternCandidate(request, prompt, spec, target, reference, signal) {
    if (!referenceModelId(request?.task.model)) throw Error("请先在织影选择 GPT 图像模型或 Nano Banana 2.1");
    const { frame, mask } = target;
    const canvas = document.createElement("canvas");
    const edge = 1024, scale = Math.min(1, edge / Math.max(frame.width, frame.height));
    const w = Math.max(1, Math.round(frame.width * scale)), h = Math.max(1, Math.round(frame.height * scale));
    const x = Math.floor((edge - w) / 2), y = Math.floor((edge - h) / 2);
    canvas.width = canvas.height = edge;
    const context = canvas.getContext("2d");
    const source = document.createElement("canvas");
    putPatternFrame(source, frame);
    context.fillStyle = "#808080";
    context.fillRect(0, 0, edge, edge);
    context.drawImage(source, x, y, w, h);
    const inputs = [modelImage(canvas, "01-target.png")];
    if (reference) {
        putPatternFrame(source, reference);
        inputs.push(modelImage(source, "02-reference.png"));
    }
    const stencil = new Uint8ClampedArray(frame.data.length);
    for (let p = 0, i = 0; p < mask.length; p++, i += 4) stencil.set([mask[p], mask[p], mask[p], 255], i);
    putPatternFrame(source, { ...frame, data: stencil });
    context.fillStyle = "black";
    context.fillRect(0, 0, edge, edge);
    context.drawImage(source, x, y, w, h);
    inputs.push(modelImage(canvas, "selection-mask.png"), modelImage(textureGuide(spec), "texture-scale.png"));
    const maskNumber = reference ? "三" : "二";
    const guideNumber = reference ? "四" : "三";
    const layout = [
        `图${maskNumber}是与图一对齐的编辑选区，白色区域允许编辑，黑色区域保留图一，灰度为过渡边缘。`,
        `图${guideNumber}是目标纹理标尺，用来参考纹理尺寸及颜色。衣片上的纹理方向和褶皱走向沿用图一各处的结构。`,
        `图一输入为 ${edge} × ${edge} 方图，原照区域左上角为 (${x},${y})，宽高 ${w} × ${h}。保持内容位置、灰边和缩放，返回完整方图。`,
        spec.type === "stripe" && scale < 1 ? `换算到图一的输入方图坐标，平整处目标${describePattern(spec, scale)}。输出沿用相对画布的纹理尺寸。` : "",
    ].filter(Boolean).join("\n");
    const task = { ...request.task, prompt: `${prompt}\n${layout}`, signal, aspectRatio: "1:1",
        size: /^\d+x\d+$/i.test(request.task.size) ? "1024x1024" : request.task.size };
    const [result] = await runBananaImage(request.config, task, inputs);
    let url = result;
    if (!result.startsWith("data:")) {
        const reply = await hostFetch(result, { returnBinary: true, timeoutMs: 30000, signal });
        const mime = (reply.contentType || "").split(";")[0];
        if (!reply.ok || !reply.bodyBase64 || !/^image\/(png|jpeg|webp)$/i.test(mime)) throw Error("无法读取模型回图");
        url = `data:${mime};base64,${reply.bodyBase64}`;
    }
    const image = new Image();
    image.src = url;
    await image.decode();
    if (image.naturalWidth !== image.naturalHeight || image.naturalWidth < 256) return null;
    source.width = frame.width;
    source.height = frame.height;
    const output = source.getContext("2d");
    const ratio = image.naturalWidth / edge;
    output.drawImage(image, x * ratio, y * ratio, w * ratio, h * ratio, 0, 0, frame.width, frame.height);
    const candidate = output.getImageData(0, 0, frame.width, frame.height);
    return registeredCandidate(frame, candidate, mask) ? candidate : null;
}

function registeredCandidate(original, candidate, mask) {
    let loss = 0, count = 0;
    for (let p = 0; p < mask.length; p += 11) {
        const i = p * 4;
        if (mask[p] || original.data[i + 3] !== 255) continue;
        count++;
        for (let c = 0; c < 3; c++) loss += Math.abs(original.data[i + c] - candidate.data[i + c]);
    }
    return count >= 30 && loss / (3 * count) <= 12;
}
