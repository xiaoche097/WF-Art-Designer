import { env, InferenceSession, Tensor } from "onnxruntime-web/wasm";
import { buildClothingScope, buildUpperGarmentSample, buildEdgeGarmentEvidence } from "./clothScope.js";

const GARMENT_EDGE = 512;
const PROTECTION_EDGE = 256;
const GARMENT_MODEL = "schp-atr-18-int8-static.onnx";
const PROTECTION_MODEL = "selfie-multiclass-256.onnx";
const WASM = "ort-wasm-simd-threaded";
let sessionPromise;

function loadPackagedBytes(file) {
    return new Promise((resolve, reject) => {
        const script = document.createElement("script");
        const cleanup = () => {
            clearTimeout(timeout);
            script.remove();
        };
        const fail = () => {
            cleanup();
            reject(Error("安装包中的衣物识别资源读取失败"));
        };
        const timeout = setTimeout(fail, 20000);
        script.src = "./cloth-model/" + file + ".packed.js";
        script.onerror = fail;
        script.onload = () => {
            cleanup();
            const encoded = window.__wfClothResource;
            delete window.__wfClothResource;
            try {
                if (Uint8Array.fromBase64) resolve(Uint8Array.fromBase64(encoded));
                else {
                    const data = atob(encoded);
                    const bytes = new Uint8Array(data.length);
                    for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
                    resolve(bytes);
                }
            } catch (error) { reject(error); }
        };
        document.head.appendChild(script);
    });
}

async function loadSessions() {
    const wasm = await loadPackagedBytes(WASM + ".wasm");
    const loader = await loadPackagedBytes(WASM + ".mjs");
    const mjs = URL.createObjectURL(new Blob([loader], { type: "text/javascript" }));
    const binary = URL.createObjectURL(new Blob([wasm], { type: "application/wasm" }));
    env.wasm.numThreads = 1;
    env.wasm.wasmPaths = { mjs, wasm: binary };
    const options = { executionProviders: ["wasm"], graphOptimizationLevel: "all" };
    let garments;
    try {
        garments = await InferenceSession.create(await loadPackagedBytes(GARMENT_MODEL), options);
        const protection = await InferenceSession.create(await loadPackagedBytes(PROTECTION_MODEL), options);
        return { garments, protection };
    } catch (error) {
        if (garments) await garments.release();
        throw error;
    } finally {
        URL.revokeObjectURL(mjs);
        URL.revokeObjectURL(binary);
    }
}

function canvasFromImage({ width, height, pixels }) {
    const source = document.createElement("canvas");
    source.width = width;
    source.height = height;
    const context = source.getContext("2d");
    context.putImageData(new ImageData(pixels, width, height), 0, 0);
    return source;
}

function resizedPixels(source, edge) {
    const input = document.createElement("canvas");
    input.width = input.height = edge;
    const target = input.getContext("2d");
    target.fillStyle = "white";
    target.fillRect(0, 0, edge, edge);
    target.drawImage(source, 0, 0, edge, edge);
    return target.getImageData(0, 0, edge, edge).data;
}

function garmentTensor(source) {
    const rgba = resizedPixels(source, GARMENT_EDGE);
    const plane = GARMENT_EDGE * GARMENT_EDGE;
    const data = new Float32Array(plane * 3);
    const mean = [.406, .456, .485];
    const deviation = [.225, .224, .229];
    for (let channel = 0; channel < 3; channel++) {
        for (let p = 0; p < plane; p++) data[channel * plane + p] = (rgba[p * 4 + 2 - channel] / 255 - mean[channel]) / deviation[channel];
    }
    return new Tensor("float32", data, [1, 3, GARMENT_EDGE, GARMENT_EDGE]);
}

function protectionTensor(source) {
    const rgba = resizedPixels(source, PROTECTION_EDGE);
    const area = PROTECTION_EDGE * PROTECTION_EDGE;
    const data = new Float32Array(area * 3);
    for (let p = 0; p < area; p++) {
        for (let c = 0; c < 3; c++) data[p * 3 + c] = rgba[p * 4 + c] / 255;
    }
    return new Tensor("float32", data, [1, PROTECTION_EDGE, PROTECTION_EDGE, 3]);
}

async function inferClothing(frame) {
    sessionPromise ??= loadSessions().catch(error => {
        sessionPromise = null;
        throw error;
    });
    const { garments, protection } = await sessionPromise;
    const image = canvasFromImage(frame);
    const { logits } = await garments.run({ pixel_values: garmentTensor(image) }, ["logits"]);
    const { Identity: protectedLogits } = await protection.run({ input_29: protectionTensor(image) }, ["Identity"]);
    if (logits.dims.join(",") !== `1,18,${GARMENT_EDGE},${GARMENT_EDGE}` ||
        protectedLogits.dims.join(",") !== `1,${PROTECTION_EDGE},${PROTECTION_EDGE},6`) {
        throw Error("衣物模型输出尺寸不符合预期");
    }
    return { atr: logits.data, selfie: protectedLogits.data };
}

export async function findClothes(frame, limit, hasManualLimit) {
    const { atr, selfie } = await inferClothing(frame);
    return buildClothingScope(frame, limit, atr, selfie, hasManualLimit);
}

/* SCHP-ATR 18 类标签：4 上衣 / 5 半裙 / 6 长裤 / 7 连衣裙 */
const CATEGORY_LABEL = { upper: 4, skirt: 5, pants: 6, dress: 7 };
/* 衣物像素占比低于该值时不做自动判定，交给用户手动选品类 */
const CATEGORY_MIN_SHARE = 0.05;

/**
 * 用安装包内置的分割模型判定底图品类（替代已下线的本机 3212 分类服务）。
 * 返回 { category, shares } 或 null（模型判不出足够衣物时）。
 */
export async function classifyGarment(frame) {
    const { atr } = await inferClothing(frame);
    const plane = GARMENT_EDGE * GARMENT_EDGE;
    const counts = new Uint32Array(18);
    for (let p = 0; p < plane; p++) {
        let best = 0;
        let bestScore = atr[p];
        for (let label = 1; label < 18; label++) {
            const score = atr[label * plane + p];
            if (score > bestScore) { bestScore = score; best = label; }
        }
        counts[best]++;
    }
    const shares = {};
    for (const [name, label] of Object.entries(CATEGORY_LABEL)) shares[name] = counts[label] / plane;
    const upper = shares.upper, skirt = shares.skirt, pants = shares.pants, dress = shares.dress;
    const lower = skirt + pants;
    if (upper + lower + dress < CATEGORY_MIN_SHARE) return null;
    let category;
    if (dress >= Math.max(upper, lower) * 1.05 && dress >= 0.03) category = "裙子";
    else if (upper >= 0.03 && lower >= 0.03 && upper >= lower * 0.6 && lower >= upper * 0.6) category = "套装";
    else if (pants >= skirt * 1.3 && pants >= upper * 0.8) category = "裤子";
    else if (skirt >= pants * 1.2 && skirt >= upper * 0.8) category = "裙子";
    else if (upper >= Math.max(lower, dress)) category = "上衣";
    else if (lower >= Math.max(upper, dress)) category = pants >= skirt ? "裤子" : "裙子";
    else category = "上衣";
    return { category, shares };
}

export async function findUpperGarmentSample(frame) {
    const { atr, selfie } = await inferClothing(frame);
    return buildUpperGarmentSample(frame, atr, selfie);
}

export async function findEdgeGarmentEvidence(frame) {
    const { atr, selfie } = await inferClothing(frame);
    return buildEdgeGarmentEvidence(frame, atr, selfie);
}
