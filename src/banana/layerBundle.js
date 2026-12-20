import { unzipSync } from "fflate";
import { Jimp } from "jimp";
import { hostFetch } from "../bridge/hostNetwork.js";

const limit = 96 * 1024 * 1024;
const maxLayers = 12;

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
export async function readLayerBundle(urls, signal) {
    try {
        const layers = [];
        let total = 0;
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
            if (binary.startsWith("PK\x03\x04")) layers.push(...unpack(bytes));
            else layers.push(bytes);
            if (layers.length > maxLayers) throw Error("分层结果超过 12 层");
        }
        if (layers.length < 2) throw Error("只收到单图或空包，请确认线路支持返回多张 PNG 图层");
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
