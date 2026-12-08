import { hostFetch } from "../bridge/hostNetwork.js";
import { waitBanana } from "./bananaRetry.js";
import { imageBackgroundOptions } from "./imageBackground.js";

export const LIBTV = "libtv";
export const LIBTV_REFERENCE_LIMIT = 6;
export const LIBTV_BASE_URL = "http://172.21.16.140:3230";

const FIXED_1K = new Set([
    "mj-v8.1", "mj-v7", "nebula-2.1", "image-editor-pro", "qwen-edit", "kling-multi-shot",
    "flux-2-flex", "flux-1", "qwen", "z-image", "lib-image-2.5-s", "lib-image-2.5-f",
    "lib-image-2.6-a", "lib-image-2.6-s", "flux-2-pro",
]);
const VERIFIED_AUTO_2K = new Set(["nebula-core", "kling-image-4.0"]);
const PREFERRED_QUALITY = { "0.5K": "medium", "1K": "high", "2K": "xhigh", "4K": "max" };
const POLL_MS = 1200;
const MAX_JOB_MS = 300000;

function catalogOptions(model, aliases) {
    const params = model.params;
    for (const alias of aliases) {
        const key = alias.toLowerCase();
        const param = Array.isArray(params)
            ? params.find(item => [item?.key, item?.name, item?.id].some(value => String(value).toLowerCase() === key))
            : params?.[alias];
        const spec = param ?? model[alias];
        const options = Array.isArray(spec) ? spec : spec?.options ?? spec?.values ?? spec?.enum;
        if (!Array.isArray(options)) continue;
        return [...new Set(options.map(value => String(value?.value ?? value?.id ?? value ?? "").trim()).filter(Boolean))];
    }
    return [];
}

function modelOptions(model, id) {
    const ratios = catalogOptions(model, ["aspectRatio", "aspect_ratio", "aspectRatios", "ratios"])
        .filter(value => /^[1-9]\d*:[1-9]\d*$/.test(value));
    const advertised = catalogOptions(model, ["resolution", "resolutions", "imageSize"]);
    const backgrounds = catalogOptions(model, ["background", "backgrounds"]).map(value => value.toLowerCase());
    const outputFormats = catalogOptions(model, ["output_format", "outputFormat", "outputFormats"]).map(value => value.toLowerCase());
    const advertisedBackground = backgrounds.length ? { backgrounds, outputFormats } : {};
    const resolutionValues = Object.fromEntries(advertised.map(value =>
        [/^\d+(?:\.\d+)?k$/i.test(value) ? value.toUpperCase() : value, value]));
    if (FIXED_1K.has(id)) {
        const value = resolutionValues["1K"] ?? resolutionValues.high ?? resolutionValues.auto ?? "";
        return { ...advertisedBackground, sizes: ["1K"], ratios, resolutionValues: { "1K": value } };
    }
    if (VERIFIED_AUTO_2K.has(id) && advertised.every(value => value === "auto")) {
        resolutionValues["2K"] = "2K";
    }
    return { ...advertisedBackground, sizes: Object.keys(resolutionValues), ratios, resolutionValues };
}

async function request(config, route, { body, signal, timeoutMs = 15000 } = {}) {
    let response;
    try {
        response = await hostFetch(config.baseUrl + route, {
            method: body ? "POST" : "GET",
            headers: { "Content-Type": "application/json", "x-site-key": config.apiKey },
            body: body ? JSON.stringify(body) : undefined,
            redirect: "error", signal, timeoutMs, hostTimeoutBufferMs: 0,
        });
    } catch (error) {
        if (signal?.aborted) throw error;
        const detail = String(error?.message || "").split(config.apiKey).join("[已隐藏]");
        throw Error(detail ? `连接 libtv 失败：${detail}` : "连接 libtv 失败，请检查内网连接");
    }
    let json;
    try { json = JSON.parse(response.body); } catch {}
    if ([401, 403].includes(response.status)) throw Error("libtv 访问口令无效或无权访问");
    if (!response.ok || json?.ok === false) {
        const reason = typeof json?.error === "string" ? json.error.split(config.apiKey).join("[已隐藏]") : "";
        throw Error(reason || `libtv 请求失败（HTTP ${response.status || 0}）`);
    }
    if (!json || typeof json !== "object") throw Error("libtv 返回的数据格式无效");
    return json;
}

export async function fetchLibTvModels(config, signal) {
    const start = Date.now();
    const { models: catalog } = await request(config, "/api/models", { signal, timeoutMs: 30000 });
    if (!Array.isArray(catalog)) throw Error("libtv 未返回模型列表");
    const entries = catalog.flatMap(model => {
        const id = typeof model?.id === "string" ? model.id.trim() : "";
        const kind = String(model?.type ?? model?.category ?? model?.mediaType ?? "");
        if (!id || model.enabled === false || /^(?:video|audio|text|chat)$/i.test(kind)) return [];
        return [{ id, label: typeof model.name === "string" && model.name.trim() ? model.name.trim() : id,
            options: modelOptions(model, id) }];
    });
    const byModel = Object.fromEntries(entries.map(({ id, options }) => [id, options]));
    return { models: Object.keys(byModel), byModel, modelNames: Object.fromEntries(entries.map(({ id, label }) => [id, label])),
        excludedModels: [], endpointLabel: config.endpointLabel, latencyMs: Date.now() - start };
}

function nearestRatio(requested, ratios) {
    if (!requested || requested === "auto") return undefined;
    const value = ratio => { const [x, y] = ratio.split(":").map(Number); return x / y; };
    const target = value(requested);
    if (!/^[1-9]\d*:[1-9]\d*$/.test(requested) || !Number.isFinite(target)) throw Error("libtv 图片比例无效");
    if (!ratios.length || ratios.includes(requested)) return requested;
    return ratios.reduce((best, ratio) =>
        Math.abs(Math.log(value(ratio) / target)) < Math.abs(Math.log(value(best) / target)) ? ratio : best);
}

function resolutionFor(requested, options) {
    if (!requested || requested === "auto") return undefined;
    const { resolutionValues, sizes } = options;
    if (Object.hasOwn(resolutionValues, requested)) return resolutionValues[requested] || undefined;
    const match = /^(\d+(?:\.\d+)?)K$/i.exec(requested);
    if (match) {
        const tiers = sizes.filter(size => /^\d+(?:\.\d+)?K$/i.test(size))
            .sort((a, b) => parseFloat(a) - parseFloat(b));
        const tier = tiers.find(size => parseFloat(size) >= Number(match[1]));
        if (tier) return resolutionValues[tier] || undefined;
        const quality = PREFERRED_QUALITY[requested.toUpperCase()];
        if (quality && Object.hasOwn(resolutionValues, quality)) return resolutionValues[quality];
    }
    throw Error(`libtv 当前模型不支持 ${requested}，请重新拉取模型并选择可用档位`);
}

export async function runLibTvImage(config, task, images) {
    const { signal, model, background } = task;
    if (images.length > LIBTV_REFERENCE_LIMIT) throw Error(`libtv 一次最多接收 ${LIBTV_REFERENCE_LIMIT} 张参考图`);
    const options = task.libtvOptions ?? (await fetchLibTvModels(config, signal)).byModel[model];
    if (!options?.resolutionValues) throw Error("libtv 模型未在当前目录中找到，请重新拉取模型");
    const enforceBackground = background && background !== "auto";
    if (enforceBackground && !imageBackgroundOptions(LIBTV, model, options.backgrounds).includes(background)) {
        throw Error("libtv 的当前模型未开放所选背景模式");
    }
    const aspectRatio = nearestRatio(task.aspectRatio, options.ratios);
    const resolution = resolutionFor(task.size, options);
    const { id } = await request(config, "/api/gen", {
        signal, timeoutMs: 30000,
        body: {
            prompt: task.prompt, modelId: model, batchSize: 1, aspectRatio, resolution,
            ...(enforceBackground ? { background } : {}),
            ...(background === "transparent" && options.outputFormats?.includes("png") ? { output_format: "png" } : {}),
            inputs: images.map((image, index) => image.filename || image.fileName ||
                `reference-${index + 1}.${image.mimeType === "image/jpeg" ? "jpg" : image.mimeType === "image/webp" ? "webp" : "png"}`),
            images: images.map(image => `data:${image.mimeType || "image/png"};base64,${image.base64}`),
        },
    });
    if (typeof id !== "string" || !id.trim()) throw Error("libtv 未返回任务 ID");
    const deadline = Date.now() + Math.min(task.timeoutMs || MAX_JOB_MS, MAX_JOB_MS);
    while (Date.now() < deadline) {
        await waitBanana(Math.min(POLL_MS, deadline - Date.now()), signal);
        task.onPoll?.();
        let remaining = deadline - Date.now();
        if (remaining <= 0) break;
        const jobs = await request(config, "/api/jobs", { signal, timeoutMs: Math.min(15000, remaining) });
        if (!Array.isArray(jobs.items)) throw Error("libtv 未返回有效任务列表");
        if (jobs.items.some(job => job.id === id)) continue;
        remaining = deadline - Date.now();
        if (remaining <= 0) break;
        const result = await request(config, `/api/gen?id=${encodeURIComponent(id)}`, {
            signal, timeoutMs: Math.min(15000, remaining),
        });
        if (result.status !== "done") {
            const detail = String(result.error || result.warning || result.status || "").split(config.apiKey).join("[已隐藏]");
            throw Error(detail || "libtv 生成失败");
        }
        return (Array.isArray(result.images) ? result.images : []).flatMap(image => {
            if (typeof image?.url !== "string" || !image.url.trim()) return [];
            try {
                const url = new URL(image.url, config.baseUrl + "/");
                return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? [url.href] : [];
            } catch { return []; }
        });
    }
    throw Error(`libtv 任务 ${id} 等待超时，已停止查询`);
}
