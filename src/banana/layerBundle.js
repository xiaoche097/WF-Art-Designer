import { unzipSync } from "fflate";
import { Jimp } from "jimp";
import { hostFetch } from "../bridge/hostNetwork.js";

const limit = 96 * 1024 * 1024;
const maxLayers = 12;

// A provider may put a cover in data[0] and the full output beside it.
// Choose one complete representation, never stack a preview over the layers.
export function layerOutputs(json, fallback = []) {
    const choices = [fallback];
    let archive;
    function media(item) {
        const inline = item?.inlineData || item?.inline_data;
        const bytes = item?.b64_json || inline?.data;
        const url = typeof item === "string" ? item : item?.url || item?.image_url || item?.download_url || item?.downloadUrl || item?.fileData?.fileUri;
        if (bytes) return String(bytes).startsWith("data:") ? bytes : "data:image/png;base64," + bytes;
        return /^(https?:\/\/|data:(?:image\/[^;,]+|application\/zip);base64,)/i.test(url || "") ? url : null;
    }
    function visit(node, depth) {
        if (!node || depth > 5) return;
        const items = Array.isArray(node) ? node : [node];
        const urls = items.filter(item => !item?.thought).map(media).filter(Boolean);
        if (urls.length) choices.push(urls);
        for (const item of items) {
            if (!item || typeof item !== "object" || item.thought) continue;
            archive ||= media(item.zip_url || item.zipUrl || item.archive_url || item.archiveUrl || item.zip);
            for (const key of ["layers", "images", "image_urls", "imageUrls", "outputs", "output", "files", "results", "result", "data", "candidates", "content", "parts"]) {
                if (item[key]) visit(item[key], depth + 1);
            }
        }
    }
    visit(json, 0);
    archive ||= choices.flat().find(url => /^(?:data:[^,]+;base64,UEsDB|data:application\/zip;)|^https?:\/\/[^?]+\.zip(?:[?#]|$)/i.test(url));
    if (archive) return [archive];
    return choices.reduce((best, list) => list.length > best.length ? list : best);
}

function unpack(bytes) {
    let total = 0, count = 0;
    const entries = unzipSync(bytes, { filter(entry) {
        if (!/\.png$/i.test(entry.name) || /(^|\/)(__MACOSX\/|\._)/.test(entry.name)) return false;
        total += entry.originalSize;
        if (++count > maxLayers || total > limit) throw Error("分层 ZIP 超过 12 层或 96 MB");
        return true;
    } });
    return Object.keys(entries).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).map(key => entries[key]);
}

function encode(bytes) {
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 8192) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
    return "data:image/png;base64," + btoa(chunks.join(""));
}

// A single opaque base is expected. Only the overlays need transparency.
export async function readLayerBundle(urls, signal, { allowSingle = false } = {}) {
    try {
        const layers = [];
        let total = 0, archive = false;
        for (const url of urls) {
            let base64;
            if (url.startsWith("data:")) base64 = url.slice(url.indexOf(",") + 1);
            else {
                const reply = await hostFetch(url, { returnBinary: true, timeoutMs: 90000, signal });
                if (!reply.ok) throw Error("分层文件下载失败");
                base64 = reply.bodyBase64;
            }
            if (!base64 || (total += base64.length * 0.75) > limit) throw Error("分层文件为空或超过 96 MB");
            const binary = atob(base64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
            if (binary.startsWith("PK\x03\x04")) {
                archive = true;
                layers.push(...unpack(bytes));
            }
            else layers.push(bytes);
            if (layers.length > maxLayers) throw Error("分层结果超过 12 层");
        }
        if (layers.length === 1 && allowSingle && !archive) {
            const bytes = layers[0];
            const mime = bytes[0] === 255 && bytes[1] === 216 ? "jpeg" :
                bytes[0] === 137 && bytes[1] === 80 ? "png" :
                String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP" ? "webp" : null;
            if (!mime) throw Error("分层线路返回的文件无法识别，请检查下载结果");
            return [encode(bytes).replace("image/png", "image/" + mime)];
        }
        if (layers.length < 2) throw Error("分层 ZIP 需要至少两张 PNG，当前为" + (layers.length ? "单图" : "空包"));
        let size;
        const results = [];
        for (const bytes of layers) {
            if (signal?.aborted) throw Error("已取消");
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
            if (bytes.length < 26 || view.getUint32(0) !== 0x89504e47 ||
                view.getUint32(16) * view.getUint32(20) > 40000000) throw Error("分层结果需要有效的 PNG 图层");
            const { bitmap } = await Jimp.fromBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
            const dimensions = bitmap.width + "x" + bitmap.height;
            if (size && size !== dimensions) throw Error("分层图片尺寸不一致，无法原位对齐");
            if (size) {
                let transparent = false, visible = false;
                for (let i = 3; i < bitmap.data.length && !(transparent && visible); i += 4) {
                    transparent ||= bitmap.data[i] < 255;
                    visible ||= bitmap.data[i] > 0;
                }
                if (!transparent || !visible) throw Error("第 " + (results.length + 1) + " 层缺少透明区域或可见内容");
            }
            size = dimensions;
            results.push(encode(bytes));
        }
        return results;
    } catch (error) {
        error.retryable = false;
        throw error;
    }
}
