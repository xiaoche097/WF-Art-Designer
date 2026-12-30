/**
 * RunningHub ComfyUI 工作流 API：读取工作流 api_format、发起任务、轮询结果。
 * 对应官方接口 POST /task/openapi/create（workflowId + nodeInfoList）。
 */
import { RH_PATH } from "./constants.js";
import { rhJoinUrl, rhPostJsonResult } from "./http.js";
import { normalizeTaskEnvelope } from "./envelope.js";
import { rhQueryTaskResultV2, rhQueryTaskStatusString } from "./taskApi.js";
import { formatRhError } from "./rhErrorCodes.js";
import {
    buildSubmitBody,
    extractWorkflowResultUrls,
    flattenWorkflowInputs,
    parseWorkflowPrompt,
} from "./rhWorkflowSchema.js";

export {
    buildSubmitBody,
    buildWorkflowNodeInfoList,
    coerceWorkflowFieldValue,
    extractWorkflowResultUrls,
    flattenWorkflowInputs,
    initialWorkflowValues,
    isWorkflowImageRow,
    parseWorkflowPrompt,
    workflowRowKey,
} from "./rhWorkflowSchema.js";

const POLL_INITIAL_MS = 1500;
const POLL_MAX_MS = 6000;
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;

function text(value) {
    return value == null ? "" : String(value).trim();
}

function record(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function sleep(ms, signal) {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        if (signal && typeof signal.addEventListener === "function") {
            signal.addEventListener("abort", () => {
                clearTimeout(timer);
                resolve();
            }, { once: true });
        }
    });
}

export async function fetchRhWorkflowInputs(baseUrl, apiKey, workflowId, opts = {}) {
    const key = text(apiKey);
    const id = text(workflowId);
    if (!key) throw new Error("未配置 RunningHub API Key");
    if (!id) throw new Error("请先填写工作流 ID");

    const response = await rhPostJsonResult(
        rhJoinUrl(baseUrl, RH_PATH.GET_JSON_API_FORMAT),
        { apiKey: key, workflowId: id },
        key,
        { timeoutMs: opts.timeoutMs || 20000 }
    );
    if (response.status === 401 || response.status === 403) {
        throw new Error(formatRhError({ status: response.status, message: `HTTP ${response.status}` }));
    }
    const env = normalizeTaskEnvelope(response.json);
    if (env.code !== 0) {
        throw new Error(formatRhError({ code: env.code, message: env.message || `HTTP ${response.status}` }));
    }
    const prompt = parseWorkflowPrompt(env.data) || parseWorkflowPrompt(response.json);
    const rows = flattenWorkflowInputs(prompt);
    if (!rows.length) throw new Error("这个工作流没有可编辑的标量参数（或 ID 不对）");
    return { rows, prompt };
}

export async function rhSubmitWorkflowRun(baseUrl, apiKey, payload, opts = {}) {
    const body = buildSubmitBody(apiKey, payload);
    const response = await rhPostJsonResult(rhJoinUrl(baseUrl, RH_PATH.WORKFLOW_RUN), body, apiKey, {
        timeoutMs: opts.timeoutMs || 60000,
    });
    if (response.status === 401 || response.status === 403) {
        const error = new Error(formatRhError({ status: response.status, message: `HTTP ${response.status}` }));
        error.status = response.status;
        throw error;
    }
    const env = normalizeTaskEnvelope(response.json);
    const data = record(env.data) || {};
    const taskId = text(data.taskId || data.taskID || data.id);
    if (env.code !== 0 || !taskId) {
        const error = new Error(formatRhError({
            code: env.code,
            message: env.message || `HTTP ${response.status}`,
        }));
        error.status = response.status;
        error.rawBody = response.rawText;
        throw error;
    }
    return { taskId, env, raw: response.json };
}

/**
 * 把查询结果里的失败信息翻成人话：优先用 failedReason 里的节点与异常，其次 errorCode / errorMessage。
 * RH 的 errorMessage 常年只有「工作流运行失败」，真正原因在 failedReason（node_name / exception_message）。
 */
export { describeWorkflowTaskFailure } from "./rhWorkflowSchema.js";

async function fetchResultUrls(baseUrl, apiKey, taskId, opts = {}) {
    for (let round = 0; round < 6; round++) {
        const result = await rhQueryTaskResultV2(baseUrl, apiKey, taskId, { timeoutMs: opts.timeoutMs || 20000 });
        const urls = extractWorkflowResultUrls(result?.results);
        if (urls.length) return urls;
        await sleep(1200, opts.signal);
    }
    return [];
}

/**
 * 提交并等待工作流任务完成；可选取消。
 * @returns {{success:boolean, taskId:string, fileUrls:string[], message:string, cancelled?:boolean}}
 */
export async function runRhWorkflowAndWait(baseUrl, apiKey, payload, opts = {}) {
    const signal = opts.signal;
    const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : () => {};
    const submit = await rhSubmitWorkflowRun(baseUrl, apiKey, payload, opts);
    const taskId = submit.taskId;
    const started = Date.now();
    const timeoutMs = Number(opts.timeoutMs) || DEFAULT_TIMEOUT_MS;
    let delay = POLL_INITIAL_MS;

    onProgress("任务已提交", 0);

    for (;;) {
        if (signal?.aborted) return { success: false, cancelled: true, taskId, fileUrls: [], message: "已取消" };
        if (Date.now() - started > timeoutMs) {
            return { success: false, taskId, fileUrls: [], message: "任务超时（30 分钟）" };
        }
        await sleep(delay, signal);
        delay = Math.min(POLL_MAX_MS, Math.round(delay * 1.5));

        let statusStr = "";
        try {
            const res = await rhQueryTaskStatusString(baseUrl, apiKey, taskId, { timeoutMs: 15000 });
            statusStr = text(res.statusStr).toUpperCase();
        } catch (error) {
            if (signal?.aborted) return { success: false, cancelled: true, taskId, fileUrls: [], message: "已取消" };
            onProgress(`查询状态失败，继续等待（${formatRhError({ message: error?.message })}）`, 0);
            continue;
        }

        if (statusStr === "SUCCESS") {
            onProgress("获取结果…", 0);
            const fileUrls = await fetchResultUrls(baseUrl, apiKey, taskId, { signal });
            return {
                success: true,
                taskId,
                fileUrls,
                message: fileUrls.length ? `完成 · ${fileUrls.length} 个输出` : "完成（未解析到输出文件）",
            };
        }
        if (statusStr === "FAILED") {
            let detail = "";
            let errorCode = "";
            try {
                const result = await rhQueryTaskResultV2(baseUrl, apiKey, taskId, { timeoutMs: 15000 });
                detail = describeWorkflowTaskFailure(result);
                errorCode = text(result?.errorCode);
            } catch {
                /* 失败详情取不到就只报状态 */
            }
            const codeText = errorCode && !detail.includes(errorCode) ? `（${errorCode}）` : "";
            return { success: false, taskId, fileUrls: [], message: `任务失败${detail ? `：${detail}${codeText}` : codeText ? ` ${errorCode}` : ""}` };
        }
        onProgress(statusStr ? `运行中（${statusStr}）` : "运行中…", 0);
    }
}
