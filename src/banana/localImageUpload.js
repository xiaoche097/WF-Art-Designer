/* 本机上传：把本机图片（拖进来的文件或剪贴板里的图）转成插件通用的上传记录 */
import { base64ByteLength, rhCaptureFileName, stripBase64FromDataUrl } from "../runninghub/ui/wfaRhWorkPanelLogic.js";

const LOCAL_UPLOAD_MAX_EDGE = 2048;
const LOCAL_UPLOAD_MAX_BYTES = 12 * 1024 * 1024;

export function isLocalImageFile(file) {
    if (!file) return false;
    const type = String(file.type || "");
    if (/^image\//i.test(type)) return true;
    if (/\.(png|jpg|jpeg|webp|bmp|gif)$/i.test(String(file.name || ""))) return true;
    /* UXP 拖进来的是文件系统条目，type/name 可能为空，只能看路径 */
    return /\.(png|jpg|jpeg|webp|bmp|gif)$/i.test(String(file.nativePath || file.path || ""));
}

/* 从 dataTransfer.files 里挑第一张图片 */
export function pickLocalImageFile(list) {
    const files = Array.from(list || []);
    return files.find((file) => isLocalImageFile(file)) || null;
}

// dragover 时文件内容受保护，松开后才能读取。
export function canDropImage(transfer) {
    return Array.from(transfer?.types || []).some(type => ["Files", "text/uri-list", "text/plain"].includes(type))
        || Array.from(transfer?.items || []).some(item => item.kind === "file")
        || !!transfer?.files?.length;
}

export function droppedImage(transfer) {
    const file = pickLocalImageFile(transfer?.files);
    if (file) return file;
    for (const item of Array.from(transfer?.items || [])) {
        const image = item.kind === "file" && item.getAsFile?.();
        if (isLocalImageFile(image)) return image;
    }
    const hit = pickImagePathFromTransfer(transfer);
    return hit ? { nativePath: hit.path } : null;
}

/* UXP 里 dataTransfer 可能只给 uri-list（本机文件路径） */
export function pickImagePathFromTransfer(dataTransfer) {
    try {
        const uri = String(dataTransfer?.getData?.("text/uri-list") || "").split(/\r?\n/).find(Boolean) || "";
        if (/^file:\/\/\//i.test(uri)) {
            const path = decodeURIComponent(uri.slice(7)).replace(/^\/(?=[a-z]:\/)/i, "");
            if (/\.(png|jpg|jpeg|webp|bmp|gif)$/i.test(path)) return { path };
        }
        const text = String(dataTransfer?.getData?.("text/plain") || "").trim();
        if (/^[A-Za-z]:\\/.test(text) && /\.(png|jpg|jpeg|webp|bmp|gif)$/i.test(text)) return { path: text };
    } catch (_) { /* 读不到就当作没有 */ }
    return null;
}

function readAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error("读取本机图片失败"));
        reader.onload = () => resolve(String(reader.result || ""));
        reader.readAsDataURL(file);
    });
}

function loadImage(dataUrl) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onerror = () => reject(new Error("本机图片无法解析"));
        image.onload = () => resolve(image);
        image.src = dataUrl;
    });
}

function compressToBudget(image, maxEdge) {
    const scale = Math.min(1, maxEdge / Math.max(image.width, image.height));
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d").drawImage(image, 0, 0, width, height);
    let quality = 0.9;
    let output = canvas.toDataURL("image/jpeg", quality);
    while (quality > 0.4 && Math.ceil((output.length - output.indexOf(",") - 1) * 3 / 4) > LOCAL_UPLOAD_MAX_BYTES) {
        quality -= 0.1;
        output = canvas.toDataURL("image/jpeg", quality);
    }
    return { dataUrl: output, width, height };
}

/* 宿主已经读过文件字节并放进 uploadSession（UXP 里拖拽文件只能这样读） */
export function uploadRecordFromHostPayload(res) {
    const sessionId = String(res?.uploadSessionId || "").trim();
    const previewBase64 = String(res?.previewBase64 || "");
    if (!sessionId && !previewBase64) throw new Error(res?.message || "宿主没有返回图片");
    const width = Number(res?.uploadWidth) || 0;
    const height = Number(res?.uploadHeight) || 0;
    return {
        fileName: String(res?.fileName || "").trim() || rhCaptureFileName("banana", res?.mimeType || "image/png"),
        mimeType: String(res?.mimeType || "image/png"),
        base64: "",
        uploadSessionId: sessionId,
        previewBase64,
        uploadByteLength: Number(res?.uploadByteLength) || 0,
        uploadWidth: width,
        uploadHeight: height,
        aspectRatio: width > 0 && height > 0 ? width / height : null,
        docId: null,
        docName: "本机上传",
        bounds: null,
    };
}

/* 剪贴板服务返回的原始 base64（不带 data: 前缀） */
export function uploadRecordFromClipboardImage(payload) {
    const base64 = stripBase64FromDataUrl(String(payload?.base64 || ""));
    if (!base64) throw new Error(payload?.reason || "剪贴板里没有图片");
    const mimeType = String(payload?.mimeType || "image/png");
    const width = Number(payload?.width) || 0;
    const height = Number(payload?.height) || 0;
    return {
        fileName: rhCaptureFileName("banana", mimeType),
        mimeType,
        base64,
        uploadSessionId: "",
        previewBase64: "data:" + mimeType + ";base64," + base64,
        uploadByteLength: base64ByteLength(base64),
        uploadWidth: width,
        uploadHeight: height,
        aspectRatio: width > 0 && height > 0 ? width / height : null,
        docId: null,
        docName: "本机上传",
        bounds: null,
    };
}

/* UXP 面板读不到系统剪贴板图片，由本机 3216 小服务代读 */
export async function readClipboardImageFromAgent(timeoutMs = 12000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch("http://127.0.0.1:3216/image", { signal: controller.signal });
        const body = await response.json().catch(() => null);
        if (!response.ok || !body || body.ok !== true) {
            return { ok: false, reason: (body && body.reason) || "剪贴板里没有图片" };
        }
        return Object.assign({ ok: true }, body);
    } catch (error) {
        return { ok: false, reason: error?.name === "AbortError" ? "读取剪贴板超时" : "剪贴板服务（3216）没启动" };
    } finally {
        clearTimeout(timer);
    }
}

/* 生成结果原图拖回图位：直接用结果文件本身的完整 dataUrl，不做任何压缩 */
export function uploadRecordFromResultImage(payload) {
    const src = String(payload?.src || "");
    const base64 = stripBase64FromDataUrl(src);
    if (!base64) throw new Error("结果图为空，无法作为参考图");
    const declared = String(payload?.mimeType || "");
    const matched = src.match(/^data:(image\/[a-z0-9.+-]+);/i);
    const mimeType = /^image\//i.test(declared) ? declared : (matched ? matched[1] : "image/png");
    const width = Number(payload?.width) || 0;
    const height = Number(payload?.height) || 0;
    return {
        fileName: String(payload?.fileName || "").trim() || rhCaptureFileName("banana", mimeType),
        mimeType,
        base64,
        uploadSessionId: "",
        previewBase64: "data:" + mimeType + ";base64," + base64,
        uploadByteLength: base64ByteLength(base64),
        uploadWidth: width,
        uploadHeight: height,
        aspectRatio: width > 0 && height > 0 ? width / height : null,
        docId: null,
        docName: "生成结果原图",
        bounds: null,
    };
}

/* 返回可直接放进 pendingUpload / multiUploads 的记录 */
export async function localFileToBananaUpload(file, options = {}) {
    if (!isLocalImageFile(file)) throw new Error("只支持 PNG / JPG / WEBP 等图片文件");
    const rawUrl = await readAsDataUrl(file);
    const image = await loadImage(rawUrl);
    const maxEdge = Number(options.maxEdge) > 0 ? Number(options.maxEdge) : LOCAL_UPLOAD_MAX_EDGE;
    const needsCompress = image.width > maxEdge || image.height > maxEdge || file.size > LOCAL_UPLOAD_MAX_BYTES;
    const { dataUrl, width, height } = needsCompress
        ? compressToBudget(image, maxEdge)
        : { dataUrl: rawUrl, width: image.width, height: image.height };
    const mimeType = needsCompress ? "image/jpeg" : (String(file.type) || "image/png");
    const base64 = stripBase64FromDataUrl(dataUrl);
    return {
        fileName: String(file.name || "").trim() || rhCaptureFileName("banana", mimeType),
        mimeType,
        base64,
        uploadSessionId: "",
        previewBase64: dataUrl,
        uploadByteLength: base64ByteLength(base64),
        uploadWidth: width,
        uploadHeight: height,
        aspectRatio: width > 0 && height > 0 ? width / height : null,
        docId: null,
        docName: "本机上传",
        bounds: null,
    };
}
