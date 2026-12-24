import React, { useEffect, useRef } from "react";
import { erp as erpBridge, fetchProxy, photoshop } from "../../bridge/uxpBridge.js";
import { storage } from "../../bridge/uxpShim.js";
import { safeOpenExternal } from "../../utils/safeOpenExternal.js";
import { template } from "./template.js";
import { mountGeneration } from "./generation.js";
import { mountTable } from "./table.js";
import { layoutChart } from "./layout.js";

async function requestLocal(url, options = {}) {
    const target = new URL(url);
    if (target.protocol !== "http:" || target.hostname !== "127.0.0.1" ||
        !["3210", "3220", "3212", "3213"].includes(target.port)) throw Error("不支持的本机服务地址");
    const response = await fetchProxy(url, { timeoutMs: 45000, ...options, redirect: "error" });
    return { ...response, json: async () => JSON.parse(response.body) };
}

/* ERP 取码：插件面板里由宿主直连 ERP（不依赖本机 3213）；网页预览时回退到旧取码桥 */
function createErpApi(connected) {
    if (connected) return {
        status: () => erpBridge.status(),
        captcha: () => erpBridge.captcha(),
        login: payload => erpBridge.login(payload),
        saveToken: payload => erpBridge.saveToken(payload),
        syncScan: () => erpBridge.syncScan(),
        size: spu => erpBridge.size({ spu }),
    };
    const legacyUrl = "http://127.0.0.1:3213";
    async function legacy(path, body) {
        try {
            const options = body
                ? { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }
                : {};
            const result = await requestLocal(legacyUrl + path, options);
            const data = await result.json();
            if (data && data.error) return { ok: false, error: String(data.error) };
            return Object.assign({ ok: true }, data || {});
        } catch (error) {
            return { ok: false, error: error.message || String(error) };
        }
    }
    return {
        status: () => legacy("/api/cred"),
        captcha: async () => ({ ok: false, error: "网页预览无法登录 ERP，请在插件面板中操作" }),
        login: async () => ({ ok: false, error: "网页预览无法登录 ERP，请在插件面板中操作" }),
        saveToken: async () => ({ ok: false, error: "网页预览无法保存令牌，请在插件面板中操作" }),
        syncScan: async () => ({ ok: false, error: "网页预览无法同步登录态，请在插件面板中操作" }),
        size: spu => legacy("/api/size?spu=" + encodeURIComponent(spu)),
    };
}

async function save(chart, mobile, connected, psd) {
    const fs = storage.localFileSystem;
    const folder = connected ? (psd ? await fs.getTemporaryFolder() : await fs.getFolder()) : null;
    if (connected && !folder) return "已取消保存";
    const bytes = psd ? await chart.toPsd() : await chart.toPsb();
    const name = "size-chart-" + (mobile ? "mobile-" : "pc-") + Date.now() + (psd ? ".psd" : ".psb");
    if (folder) {
        const file = await folder.createFile(name);
        await file.write(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
            { format: storage.formats.binary, overwrite: false });
        if (psd) {
            const result = await photoshop.commands.openDocument(await fs.createSessionToken(file));
            if (!result?.ok) throw Error("Photoshop 未确认打开尺码表");
            return "已在 Photoshop 中打开临时 PSD，请用「另存为」保留文件。";
        }
        return "已保存 " + name;
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([bytes], { type: "image/vnd.adobe.photoshop" }));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
    return "已请求下载 " + name;
}

function mountChart(scope, connected) {
    scope.innerHTML = template;
    const $ = id => scope.getElementById(id);
    const status = $("psbStatus");
    const panel = {
        open(url) {
            if (connected) return safeOpenExternal(url, { pushStatus: text => { status.textContent = text; } });
            window.open(url, "_blank", "noopener,noreferrer");
        },
        __openLightbox(src) {
            $("lbImg").src = src;
            $("lightbox").hidden = false;
            $("lbClose").focus();
        },
    };
    function close() {
        $("lightbox").hidden = true;
        $("lbImg").removeAttribute("src");
    }
    $("lbClose").onclick = close;
    $("lightbox").onclick = event => { if (event.target === $("lightbox")) close(); };
    $("lightbox").onkeydown = event => { if (event.key === "Escape") close(); };
    const dispose = mountGeneration(scope, panel, requestLocal);
    const readChart = mountTable(scope, panel, requestLocal, createErpApi(connected));
    const image = $("scImg");
    $("clearImage").onclick = () => {
        image.removeAttribute("src");
        image.hidden = true;
        $("scImgPh").hidden = false;
        $("scImgFile").value = "";
    };
    if (connected) {
        $("psdPc").textContent = "在 PS 中打开电脑端";
        $("psdMobile").textContent = "在 PS 中打开手机端";
        $("psdHint").textContent = "分层 PSD 使用 Arial。新文档来自临时文件，请另存为。";
    }
    const buttons = ["previewPc", "previewMobile", "psdPc", "psdMobile", "btnExportPsb", "btnExportMobile"];
    for (const id of buttons) {
        $(id).onclick = async () => {
            buttons.forEach(key => { $(key).disabled = true; });
            status.classList.remove("err");
            status.textContent = "正在排版…";
            try {
                const mobile = id.endsWith("Mobile");
                const { sections, recommendation } = readChart();
                if (!image.hidden) {
                    await image.decode();
                    if (image.naturalWidth * image.naturalHeight > 16000000) throw Error("请使用 1600 万像素以内的款式图");
                }
                const chart = layoutChart(sections, mobile, image.hidden ? null : image, recommendation);
                if (id.startsWith("preview")) {
                    panel.__openLightbox(chart.canvas.toDataURL());
                    status.textContent = chart.canvas.width + " × " + chart.canvas.height;
                } else status.textContent = await save(chart, mobile, connected, id.startsWith("psd"));
            } catch (error) {
                status.classList.add("err");
                status.textContent = error.message || String(error);
            } finally { buttons.forEach(key => { $(key).disabled = false; }); }
        };
    }
    return dispose;
}

export function SizeChart({ active, connected }) {
    const host = useRef(null);
    const dispose = useRef(null);
    useEffect(() => {
        if (!active || dispose.current) return;
        const root = host.current.shadowRoot || host.current.attachShadow({ mode: "open" });
        dispose.current = mountChart(root, connected);
    }, [active, connected]);
    useEffect(() => () => {
        dispose.current?.();
        dispose.current = null;
    }, []);
    return <div className="wfa-size-chart" ref={host} />;
}
