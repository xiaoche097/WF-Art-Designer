/* 本机上传：把本机图片（拖进来的文件或剪贴板里的图）转成插件通用的上传记录 */
import { base64ByteLength, rhCaptureFileName, stripBase64FromDataUrl } from "../runninghub/ui/wfaRhWorkPanelLogic.js";

const LOCAL_UPLOAD_MAX_EDGE = 2048;
const LOCAL_UPLOAD_MAX_BYTES = 12 * 1024 * 1024;

export function isLocalImageFile(file) {
    if (!file) return false;
    const type = String(file.type || "");
    if (/^image\//i.test(type)) return true;
    return /\.(png|jpg|jpeg|webp|bmp|gif)$/i.test(String(file.name || ""));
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
