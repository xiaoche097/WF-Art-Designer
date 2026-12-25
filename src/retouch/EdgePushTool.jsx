import React, { useEffect, useRef, useState } from "react";
import { invoke } from "../bridge/uxpBridge.js";
import { findEdgeGarmentEvidence } from "./clothMask.js";

function encodeEvidence(bytes) {
    if (bytes.toBase64) return bytes.toBase64();
    let binary = "";
    for (let index = 0; index < bytes.length; index += 8192) {
        binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
    }
    return btoa(binary);
}

const decode = value => Uint8ClampedArray.from(atob(value), char => char.charCodeAt(0));
const validReach = value => Number.isInteger(value) && value >= 1 && value <= 16;

function EdgePreview({ preview }) {
    const ref = useRef(null);
    useEffect(() => {
        const { marked, width, height } = preview;
        ref.current.getContext("2d").putImageData(new ImageData(decode(marked), width, height), 0, 0);
    }, [preview]);
    return <canvas ref={ref} width={preview.width} height={preview.height} role="img" aria-label="检测到的色边" />;
}

export function EdgePushTool({ connected }) {
    const [reach, setReach] = useState(5);
    const [pushAmount, setPushAmount] = useState(1.5);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState("");
    const [error, setError] = useState(false);
    const [preview, setPreview] = useState(null);
    const lock = useRef(false);

    const pushStep = Number(pushAmount);
    const pushValid = Number.isFinite(pushStep) && pushStep >= 0.2 && pushStep <= 5;

    async function run(work) {
        if (lock.current) return;
        lock.current = true;
        setBusy(true);
        setError(false);
        try {
            await work();
        } catch (failure) {
            setError(true);
            setStatus(failure?.message || String(failure));
        } finally {
            lock.current = false;
            setBusy(false);
        }
    }

    async function apply(id) {
        setStatus("正在局部修复边缘…");
        const result = await invoke("edgePush.apply", { id });
        setPreview(null);
        const review = result.reviewCount ? `另有 ${result.reviewCount} 个白边像素待复查，可重新检测查看。` : "";
        const changes = [result.count ? `外推 ${result.count} 个像素` : "",
            result.fringeCount ? `推移 ${result.fringeCount} 个白边像素，修复层在组内原图拷贝正上方` : ""].filter(Boolean);
        const merge = result.fringeCount ? "确认后可将修复层向下合并到原图拷贝。" : "";
        setStatus(`已${changes.join("，")}。${merge}可在 Photoshop 中一次撤销。${review}`);
    }

    function runPush(dir) {
        return run(async () => {
            setStatus(dir < 0 ? "正在沿蒙版边界向内收缩…" : "正在沿蒙版边界向外扩展…");
            const result = await invoke("edgePush.normalPush", { dir, amount: pushStep });
            if (!result.changed) {
                setStatus("边缘无需更改（幅度太小，或已处理过）。");
                return;
            }
            const verb = dir < 0 ? "向内收缩" : "向外扩展";
            setStatus(`已${verb} ${pushStep} px，改动 ${result.changed} 个像素。可在 Photoshop 中一次撤销。`);
        });
    }

    function detect(autoApply) {
        return run(async () => {
            setPreview(null);
            setStatus("正在读取调色组和原图…");
            const source = await invoke("edgePush.read");
            setStatus("正在识别服装并检查蒙版边界附近的色边…");
            const evidence = await findEdgeGarmentEvidence({
                width: source.width, height: source.height, pixels: decode(source.original),
            });
            const detected = await invoke("edgePush.detect", { id: source.id, encoded: encodeEvidence(evidence), reach });
            setPreview({ id: source.id, width: source.width, height: source.height, ...detected });
            if (autoApply && (detected.count || detected.fringeCount)) {
                await apply(source.id);
                return;
            }
            const area = source.hasSelection ? "选区内" : "全图";
            if (!detected.count && !detected.fringeCount && !detected.reviewCount) {
                setStatus(`${area}未检测到符合条件的漏色边或白边。`);
                return;
            }
            const repairable = detected.count + detected.fringeCount;
            const orange = repairable ? `橙色 · ${repairable} 个可修复像素` : "";
            const purple = detected.reviewCount ? `紫色 · ${detected.reviewCount} 个待复查白边像素` : "";
            const result = [source.groupName, area, orange, purple].filter(Boolean).join(" · ");
            setStatus(autoApply && !repairable ? `${result}。本次没有可自动修复的像素。` : result);
        });
    }

    return <section className="wfa-retouch-card">
        <h2>自动推边</h2>
        <p className="wfa-retouch-hint">选中带蒙版的调色组或组内图层，原图像素层放在组正下方。可用 Photoshop 选区限制检测范围。</p>
        <label className="wfa-retouch-field">
            最大外推距离（原图像素）
            <input type="number" min="1" max="16" step="1" value={reach} disabled={busy}
                onChange={event => { setReach(event.target.value === "" ? "" : Number(event.target.value)); setPreview(null); setStatus(""); }} />
        </label>
        <div className="wfa-retouch-actions">
            <button type="button" disabled={!connected || busy || !validReach(reach)}
                onClick={() => detect(false)}>检测边缘</button>
            <button className="wfa-retouch-primary" type="button" disabled={!connected || busy || !validReach(reach)}
                onClick={() => detect(true)}>一键检测并修复</button>
        </div>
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
        {preview && <>
            <EdgePreview preview={preview} />
            {(preview.count > 0 || preview.fringeCount > 0) && <button type="button" disabled={busy} onClick={() => run(() => apply(preview.id))}>应用检测结果</button>}
        </>}
    </section>;
}
