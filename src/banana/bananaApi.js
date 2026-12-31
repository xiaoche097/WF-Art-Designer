import { hostFetch, hostFetchFormDataMultiFiles } from "../bridge/hostNetwork.js";
import { openAiImageSizeFields, readModelImageOptions } from "./imageModelOptions.js";
import { imageModelKind } from "./imageModelFilter.js";
import { bananaCancelled, retryBananaOperation, waitBanana } from "./bananaRetry.js";
import { LIBTV, fetchLibTvModels, runLibTvImage } from "./libtvApi.js";
import { backgroundPrompt, imageBackgroundOptions, validateBinaryMask, validateSeedreamBackgroundInput, verifyTransparentImages } from "./imageBackground.js";
import { layerOutputs, readLayerBundle } from "./layerBundle.js";
import { isLayerPrompt, geminiSearchTools, isNanoBanana3, NANO_BANANA_3_ID, nanoBanana3Payload } from "./nanoBanana3.js";

export const GEMINI_IMAGES = "gemini";
export const OPENAI_IMAGES = "openai";

function needsNanoBanana3NativeApi(task) {
    return isNanoBanana3(task.model) && (
        task.imageTool && task.imageTool !== "generate" ||
        task.googleSearch === "web" || task.googleSearch === "images"
    );
}

function geminiCompanionConfig(config) {
    const baseUrl = new URL(config.baseUrl);
    baseUrl.pathname = baseUrl.pathname.replace(/\/v\d+(?:(?:beta|alpha)\d*)?$/i, "/v1beta");
    return { ...config, baseUrl: baseUrl.href, protocol: GEMINI_IMAGES };
}

export function isLocalTextGateway(config) {
    if (config?.protocol !== OPENAI_IMAGES || !config?.textGateway) return false;
    try { return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(config.baseUrl).hostname); }
    catch { return false; }
}

/* 本机中转（织影中转 8791）自己持有登录态，插件侧不需要 API Key */
function isLocalHostAddress(value) {
    try { return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(String(value || "")).hostname); }
    catch { return false; }
}

export function resolveBananaRunConfig(config) {
    let url;
    try {
        const address = String(config?.baseUrl || "").trim();
        if (!address) throw new Error();
        url = new URL(address);
        if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error();
    } catch {
        throw new Error("请填写有效的 HTTP 或 HTTPS API Base URL");
    }

    const apiKey = String(config?.apiKey || "").trim();
    if (!apiKey && !isLocalTextGateway(config) && !isLocalHostAddress(url.href)) throw new Error(config.protocol === LIBTV ? "请先填写 libtv 访问口令" : "请先在账户管理中填写 API Key");
    if (config.protocol === LIBTV) {
        if (url.pathname !== "/") throw new Error("libtv Base URL 只填写主机和端口");
        return { ...config, baseUrl: url.origin, apiKey, protocol: LIBTV, endpointLabel: url.host };
    }
    const protocol = config.protocol === OPENAI_IMAGES ? OPENAI_IMAGES : GEMINI_IMAGES;
    const version = protocol === OPENAI_IMAGES ? "/v1" : "/v1beta";
    let baseUrl = url.href.replace(/\/+$/, "");
    if (!/\/v\d+(?:(?:beta|alpha)\d*)?$/i.test(url.pathname.replace(/\/+$/, ""))) baseUrl += version;
    return { ...config, baseUrl, apiKey, protocol, endpointLabel: url.host };
}

function headers({ baseUrl, apiKey, protocol }) {
    const requestHeaders = { "Content-Type": "application/json" };
    if (protocol === GEMINI_IMAGES && new URL(baseUrl).hostname === "generativelanguage.googleapis.com") {
        requestHeaders["x-goog-api-key"] = apiKey;
    } else if (apiKey) {
        requestHeaders.Authorization = `Bearer ${apiKey}`;
    }
    return requestHeaders;
}

function bananaResponseError(response, payload, apiKey, { polling = false } = {}) {
    const issue = payload?.error || payload;
    const status = Number(response?.status || 0);
    const code = String(issue?.code ?? issue?.status ?? issue?.type ?? "");
    const detail = issue?.message || (typeof issue === "string" ? payload.message || issue : "") || response?.statusText || "";
    const clean = apiKey ? String(detail).replaceAll(apiKey, "[已隐藏]") : String(detail);
    const credentials = [401, 403].includes(status) || /^(?:401|403|authentication_error|invalid_token|permission_denied)$/i.test(code) ||
        /(?:api[ _-]?key|access[ _-]?token).{0,30}(?:invalid|incorrect|expired|missing|revoked)|(?:invalid|incorrect|expired|missing|revoked).{0,30}(?:api[ _-]?key|access[ _-]?token)|unauthenticated|unauthorized|密钥.{0,12}(?:无效|错误|过期|缺失)|(?:无效|错误|过期).{0,12}(?:密钥|API\s*Key)/i.test(`${code} ${clean}`);
    const transport = [0, 408, 504].includes(status);
    const problem = `${code} ${clean}`;
    const permanent = [402, 404, 405, 413, 415, 422].includes(status) ||
        /insufficient[_ -]?(?:quota|balance|credits)|payment[_ -]?required|billing[_ -]?(?:limit|hard)|content[_ -]?(?:policy|filter|violation)|moderation[_ -]?blocked|\b(?:safety|violation|recitation|cancelled|canceled)\b|余额不足|欠费|内容违规|安全过滤/i.test(problem);
    const temporary = /\bbusy\b|overload|rate[_ -]?limit|temporar|capacity|稍后|繁忙|限流/i.test(problem);
    return Object.assign(new Error(clean || `供应商请求失败（HTTP ${status}）`), {
        status, retryable: !credentials && !permanent && (polling || !transport) && (status !== 400 || temporary),
    });
}

function responseJson(response, apiKey, { polling = false } = {}) {
    if (response.ok && response.bodyBase64) return { data: [{ b64_json: response.bodyBase64 }] };
    let json;
    try { json = JSON.parse(response?.body || ""); }
    catch { json = null; }
    const businessStatus = Number(json?.code);
    if (polling && response?.ok && terminalTaskFailure.test(imageTask(json).status)) return json;
    if (!response?.ok || json?.error || json?.success === false || businessStatus >= 400 && businessStatus < 600) {
        const status = response?.ok && businessStatus >= 400 && businessStatus < 600 ? businessStatus : response?.status;
        throw bananaResponseError({ ...response, status }, json, apiKey, { polling });
    }
    if (!json) throw new Error("供应商未返回有效的 JSON");
    return json;
}

async function bananaNetwork(request, signal, { polling = false } = {}) {
    if (signal?.aborted) throw bananaCancelled();
    try {
        return await request();
    } catch (error) {
        if (signal?.aborted) throw bananaCancelled();
        throw Object.assign(new Error(error?.message || "网络请求失败"), { retryable: polling });
    }
}

export async function fetchBananaModels(config) {
    const checked = resolveBananaRunConfig(config);
    if (checked.protocol === LIBTV) return fetchLibTvModels(checked);
    const { baseUrl, apiKey, protocol } = checked;
    const start = Date.now();
    const response = await hostFetch(`${baseUrl}/models`, { headers: headers(checked), timeoutMs: 15000 });
    const json = responseJson(response, apiKey);
    const list = protocol === OPENAI_IMAGES ? json.data : json.models;
    if (!Array.isArray(list)) throw new Error("供应商未返回模型列表，可在账户管理中手动填写模型 ID");
    const excluded = new Set();
    const byModel = Object.fromEntries(list.flatMap(item => {
        const id = String(typeof item === "string" ? item : item?.id || item?.name || "").replace(/^models\//, "").trim();
        if (!id) return [];
        const kind = imageModelKind(id, item);
        if (kind === "image") return [[id, readModelImageOptions(item, id, protocol)]];
        if (kind === "non-image") excluded.add(id);
        return [];
    }));
    const models = Object.keys(byModel);
    const excludedModels = [...excluded].filter(id => !Object.hasOwn(byModel, id));
    const modelNames = Object.fromEntries(models.filter(isNanoBanana3).map(id => [id, NANO_BANANA_3_ID]));
    return { models, byModel, modelNames, excludedModels, endpointLabel: checked.endpointLabel, latencyMs: Date.now() - start };
}

function dataImage(base64, mimeType = "image/png") {
    return `data:${mimeType};base64,${base64}`;
}

function geminiResults(json) {
    return (json.candidates || []).flatMap((candidate) =>
        (candidate.content?.parts || []).flatMap((part) => {
            if (part.thought) return [];
            const image = part.inlineData || part.inline_data;
            return image?.data ? [dataImage(image.data, image.mimeType || image.mime_type)] : [];
        })
    );
}

function openAiResults(json) {
    const data = Array.isArray(json?.data) ? json.data : [];
    return data.flatMap(item => {
        if (item?.b64_json) return [dataImage(item.b64_json)];
        return /^https?:\/\//i.test(item?.url || "") ? [item.url] : [];
    });
}

const pendingTask = /^(?:submitted|pending|queued|processing|in_progress|running|accepted)$/;
const terminalTaskFailure = /^(?:fail|failed|error|cancelled|canceled|expired|rejected|violation|blocked)$/;

function imageTask(json) {
    const data = Array.isArray(json?.data) ? json.data[0] : json?.data;
    const item = data && typeof data === "object" ? { ...json, ...data } : json;
    const status = String(item?.status || item?.state || "").toLowerCase();
    const id = item?.task_id ?? item?.taskId ??
        (pendingTask.test(status) ? item?.id : null);
    return { item, status, id: id == null ? "" : String(id), path: item?.poll_url ?? item?.status_url };
}

function bananaResultImages(json, readImages) {
    const { item } = imageTask(json);
    const direct = readImages(json);
    if (direct.length) return direct;
    if (readImages === geminiResults && Array.isArray(json?.data)) return openAiResults(json);
    const result = item?.result;
    const nested = readImages(result || {});
    if (nested.length) return nested;
    const listed = openAiResults({ data: item?.results || result?.results });
    if (listed.length) return listed;
    const url = item?.zip_url ?? result?.zip_url ?? item?.image_url ?? result?.url ?? result?.image_url;
    return /^https?:\/\//i.test(url || "") ? [url] : [];
}

async function collectBananaImages(json, readImages, config, task, httpStatus) {
    const layered = isLayerPrompt(task);
    const outputs = payload => {
        const images = bananaResultImages(payload, readImages);
        return layered ? layerOutputs(payload, images) : images;
    };
    const immediate = outputs(json);
    const initial = imageTask(json);
    const waiting = layered && (initial.id || initial.path) && (httpStatus === 202 || pendingTask.test(initial.status));
    if (immediate.length && !waiting) return immediate;
    if (!initial.id && !initial.path) {
        if (httpStatus === 202 || pendingTask.test(initial.status)) {
            throw Object.assign(new Error("供应商已接收任务，但没有返回任务 ID 或查询地址"), { retryable: false });
        }
        return [];
    }

    const { signal, timeoutMs } = task;
    const base = new URL(config.baseUrl + "/");
    const taskId = encodeURIComponent(initial.id);
    const routes = initial.path ? [initial.path]
        : [`images/tasks/${taskId}`, `tasks/${taskId}`];
    let route;
    while (true) {
        task.onPoll?.();
        await waitBanana(3000, signal);
        const candidates = route ? [route] : routes;
        let polled;
        for (const path of candidates) {
            let url;
            try { url = new URL(path, base); } catch (_) {}
            if (!url || url.origin !== base.origin || url.username || url.password) {
                throw Object.assign(new Error("供应商返回了不受支持的任务查询地址"), { retryable: false });
            }
            polled = await retryBananaOperation(async () => {
                const response = await bananaNetwork(
                    () => hostFetch(url.href, { headers: headers(config), timeoutMs, signal, hostTimeoutBufferMs: 0 }), signal, { polling: true });
                if ([404, 405].includes(response.status) && !route) return null;
                return responseJson(response, config.apiKey, { polling: true });
            }, { signal, onRetry: task.onPollRetry });
            if (polled) { route = path; break; }
        }
        if (!polled) throw Object.assign(new Error(`供应商已接收任务 ${initial.id}，但未提供可用的查询接口`), { retryable: false });
        const { item, status } = imageTask(polled);
        const images = outputs(polled);
        if (images.length && !(layered && (pendingTask.test(status) || terminalTaskFailure.test(status)))) return images;
        if (terminalTaskFailure.test(status)) {
            const failure = bananaResponseError({ status: Number(item?.http_status) || 200 }, item, config.apiKey);
            if (/^(?:cancelled|canceled|expired|rejected|violation|blocked)$/.test(status)) failure.retryable = false;
            throw failure;
        }
        if (layered && /^(?:success|succeeded|completed|done)$/.test(status)) {
            throw Object.assign(Error("分层任务已结束，但没有可下载的图层或 ZIP"), { retryable: false });
        }
    }
}

function missingInputMedia(response) {
    if (response.status === 202 || !/inputMedia/i.test(response.body)) return false;
    let payload;
    try { payload = JSON.parse(response.body); }
    catch { return !response.ok && /请提交\s*inputMedia|inputMedia.{0,24}required/i.test(response.body); }
    if (response.ok && !payload?.error && payload?.success !== false && !(Number(payload?.code) >= 400)) return false;
    const { id, path, status } = imageTask(payload);
    if (id || path || pendingTask.test(status)) return false;
    const problem = [payload?.message, payload?.error?.message, payload?.error, payload?.detail, payload?.code].join(" ");
    return /inputMedia/i.test(problem) &&
        /INVALID_GEMINI_IMAGE_PARAMS|请提交\s*inputMedia|inputMedia.{0,24}required/i.test(problem);
}

// Only replay an explicitly rejected edit. Never resubmit an accepted job or a poll.
async function submitImageEdit(task, images, send) {
    const response = await bananaNetwork(() => send(), task.signal);
    if (!images.length || !isNanoBanana3(task.model) || !missingInputMedia(response)) return response;
    const media = images.map(image => dataImage(image.base64, image.mimeType || "image/png"));
    const retry = await bananaNetwork(() => send(media), task.signal);
    if (missingInputMedia(retry)) {
        throw Object.assign(Error("已补传参考图，但中转线路仍拒绝图片参数。请检查线路的 inputMedia 转换。"), { retryable: false });
    }
    return retry;
}

async function runGemini(config, task, images, companion = false) {
    const parts = [
        { text: task.prompt },
        ...images.map((image) => ({ inlineData: { mimeType: image.mimeType || "image/png", data: image.base64 } })),
    ];
    const imageConfig = {
        ...(task.size ? { imageSize: task.size } : {}),
        ...(task.aspectRatio ? { aspectRatio: task.aspectRatio } : {}),
    };
    const nano3 = isNanoBanana3(task.model);
    const body = nano3 ? nanoBanana3Payload(task, images, task.modelImageOptions ?? readModelImageOptions(null, task.model, GEMINI_IMAGES)) : {
        contents: [{ role: "user", parts }],
        ...(task.googleSearch && geminiSearchTools(task.googleSearch) ? { tools: geminiSearchTools(task.googleSearch) } : {}),
        generationConfig: { responseModalities: ["TEXT", "IMAGE"], ...(Object.keys(imageConfig).length ? { imageConfig } : {}) },
    };
    if (nano3 && task.imageTool === "mask") await validateBinaryMask(images[0], task.mask);
    const stream = nano3 && body.generationConfig.imageConfig?.imageSize === "8K" &&
        new URL(config.baseUrl).hostname === "generativelanguage.googleapis.com";
    const method = stream ? "streamGenerateContent?alt=sse" : "generateContent";
    const inputs = nano3 && task.imageTool === "mask" ? [...images, task.mask] : images;
    const response = await submitImageEdit(task, inputs, inputMedia => hostFetch(`${config.baseUrl}/models/${encodeURIComponent(task.model)}:${method}`, {
        method: "POST",
        headers: headers(config),
        body: JSON.stringify({ ...body, inputMedia }),
        timeoutMs: task.timeoutMs,
        hostTimeoutBufferMs: 0,
        signal: task.signal,
        ...(companion ? { redirect: "error" } : {}),
    }));
    if (companion && ([404, 405, 501].includes(response.status) ||
        response.ok && !stream && !String(response.body).trimStart().startsWith("{"))) {
        throw Object.assign(Error("当前供应商未开放此模型的 Gemini 图片接口，请在账户管理中配置支持该功能的 Gemini 线路"), { retryable: false });
    }
    const json = stream && response.ok && /^data:/m.test(response.body)
        ? { candidates: response.body.split(/\r?\n/).filter(line => line.startsWith("data:")).flatMap(line => {
            const event = JSON.parse(line.slice(5));
            if (event.error) throw bananaResponseError(response, event, config.apiKey);
            return event.candidates || [];
        }) }
        : responseJson(response, config.apiKey);
    const block = json.promptFeedback?.blockReason ||
        json.candidates?.find(candidate => /^(?:SAFETY|IMAGE_SAFETY|PROHIBITED_CONTENT|RECITATION|BLOCKLIST)$/i.test(candidate.finishReason))?.finishReason;
    if (block && !geminiResults(json).length) {
        throw Object.assign(new Error("供应商内容审核拦截，请调整提示词或参考图"), { retryable: false });
    }
    return collectBananaImages(json, geminiResults, config, task, response.status);
}

async function runOpenAi(config, task, images) {
    const { baseUrl, apiKey } = config;
    /* 生成数量走 n：同一任务（织影侧一个 batchSize 任务）出多张，而不是拆成多个任务 */
    const batchCount = Math.max(1, Math.min(8, Math.round(Number(task.batchCount) || 1)));
    const fields = {
        model: task.model, prompt: task.prompt, ...(isLayerPrompt(task) ? {} : { n: batchCount }), ...openAiImageSizeFields(task),
        ...(isNanoBanana3(task.model) && ["MINIMAL", "HIGH"].includes(task.thinkingLevel) ?
            { thinking_level: task.thinkingLevel.toLowerCase() } : {}),
        ...(task.background && task.background !== "auto" ? { background: task.background } : {}),
        ...(task.background === "transparent" ? { output_format: "png" } : {}),
    };
    const options = { timeoutMs: task.timeoutMs, hostTimeoutBufferMs: 0, signal: task.signal };
    const response = await submitImageEdit(task, images, inputMedia => images.length
        ? hostFetchFormDataMultiFiles(
            `${baseUrl}/images/edits`,
            inputMedia ? { ...fields, inputMedia: JSON.stringify(inputMedia) } : fields,
            images.map((image) => ({ ...image, field: inputMedia && images.length === 1 ? "image" : "image[]" })),
            headers(config),
            options,
        )
        : hostFetch(`${baseUrl}/images/generations`, {
            method: "POST",
            headers: headers(config),
            body: JSON.stringify(fields),
            ...options,
        }));
    return collectBananaImages(responseJson(response, apiKey), openAiResults, config, task, response.status);
}

export async function runBananaImage(config, task, imageOrImages) {
    const checked = resolveBananaRunConfig(config);
    const normalizedTask = { ...task, prompt: String(task.prompt || "").trim() };
    if (checked.protocol !== LIBTV && isNanoBanana3(task.model)) normalizedTask.model = NANO_BANANA_3_ID;
    if (bananaNeedsPrompt(checked.protocol, normalizedTask) && !normalizedTask.prompt) throw new Error("请填写提示词");
    if (!normalizedTask.model) throw new Error("请在账户管理中填写或选择模型");
    const inputs = (Array.isArray(imageOrImages) ? imageOrImages : [imageOrImages]).filter(Boolean);
    const images = inputs.filter(image => image.base64);
    if (isNanoBanana3(normalizedTask.model) && images.length !== inputs.length) {
        throw Object.assign(Error("参考图数据为空，请重新捕获图片"), { retryable: false });
    }
    const layered = isLayerPrompt(normalizedTask);
    if (layered) {
        if (!images.length) throw Object.assign(Error("分层 SVG 需要先捕获图像"), { retryable: false });
        normalizedTask.background = "auto";
    }
    const companion = checked.protocol === OPENAI_IMAGES && needsNanoBanana3NativeApi(task);
    const nativeTool = (checked.protocol === GEMINI_IMAGES || companion) && isNanoBanana3(task.model) ? task.imageTool : null;
    const background = nativeTool === "cutout" ? "transparent"
        : nativeTool && nativeTool !== "generate" ? "auto" : normalizedTask.background;
    if (background && background !== "auto") {
        if (checked.protocol !== LIBTV && nativeTool !== "cutout" && !imageBackgroundOptions(checked.protocol, task.model, task.backgrounds).includes(background)) {
            throw Object.assign(Error("当前模型或线路不支持所选背景模式"), { retryable: false });
        }
        await validateSeedreamBackgroundInput(task.model, background, images);
        normalizedTask.prompt = backgroundPrompt(normalizedTask.prompt, background, images.length > 0);
    }
    let result;
    if (checked.protocol === LIBTV) {
        try { result = await runLibTvImage(checked, normalizedTask, images); }
        catch (error) { error.retryable = false; throw error; }
    } else {
        result = companion ? await runGemini(geminiCompanionConfig(checked), normalizedTask, images, true)
            : checked.protocol === OPENAI_IMAGES ? await runOpenAi(checked, normalizedTask, images)
            : await runGemini(checked, normalizedTask, images);
    }
    if (!result.length) {
        const error = new Error("供应商未返回图片，请确认使用支持图片输出的模型");
        if (background === "transparent" || companion) error.retryable = false;
        throw error;
    }
    if (layered) return readLayerBundle(result, task.signal, { allowSingle: true });
    if (nativeTool === "svg" && !result.some(url => url.startsWith("data:image/svg+xml;base64,"))) {
        throw Object.assign(Error("供应商未返回可编辑的 SVG 文件"), { retryable: false });
    }
    if (nativeTool === "layers" && (result.length < 3 || !result.every(url => url.startsWith("data:image/png;base64,")))) {
        throw Object.assign(Error("供应商返回的独立 PNG 图层不足三张"), { retryable: false });
    }
    return background === "transparent" ? verifyTransparentImages(result, task.signal) : result;
}

function bananaNeedsPrompt(protocol, task) {
    return protocol === LIBTV || !isNanoBanana3(task.model) ||
        !task.imageTool || task.imageTool === "generate" || task.imageTool === "mask";
}

export async function runBananaImageUntilComplete(config, task, images, { onRetry, wait } = {}) {
    const checked = resolveBananaRunConfig(config);
    if (bananaNeedsPrompt(checked.protocol, task) && !String(task.prompt || "").trim()) throw new Error("请填写提示词");
    if (!task.model) throw new Error("请在账户管理中填写或选择模型");
    // A failed or interrupted reply does not establish that libtv rejected the submission.
    if (checked.protocol === LIBTV) return runBananaImage(checked, task, images);
    return retryBananaOperation(() => runBananaImage(checked, task, images), { signal: task.signal, onRetry, wait });
}

function textEndpoint(config, endpoint) {
    if (config.textGateway && config.baseUrl === "http://127.0.0.1:3425/v1" &&
        globalThis.location?.hostname === "127.0.0.1" && globalThis.document?.querySelector(".web-preview-bar")) {
        return "/magpie/v1/" + endpoint;
    }
    return config.baseUrl + "/" + endpoint;
}

export async function fetchTextModels(config, signal) {
    const checked = resolveBananaRunConfig(config);
    if (checked.protocol === LIBTV) throw Error("libtv 当前渠道仅支持图片生成与编辑");
    const response = await bananaNetwork(() => hostFetch(textEndpoint(checked, "models"), {
        headers: headers(checked), timeoutMs: 15000, signal,
    }), signal);
    const data = responseJson(response, checked.apiKey);
    const list = checked.protocol === OPENAI_IMAGES ? data.data : data.models;
    if (!Array.isArray(list)) throw Error("无法读取文本模型列表，请手动填写模型 ID");
    const models = list.flatMap(item => {
        const id = String(typeof item === "string" ? item : item?.id || item?.name || "").trim().replace(/^models\//, "");
        if (!id || imageModelKind(id, item) === "image" || /(?:^|[-_/.])(embedding[s]?|rerank|tts|whisper|moderation|video|sora|veo|audio)(?:[-_/.]|$)/i.test(id)) return [];
        if (Array.isArray(item?.supportedGenerationMethods) && !item.supportedGenerationMethods.includes("generateContent")) return [];
        return [id];
    });
    if (!models.length) throw Error("未找到文本模型，请手动填写模型 ID");
    return [...new Set(models)];
}

export function runTextModel(config, prompt, signal, systemInstruction) {
    const model = String(config.model || "").trim();
    if (!model) throw Error("请先在账户管理中选择文本模型");
    if (!prompt?.trim()) throw Error("请输入要发送的文字");
    return runBananaVision(config, { model, prompt: prompt.trim(), images: [], signal, systemInstruction });
}

export async function runBananaVision(config, { model, prompt, images, signal, systemInstruction }) {
    const checked = resolveBananaRunConfig(config);
    if (checked.protocol === LIBTV) throw Error("libtv 当前渠道仅支持图片生成与编辑");
    const gemini = checked.protocol === GEMINI_IMAGES;
    const endpoint = gemini ? `models/${encodeURIComponent(model)}:generateContent` : "chat/completions";
    const body = gemini ? {
        ...(systemInstruction ? { systemInstruction: { parts: [{ text: systemInstruction }] } } : {}),
        contents: [{ role: "user", parts: [
            { text: prompt },
            ...images.map(image => ({ inlineData: { mimeType: image.mimeType, data: image.base64 } })),
        ] }],
    } : {
        model,
        messages: [...(systemInstruction ? [{ role: "system", content: systemInstruction }] : []),
            { role: "user", content: images.length ? [
            { type: "text", text: prompt },
            ...images.map(image => ({ type: "image_url", image_url: { url: dataImage(image.base64, image.mimeType) } })),
        ] : prompt }],
    };
    const response = await bananaNetwork(() => hostFetch(textEndpoint(checked, endpoint), {
        method: "POST", headers: headers(checked), body: JSON.stringify(body), timeoutMs: 90000, signal,
    }), signal);
    const data = responseJson(response, checked.apiKey);
    const content = gemini
        ? data.candidates?.[0]?.content?.parts?.filter(part => !part.thought).map(part => part.text || "").join("")
        : data.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) throw new Error(images.length ? "视觉模型没有返回分析文字" : "文本模型未返回文字");
    return content;
}
