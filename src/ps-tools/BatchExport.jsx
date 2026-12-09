import React, { useCallback, useEffect, useRef, useState } from "react";
import { exportLayersInHost, invoke, photoshop } from "../bridge/uxpBridge.js";
import "./BatchExport.css";

export function BatchExport({ connected, active }) {
    const [document, setDocument] = useState(null);
    const [collapsed, setCollapsed] = useState(false);
    const [preview, setPreview] = useState(null);
    const [folder, setFolder] = useState(null);
    const [quality, setQuality] = useState(7);
    const [format, setFormat] = useState("jpg");
    const [scale, setScale] = useState(100);
    const [convertSRGB, setConvertSRGB] = useState(true);
    const [working, setWorking] = useState(false);
    const [status, setStatus] = useState(null);
    const [reading, setReading] = useState(false);
    const [readError, setReadError] = useState("");
    const pending = useRef(0);
    const busy = useRef(false);
    const docId = document?.docId;
    const layers = document?.layers || [];
    const selectedCount = document?.selectedCount || 0;
    const ids = layers.map(layer => layer.id);
    const activeLayer = document?.layers.find(layer => layer.id === preview?.layerId);

    const readLayers = useCallback(async () => {
        if (busy.current) return;
        const request = ++pending.current;
        setReading(true);
        try {
            const next = await invoke("batchExport.list");
            if (request !== pending.current) return;
            setReadError("");
            setDocument(next);
            setPreview(previous => previous && previous.docId === next.docId && next.layers.some(layer => layer.id === previous.layerId) ? previous : null);
        } catch (error) {
            if (request !== pending.current) return;
            setDocument(null);
            setPreview(null);
            setReadError(error.message || String(error));
        } finally {
            if (request === pending.current) setReading(false);
        }
    }, []);

    useEffect(() => {
        if (!connected || !active) return;
        let timer;
        const refresh = () => {
            clearTimeout(timer);
            if (!busy.current) timer = setTimeout(readLayers, 100);
        };
        const listener = photoshop.action.addNotificationListener(["select", "open", "close", "delete", "make", "set"], refresh);
        window.addEventListener("focus", refresh);
        readLayers();
        return () => {
            ++pending.current;
            clearTimeout(timer);
            listener.remove();
            window.removeEventListener("focus", refresh);
        };
    }, [active, connected, readLayers]);

    async function showPreview(layerId) {
        busy.current = true;
        setWorking(true);
        try {
            const result = await invoke("batchExport.preview", { docId, layerId, format });
            setPreview({ docId, layerId, uri: result.uri });
        } catch (error) {
            setStatus({ text: error.message || String(error), error: true });
        } finally {
            busy.current = false;
            setWorking(false);
            readLayers();
        }
    }

    async function chooseFolder() {
        busy.current = true;
        setWorking(true);
        try {
            const picked = await invoke("storage.getFolder");
            if (picked) setFolder(picked);
        } catch (error) {
            setStatus({ text: error.message || String(error), error: true });
        } finally {
            busy.current = false;
            setWorking(false);
            readLayers();
        }
    }

    async function save() {
        busy.current = true;
        setWorking(true);
        setStatus(null);
        try {
            const target = folder || await invoke("storage.getFolder");
            if (!target) return;
            setFolder(target);
            setStatus({ text: `正在导出 0 / ${ids.length}` });
            const result = await exportLayersInHost({ docId, ids, selectedCount, folderToken: target.token, format, quality, scale, convertSRGB }, ({ extra }) => {
                if (extra) setStatus({ text: `正在导出 ${extra.done} / ${extra.total}` });
            });
            const text = `${result.cancelled ? "已取消。" : ""}已导出 ${result.files.length} 张 ${format.toUpperCase()}` +
                (result.failures.length ? `，${result.failures.length} 张失败。` : "。");
            setStatus({ text, error: result.failures.length > 0, failures: result.failures });
        } catch (error) {
            setStatus({ text: error.message || String(error), error: true });
        } finally {
            busy.current = false;
            setWorking(false);
            readLayers();
        }
    }

    const disabled = !connected || working || reading;
    const size = document ? `${Math.max(1, Math.round(document.width * scale / 100))} × ${Math.max(1, Math.round(document.height * scale / 100))} px` : "";

    return <section className="wfa-ps-tools-card wfa-batch-export" aria-labelledby="wfa-batch-export-title">
        <div className="wfa-ps-tools-heading wfa-batch-export-header">
            <div><h3 id="wfa-batch-export-title">批量导出</h3>
                {collapsed ? (document && <p>已选中 {selectedCount} 项 · 将导出 {layers.length} 张</p>)
                    : document ? <p className="wfa-batch-export-document" title={document.title}>{document.title}</p>
                    : <p>先在 Photoshop 图层面板选中要导出的图层或组。</p>}</div>
            <div className="wfa-batch-export-header-actions">
                {!collapsed && <button type="button" disabled={disabled} onClick={readLayers}>刷新选中项</button>}
                <button type="button" aria-expanded={!collapsed} aria-controls="wf-batch-export-content" onClick={() => setCollapsed(current => !current)}>
                    {collapsed ? "展开" : "收起"}
                </button>
            </div>
        </div>
        <div id="wf-batch-export-content" hidden={collapsed}>
        {readError && <p className="wfa-ps-tools-status" data-error role="status">{readError}</p>}
        {document && <div className="wfa-batch-export-body" aria-busy={reading}>
            <div className="wfa-batch-export-selection" role="status">
                <strong>Photoshop 已选中 {selectedCount} 项</strong>
                <p>{layers.length ? `将导出 ${layers.length} 张 · ${size}` : "请选中可独立导出的图层或组。"}</p>
                {selectedCount > layers.length && <p>其中 {selectedCount - layers.length} 项无法独立导出，例如调整层或剪贴层。</p>}
            </div>
            {layers.length > 0 && <details className="wfa-batch-export-assets">
                <summary>查看所选图层和预览</summary>
                    <ul aria-label="所选图层">
                        {layers.map(layer => <li key={layer.id} data-current={layer.id === preview?.layerId || undefined}>
                            <button type="button" aria-pressed={layer.id === preview?.layerId} disabled={disabled} onClick={() => showPreview(layer.id)}>
                                <span title={layer.name}>{layer.name}</span><small>{layer.group ? "组" : "图层"}</small>
                            </button>
                        </li>)}
                    </ul>
                {activeLayer && <figure className="wfa-batch-export-preview"><img src={preview.uri} alt={`预览 ${activeLayer.name}`} /></figure>}
            </details>}
            <fieldset disabled={disabled || !layers.length} className="wfa-batch-export-settings">
                <legend>统一导出设置</legend>
                <div className="wfa-batch-export-fields">
                    <div className="wfa-batch-export-options">
                        <label>格式 <select value={format} onChange={event => { setFormat(event.target.value); setPreview(null); }}>
                            <option value="jpg">JPG</option><option value="png">PNG</option>
                        </select></label>
                        <label>缩放 <select value={scale} onChange={event => setScale(Number(event.target.value))}>
                            {[100, 75, 50, 25].map(value => <option key={value} value={value}>{value}%</option>)}
                        </select></label>
                    </div>
                    {format === "jpg" && <div className="wfa-batch-export-quality"><label htmlFor="wf-batch-quality">JPG 品质</label>
                        <input id="wf-batch-quality" type="range" min="1" max="7" step="1" value={quality} onChange={event => setQuality(Number(event.target.value))} />
                        <output htmlFor="wf-batch-quality">{quality}</output></div>}
                    <label className="wfa-batch-export-color"><input type="checkbox" checked={convertSRGB} onChange={event => setConvertSRGB(event.target.checked)} /> 转换为 sRGB</label>
                    <div className="wfa-batch-export-folder"><button type="button" onClick={chooseFolder}>选择文件夹</button>
                        <span title={folder?.nativePath}>{folder ? folder.nativePath || folder.name : "导出时选择"}</span></div>
                    <button className="wfa-batch-export-save" type="button" onClick={save}>导出 {layers.length} 张 {format.toUpperCase()}</button>
                    <p className="wfa-batch-export-overwrite">同名文件会直接替换</p>
                </div>
            </fieldset>
        </div>}
        {status && <div className="wfa-ps-tools-status" data-error={status.error || undefined} role="status">
            <p>{status.text}</p>
            {status.failures?.length > 0 && <ul>{status.failures.map((failure, index) => <li key={index}>{failure.name} · {failure.detail}</li>)}</ul>}
        </div>}
        </div>
    </section>;
}
