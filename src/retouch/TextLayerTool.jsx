import React, { useEffect, useRef, useState } from "react";
import { invoke } from "../bridge/uxpBridge.js";

const POLL_MS = 3000;
const POLL_TIMES = 40;

function engineLabel(engine) {
    if (!engine) return "正在检查本地识别引擎…";
    if (!engine.installed) return "未安装识别引擎";
    if (!engine.running) return "引擎已安装，但没在运行";
    return "引擎就绪 · 离线识别";
}

export function TextLayerTool({ connected }) {
    const [engine, setEngine] = useState(null);
    const [busy, setBusy] = useState(false);
    const [checking, setChecking] = useState(false);
    const [status, setStatus] = useState("");
    const [error, setError] = useState(false);
    const [seconds, setSeconds] = useState(0);
    const lock = useRef(false);
    const poll = useRef(0);
    const ready = Boolean(engine && engine.installed && engine.running);

    useEffect(() => {
        if (!connected) return undefined;
        refresh();
        return () => { poll.current = 0; };
    }, [connected]);

    useEffect(() => {
        if (!busy) return undefined;
        const started = Date.now();
        setSeconds(0);
        const timer = setInterval(() => setSeconds(Math.round((Date.now() - started) / 1000)), 1000);
        return () => clearInterval(timer);
    }, [busy]);

    function say(text, isError = false) {
        setStatus(text);
        setError(isError);
    }

    async function readStatus() {
        const next = await invoke("textLayer.status");
        setEngine(next);
        return next;
    }

    async function refresh(quiet = false) {
        if (!connected || checking) return;
        setChecking(true);
        try {
            const next = await readStatus();
            if (!quiet) {
                say(next.installed
                    ? (next.running ? "引擎就绪，可以开始识别。" : "引擎已安装，点「启动引擎」把它跑起来。")
                    : "还没装引擎，点「安装识别引擎」从共享盘复制。",
                next.installed ? !next.running : true);
            }
        } catch (failure) {
            say(failure?.message || String(failure), true);
        } finally {
            setChecking(false);
        }
    }

    function watchInstall() {
        poll.current = POLL_TIMES;
        const tick = async () => {
            if (poll.current <= 0) return;
            poll.current -= 1;
            try {
                const next = await readStatus();
                if (next.installed && next.running) {
                    poll.current = 0;
                    say("引擎已就绪，可以开始识别。");
                    return;
                }
            } catch (_) { /* 复制期间查询失败属正常，继续等 */ }
            setTimeout(tick, POLL_MS);
        };
        setTimeout(tick, POLL_MS);
    }

    async function run(label, work) {
        if (lock.current) return;
        lock.current = true;
        setBusy(true);
        setError(false);
        say(label);
        try {
            await work();
        } catch (failure) {
            say(failure?.message || String(failure), true);
        } finally {
            lock.current = false;
            setBusy(false);
        }
    }

    function install() {
        run("正在打开安装窗口…", async () => {
            await invoke("textLayer.installEngine");
            say("安装窗口已打开，复制进度看那个窗口（约 600MB）。完成后这里会自动刷新。");
            watchInstall();
        });
    }

    function start() {
        run("正在启动识别引擎…", async () => {
            const result = await invoke("textLayer.startEngine");
            setEngine(current => ({ ...(current || {}), installed: true, running: true, version: result.version }));
            say("引擎已启动，可以开始识别。");
        });
    }

    function recognizeAll() {
        run("正在识别文字并重建图层…", async () => {
            const result = await invoke("textLayer.recognize", {});
            if (result?.cancelled) {
                say("已取消，文档没有改动。");
                return;
            }
            const ink = result.hasInk ? "含手写笔迹，请校对被隐藏的「原笔迹参考」。" : "";
            say(`已还原 ${result.blocks} 个文字层（${result.scope} ${result.width} × ${result.height}，用时 ${Math.max(1, Math.round(result.elapsedMs / 1000))} 秒）。${ink}`);
        });
    }

    function reselectFont() {
        run("正在准备字体窗口，请在弹出的窗口里选择…", async () => {
            const result = await invoke("textLayer.swapFont");
            if (result?.cancelled) {
                say("已取消，文字没有改动。");
                return;
            }
            say(`已把 ${result.count} 层换成 ${result.font}，可一次撤销。`);
        });
    }

    return <>
        <section className="wfa-retouch-card">
            <h2>图层文本识别</h2>
            <p className="wfa-retouch-hint">把图片里的文字重新变成可编辑的文字层：原字区域自动修补，新文字层按原位置、字号、颜色重建。</p>
            <p className="wfa-retouch-hint">有选区时只处理选区，没有选区则处理整张图；单次不超过 600 万像素、单边不超过 8000。</p>
            <div className="wfa-retouch-actions">
                <button className="wfa-retouch-primary" type="button" disabled={!connected || busy || !ready} onClick={recognizeAll}>
                    {busy ? `正在识别… ${seconds} 秒` : "一键还原文字"}
                </button>
                <button type="button" disabled={!connected || busy || !ready} onClick={reselectFont}>重选字体</button>
            </div>
            {!ready && <p className="wfa-retouch-hint">
                {engine && !engine.installed ? "先装本地识别引擎，装好后所有识别都在本机完成，图片不出电脑。"
                    : "引擎没在运行，点下方「启动引擎」。"}
            </p>}
            {status && <p role="status" data-error={error || undefined}>{status}</p>}
        </section>
        <section className="wfa-retouch-card">
            <div className="wfa-retouch-heading">
                <h2>本地引擎</h2>
                <span>{engineLabel(engine)}</span>
            </div>
            <fieldset className="wfa-text-engine">
                <legend>识别引擎状态</legend>
                <p className="wfa-retouch-hint">
                    {engine?.installed
                        ? `位置：${engine.engineDir}`
                        : "引擎是便携 Python + 文字识别与修补模型，安装包不带它，首次使用时从共享盘复制到本机。"}
                </p>
                <div className="wfa-retouch-actions">
                    {!engine?.installed && <button className="wfa-retouch-primary" type="button" disabled={!connected || busy} onClick={install}>安装识别引擎</button>}
                    {engine?.installed && !engine.running && <button className="wfa-retouch-primary" type="button" disabled={!connected || busy} onClick={start}>启动引擎</button>}
                    <button type="button" disabled={!connected || busy || checking} onClick={() => refresh()}>{checking ? "正在刷新…" : "刷新状态"}</button>
                    {engine?.installed && <button type="button" disabled={!connected || busy} onClick={() => invoke("textLayer.openFolder").catch(() => {})}>打开引擎目录</button>}
                </div>
            </fieldset>
        </section>
    </>;
}
