import { Jimp } from "jimp";
import { hostFetch } from "../bridge/hostNetwork.js";
import { isNanoBanana3 } from "./nanoBanana3.js";

export const BACKGROUND_LABELS = Object.freeze({
    auto: "自动背景",
    opaque: "保留背景",
    transparent: "透明背景",
});

const modelName = model => String(model || "").toLowerCase().split("/").at(-1);
const seedream55 = /^(?:doubao[-_])?seedream[-_]5[.-]5(?:[-_]\d+)?$/;
const seedream50 = /^(?:doubao[-_])?seedream[-_]5[.-]0[-_](?:pro|flash)(?:[-_]\d+)?$/;
const gptImage = /^(?:gpt-image-(?:1(?:\.5|-mini)?|2(?:\.\d+-(?:sunburst|flare))?)(?:-\d{4}-\d{2}-\d{2})?|chatgpt-image-latest)$/;

export function imageBackgroundOptions(protocol, model, advertised) {
    const name = modelName(model);
    const nativeBackground = (protocol === "gemini" || protocol === "openai") && isNanoBanana3(model);
    if (!nativeBackground && protocol !== "openai" && protocol !== "libtv") return [];
    if (Array.isArray(advertised)) {
        return ["auto", ...["opaque", "transparent"].filter(mode => advertised.includes(mode))];
    }
    if (nativeBackground || protocol === "openai" && (gptImage.test(name) || seedream55.test(name) || seedream50.test(name))) {
        return Object.keys(BACKGROUND_LABELS);
    }
    return [];
}

export function seedreamNeedsAlphaInput(model) {
    return seedream50.test(modelName(model));
}

export function backgroundPrompt(prompt, mode, hasReference) {
    if (mode !== "opaque" || !hasReference) return prompt;
    return prompt + "\n\n背景要求：保留主参考图的原有背景、颜色、光照和构图。";
}

const pngHeader = [137, 80, 78, 71, 13, 10, 26, 10];
const isPng = bytes => bytes.length >= 26 && pngHeader.every((byte, i) => bytes[i] === byte);
const decodeBase64 = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
const finishedError = message => Object.assign(Error(message), { retryable: false });

export async function validateBinaryMask(base, mask) {
    let source, bitmap;
    try {
        const data = decodeBase64(mask.base64);
        if (!isPng(data)) throw Error();
        [source, { bitmap }] = await Promise.all([Jimp.fromBuffer(decodeBase64(base.base64).buffer), Jimp.fromBuffer(data.buffer)]);
    } catch {
        throw finishedError("无法读取底图或 PNG 蒙版");
    }
    if (bitmap.width !== source.bitmap.width || bitmap.height !== source.bitmap.height) {
        throw finishedError(`蒙版需与底图同尺寸（${source.bitmap.width} × ${source.bitmap.height}）`);
    }
    let editable = false;
    for (let i = 0; i < bitmap.data.length; i += 4) {
        const [r, g, b, alpha] = bitmap.data.subarray(i, i + 4);
        if (alpha !== 255 || (r !== 0 && r !== 255) || g !== r || b !== r) {
            throw finishedError("蒙版只接受纯黑、纯白像素，且必须完全不透明");
        }
        if (source.bitmap.data[i + 3] !== 255) throw finishedError("蒙版编辑需要完全不透明的底图");
        editable ||= r === 255;
    }
    if (!editable) throw finishedError("请在蒙版上用纯白标出至少一处编辑区域");
}

async function transparentPixels(png) {
    if (!isPng(png)) return false;
    const image = await Jimp.fromBuffer(png.buffer);
    for (let p = 3; p < image.bitmap.data.length; p += 4) {
        if (image.bitmap.data[p] < 255) return true;
    }
    return false;
}

export async function validateSeedreamBackgroundInput(model, background, images) {
    if (background !== "transparent" || !seedreamNeedsAlphaInput(model)) return;
    let valid = false;
    try {
        valid = images.length === 1 && images[0].mimeType === "image/png" &&
            await transparentPixels(decodeBase64(images[0].base64));
    } catch {}
    if (!valid) throw finishedError("Seedream 5.0 Pro / Flash 的透明模式需要一张带透明区域的 PNG，请隐藏底图并重新捕获，其他参考图请先移除");
}

export async function verifyTransparentImages(urls, signal) {
    const verified = [];
    for (const url of urls) {
        let base64;
        try {
            if (url.startsWith("data:")) {
                base64 = /^data:image\/[^;,]+;base64,(.+)$/s.exec(url)?.[1];
            } else {
                const fetched = await hostFetch(url, { returnBinary: true, timeoutMs: 60000, signal });
                if (!fetched.ok) throw Error();
                base64 = fetched.bodyBase64;
            }
            if (!base64 || !(await transparentPixels(decodeBase64(base64)))) {
                throw finishedError("供应商回图没有实际透明区域，请确认当前线路支持输出透明 PNG");
            }
        } catch (error) {
            if (signal?.aborted || error?.retryable === false) throw error;
            throw finishedError("已收到生成结果，但无法校验其透明 PNG，请检查供应商回图或网络连接");
        }
        verified.push(`data:image/png;base64,${base64}`);
    }
    return verified;
}
