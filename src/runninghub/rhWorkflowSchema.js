/**
 * RunningHub 工作流的纯逻辑：解析 api_format、字段类型、参数覆盖、请求体与结果链接提取。
 * 不依赖网络与 UXP，便于单测。
 */

const URL_FIELD_NAMES = new Set(["fileurl", "url", "imageurl", "videourl", "audiourl"]);
const RESULT_URL_RE = /^https?:\/\//i;
const MEDIA_EXT_RE = /\.(?:png|jpe?g|webp|gif|bmp|mp4|webm|mov|wav|mp3)(?:$|[?#])/i;

function text(value) {
    return value == null ? "" : String(value).trim();
}

function record(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}

/** api_format 既可能直接是节点表，也可能包在 prompt 字段里（字符串或对象） */
export function parseWorkflowPrompt(source) {
    let value = source;
    for (let depth = 0; depth < 4; depth++) {
        if (typeof value === "string") {
            try {
                value = JSON.parse(value);
            } catch {
                return null;
            }
            continue;
        }
        const row = record(value);
        if (!row) return null;
        if (row.prompt != null) {
            value = row.prompt;
            continue;
        }
        if (row.data != null) {
            value = row.data;
            continue;
        }
        return row;
    }
    return null;
}

function isNodeMap(value) {
    const row = record(value);
    if (!row) return false;
    return Object.values(row).some((node) => record(node)?.class_type || record(node)?.inputs);
}

/** 展开节点参数：只保留可编辑的标量字段，连线（数组）与嵌套对象跳过 */
export function flattenWorkflowInputs(promptSource) {
    const prompt = isNodeMap(promptSource) ? promptSource : parseWorkflowPrompt(promptSource);
    if (!isNodeMap(prompt)) return [];

    const rows = [];
    for (const [nodeId, node] of Object.entries(prompt)) {
        const nodeRecord = record(node);
        const inputs = record(nodeRecord?.inputs);
        if (!inputs) continue;
        const classType = text(nodeRecord?.class_type);
        for (const [fieldName, value] of Object.entries(inputs)) {
            if (Array.isArray(value)) continue;
            if (value !== null && typeof value === "object") continue;
            const kind = typeof value;
            if (kind !== "string" && kind !== "number" && kind !== "boolean") continue;
            rows.push({
                nodeId: text(nodeId),
                classType,
                fieldName,
                fieldType: kind === "number" ? "NUMBER" : kind === "boolean" ? "BOOLEAN" : "STRING",
                defaultValue: value,
                multiline: kind === "string" && String(value).length > 56,
            });
        }
    }

    rows.sort((a, b) => {
        const na = Number(a.nodeId);
        const nb = Number(b.nodeId);
        if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
        if (a.nodeId !== b.nodeId) return a.nodeId.localeCompare(b.nodeId);
        return a.fieldName.localeCompare(b.fieldName);
    });
    return rows;
}

export function workflowRowKey(row) {
    return `${text(row?.nodeId)}::${text(row?.fieldName)}`;
}

/** 图片输入字段（LoadImage 之类）：界面上单独给一个图位，不走参数输入框 */
export function isWorkflowImageRow(row) {
    const cls = text(row?.classType).toLowerCase();
    const field = text(row?.fieldName).toLowerCase();
    if (!field) return false;
    if (cls.includes("loadimage") || cls.includes("load image")) return field === "image" || field === "image_file" || field === "filename";
    return field === "image" && text(row?.fieldType).toUpperCase() === "STRING";
}

export function coerceWorkflowFieldValue(row, rawValue) {
    const raw = String(rawValue == null ? "" : rawValue);
    if (row?.fieldType === "NUMBER") {
        const num = Number(raw);
        return Number.isFinite(num) ? num : raw;
    }
    if (row?.fieldType === "BOOLEAN") {
        return /^(true|1|是|yes|on)$/i.test(raw.trim());
    }
    return raw;
}

export function initialWorkflowValues(rows) {
    const values = {};
    for (const row of rows || []) values[workflowRowKey(row)] = String(row.defaultValue == null ? "" : row.defaultValue);
    return values;
}

/**
 * 只提交用户改过的字段：未修改的字段交给模板默认值，避免 nodeInfoList 不匹配（803）。
 * imageValues: { [workflowRowKey]: { fileName } } —— 图位上传后拿到的 RunningHub 文件名。
 */
export function buildWorkflowNodeInfoList(rows, values, imageValues) {
    const list = [];
    for (const row of Array.isArray(rows) ? rows : []) {
        if (!row) continue;
        if (isWorkflowImageRow(row)) continue;
        const key = workflowRowKey(row);
        if (!Object.prototype.hasOwnProperty.call(values || {}, key)) continue;
        const raw = String(values[key] == null ? "" : values[key]);
        if (raw === String(row.defaultValue == null ? "" : row.defaultValue)) continue;
        list.push({
            nodeId: text(row.nodeId),
            fieldName: text(row.fieldName),
            fieldValue: coerceWorkflowFieldValue(row, raw),
        });
    }
    for (const row of Array.isArray(rows) ? rows : []) {
        if (!row || !isWorkflowImageRow(row)) continue;
        const fileName = text(imageValues?.[workflowRowKey(row)]?.fileName);
        if (!fileName || fileName === text(row.defaultValue)) continue;
        list.push({
            nodeId: text(row.nodeId),
            fieldName: text(row.fieldName),
            fieldValue: fileName,
        });
    }
    return list;
}

export function buildSubmitBody(apiKey, payload = {}) {
    const body = { apiKey: text(apiKey), workflowId: text(payload.workflowId) };
    const nodeInfoList = Array.isArray(payload.nodeInfoList) ? payload.nodeInfoList : [];
    if (nodeInfoList.length) body.nodeInfoList = nodeInfoList;
    if (payload.workflow) body.workflow = typeof payload.workflow === "string" ? payload.workflow : JSON.stringify(payload.workflow);
    if (text(payload.accessPassword)) body.accessPassword = text(payload.accessPassword);
    if (text(payload.instanceType)) body.instanceType = text(payload.instanceType);
    const retain = Number(payload.retainSeconds);
    if (Number.isFinite(retain) && retain > 0) body.retainSeconds = Math.min(180, Math.max(10, Math.trunc(retain)));
    if (payload.addMetadata === true) body.addMetadata = true;
    return body;
}

function collectUrls(value, bag) {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
        for (const item of value) collectUrls(item, bag);
        return;
    }
    for (const [key, child] of Object.entries(value)) {
        if (typeof child === "string" && URL_FIELD_NAMES.has(key.toLowerCase()) && RESULT_URL_RE.test(child.trim())) {
            bag.push(child.trim());
        } else if (child && typeof child === "object") {
            collectUrls(child, bag);
        }
    }
}

/**
 * 把查询结果里的失败信息翻成人话：优先用 failedReason 里的节点与异常，其次 errorMessage / errorCode。
 * RH 的 errorMessage 常年只有「工作流运行失败」，真正原因在 failedReason（node_name / exception_message）。
 */
export function describeWorkflowTaskFailure(result) {
    const source = result !== null && typeof result === "object" && !Array.isArray(result) ? result : null;
    if (!source) return "";
    const reason = source.failedReason !== null && typeof source.failedReason === "object" && !Array.isArray(source.failedReason)
        ? source.failedReason
        : {};
    const pick = (value) => (value == null ? "" : String(value).trim());
    const nodeName = pick(reason.node_name) || pick(reason.nodeName);
    const nodeId = pick(reason.node_id) || pick(reason.nodeId);
    const exceptionMessage = pick(reason.exception_message) || pick(reason.exceptionMessage);
    const parts = [];
    if (nodeName || nodeId) parts.push(`节点 ${nodeId ? `#${nodeId} ` : ""}${nodeName}`.trim());
    if (exceptionMessage) parts.push(exceptionMessage);
    const detail = parts.join(" · ");
    if (detail) return detail;
    return pick(source.errorMessage) || pick(source.promptTips) || pick(source.errorCode);
}

export function extractWorkflowResultUrls(results) {
    const bag = [];
    collectUrls(results, bag);
    const unique = Array.from(new Set(bag));
    const media = unique.filter((url) => MEDIA_EXT_RE.test(url));
    return media.length ? media : unique;
}
