import React, { useRef, useState } from "react";
import { invoke } from "../bridge/uxpBridge.js";

export function EdgePushTool({ connected }) {
    const [pushAmount, setPushAmount] = useState(1.5);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState("");
    const [error, setError] = useState(false);
    const lock = useRef(false);

    const pushStep = Number(pushAmount);
    const pushValid = Number.isFinite(pushStep) && pushStep >= 0.2 && pushStep <= 5;

    async function runPush(dir) {
        if (lock.current) return;
        lock.current = true;
        setBusy(true);
        setError(false);
        try {
            setStatus(dir < 0 ? "正在沿蒙版边界向内收缩…" : "正在沿蒙版边界向外扩展…");
            const result = await invoke("edgePush.normalPush", { dir, amount: pushStep });
            if (!result.changed) {
                setStatus("边缘无需更改（幅度太小，或已处理过）。");
                return;
            }
            const verb = dir < 0 ? "向内收缩" : "向外扩展";
            setStatus(`已${verb} ${pushStep} px，改动 ${result.changed} 个像素。可在 Photoshop 中一次撤销。`);
        } catch (failure) {
            setError(true);
            setStatus(failure?.message || String(failure));
        } finally {
            lock.current = false;
            setBusy(false);
        }
    }

    return <section className="wfa-retouch-card">
        <h2>推边</h2>
        <fieldset className="wfa-edge-normal">
            <legend>法线推边 · 清理贴边杂色</legend>
            <p className="wfa-retouch-hint">选中调色组内的像素层，沿蒙版边界向内/外推像素，不动蒙版。</p>
            <div className="wfa-retouch-actions">
                <label className="wfa-retouch-field">
                    推边幅度（原图像素）
                    <input type="number" min="0.2" max="5" step="0.5" value={pushAmount} disabled={busy}
                        onChange={event => { setPushAmount(event.target.value === "" ? "" : Number(event.target.value)); setStatus(""); }} />
                </label>
            </div>
            <div className="wfa-retouch-actions">
                <button type="button" disabled={!connected || busy || !pushValid} onClick={() => runPush(-1)}>向内收缩</button>
                <button type="button" disabled={!connected || busy || !pushValid} onClick={() => runPush(1)}>向外扩展</button>
            </div>
        </fieldset>
        {status && <p role="status" data-error={error || undefined}>{status}</p>}
    </section>;
}
