import React, { useCallback, useEffect, useRef, useState } from "react";
import { fetchProxy, invoke, isInWebView } from "../../bridge/uxpBridge.js";
import { PLUGIN_VERSION } from "../../pluginMeta.js";
import { comparePluginVersions, getInstalledPluginRelease, getLatestPluginRelease, PLUGIN_RELEASES_PAGE } from "../../utils/pluginReleases.js";
import { SettingsCard } from "./SettingsCard.jsx";

const REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const GITHUB_TIMEOUT_MS = 10000;

/* GitHub 在国内网络经常卡很久，给它一个明确上限，超时就只用共享盘结果 */
function withTimeout(promise, ms, label) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/* 共享盘是团队实际分发渠道：优先让本机 3217 服务扫盘（UXP 里 require('fs') 读不了 UNC），再回落宿主 */
const SHARE_AGENT_BASE = "http://127.0.0.1:3217";

async function shareAgent(pathname, init, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(SHARE_AGENT_BASE + pathname, Object.assign({ signal: controller.signal }, init || {}));
        if (!response.ok) return null;
        return await response.json().catch(() => null);
    } catch (_) {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

async function readShareFromAgent(versionHint) {
    const query = versionHint ? `?version=${encodeURIComponent(versionHint)}` : "";
    const info = await shareAgent("/check" + query, null, 8000);
    if (!info || info.ok !== true || !info.version || !info.installerPath) return null;
    return {
        tag: `v${info.version}`,
        version: info.version,
        installerUrl: null,
        installerPath: info.installerPath,
        size: Number(info.size) || 0,
        source: "share",
        viaAgent: true,
    };
}

async function readShareRelease(versionHint) {
    const fromAgent = await readShareFromAgent(versionHint);
    if (fromAgent) return fromAgent;
    try {
        const info = await invoke("pluginUpdate.shareRelease", versionHint ? { version: versionHint } : {});
        if (!info || !info.ok || !info.version || !info.installerPath) return null;
        return {
            tag: info.tag || `v${info.version}`,
            version: info.version,
            installerUrl: null,
            installerPath: info.installerPath,
            source: "share",
        };
    } catch (_) {
        return null;
    }
}

function newerOf(share, github) {
    if (share && !github) return share;
    if (!share) return github ? { ...github, source: "github" } : null;
    try {
        return comparePluginVersions(share.version, github.version) >= 0 ? share : { ...github, source: "github" };
    } catch (_) {
        return share;
    }
}

const SOURCE_TEXT = { share: "共享盘", github: "GitHub" };

export function PluginUpdateSettingsCard({ active }) {
    const [busy, setBusy] = useState("");
    const [message, setMessage] = useState("");
    const [download, setDownload] = useState(null);
    const [checkedAt, setCheckedAt] = useState(null);
    const lock = useRef(false);
    const downloadRef = useRef(null);
    const inPhotoshop = isInWebView();

    const rememberDownload = useCallback((release) => {
        downloadRef.current = release || null;
        setDownload(release || null);
    }, []);

    const openDownload = useCallback(async (release) => {
        if (!inPhotoshop) return;
        if (release.source === "share" && release.viaAgent) {
            const started = await shareAgent("/prepare", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ version: release.version }),
            }, 20000);
            if (!started || started.ok !== true) {
                setMessage(`共享盘复制启动失败：${(started && started.error) || "本机更新服务没响应（3217）"}，到 设置 → 本地服务 点【启动服务】后重试。`);
                return;
            }
            const total = Number(started.total) || 0;
            const formatMb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)}MB`;
            const deadline = Date.now() + 5 * 60 * 1000;
            let state = null;
            while (Date.now() < deadline) {
                await new Promise((resolve) => setTimeout(resolve, 700));
                state = await shareAgent("/progress", null, 4000);
                if (!state) continue;
                if (state.error) {
                    setMessage(`共享盘复制失败：${state.error}`);
                    return;
                }
                const percent = state.total ? Math.min(100, Math.round((state.copied / state.total) * 100)) : 0;
                setMessage(`正在从共享盘复制 v${release.version}：${percent}%（${formatMb(state.copied || 0)} / ${formatMb(total)}）`);
                if (state.done) break;
            }
            if (!state || !state.done) {
                setMessage(`共享盘复制超时，请稍后重试，或到共享盘 ${release.version} 目录手动运行安装包。`);
                return;
            }
            const run = await shareAgent("/run", { method: "POST" }, 8000);
            setMessage(`已从共享盘复制并启动 v${release.version} 安装包（${formatMb(total)}），按提示安装完成后重启 Photoshop。`);
            if (!run || run.ok !== true) setMessage(`安装包已复制完成，但自动启动失败，请手动运行：${state.dest || ""}`);
            return;
        }
        if (release.source === "share") {
            const result = await invoke("pluginUpdate.openShareInstaller", {
                installerPath: release.installerPath,
                version: release.version,
            });
            setMessage(`已从共享盘复制并启动 v${release.version} 安装包${result?.path ? `（${result.path}）` : ""}，按提示安装完成后重启 Photoshop。`);
            return;
        }
        await invoke("pluginUpdate.openInstallerDownload", release.tag);
        setMessage(`已打开 GitHub 上 v${release.version} 的下载。请运行下载的 EXE，安装后重启 Photoshop。`);
    }, [inPhotoshop]);

    const requestUpdate = useCallback(async (operation, selectedRelease) => {
        if (lock.current) return;
        lock.current = true;
        setBusy(operation);
        setMessage("");
        const target = selectedRelease || null;
        if (!target && operation !== "download") rememberDownload(null);
        try {
            if (operation === "download") {
                const release = target || downloadRef.current;
                if (!release) {
                    setMessage("请先检测更新，再点下载。");
                    return;
                }
                await openDownload(release);
                return;
            }

            const reinstall = operation === "reinstall";
            let github = null;
            let githubNote = "";
            setMessage(reinstall ? "正在查询共享盘安装包…" : "正在查询共享盘最新版…");
            const share = await readShareRelease(reinstall ? PLUGIN_VERSION : null);
            if (operation === "check") setCheckedAt(new Date());
            /* 共享盘已给出结果时，GitHub 只用来防止“共享盘落后”，且必须限时，不能把操作卡在查询里 */
            if (!share || reinstall) {
                if (!reinstall) setMessage("正在核对 GitHub 发布…");
                try {
                    github = reinstall
                        ? await withTimeout(getInstalledPluginRelease(PLUGIN_VERSION, fetchProxy), GITHUB_TIMEOUT_MS, "GitHub 查询超时")
                        : await withTimeout(getLatestPluginRelease(fetchProxy), GITHUB_TIMEOUT_MS, "GitHub 查询超时");
                } catch (error) {
                    if (reinstall && !share) throw error;
                    github = null;
                    githubNote = "（GitHub 查询超时，已用共享盘结果）";
                }
            }

            if (reinstall) {
                if (!share && !github) {
                    setMessage(`共享盘和 GitHub 都没有 v${PLUGIN_VERSION} 的安装包。`);
                    return;
                }
                const release = newerOf(share, github);
                if (!release) {
                    setMessage(`找不到 v${PLUGIN_VERSION} 的安装包。`);
                    return;
                }
                if (comparePluginVersions(release.version, PLUGIN_VERSION) !== 0) {
                    setMessage(`找到的版本 v${release.version} 与当前插件 v${PLUGIN_VERSION} 不一致，已停止。`);
                    return;
                }
                rememberDownload(release);
                setMessage(`已找到 v${release.version} 安装包（来源：${SOURCE_TEXT[release.source]}）${githubNote}。`);
                await openDownload(release);
                return;
            }

            if (!share && !github) {
                setMessage("共享盘不可达，GitHub 也查不到发布（或网络受限）。若共享盘在这台机器能打开，请到 设置 → 本地服务 点【启动服务】再试。");
                return;
            }
            const release = newerOf(share, github);
            const version = `v${release.version}`;
            const comparison = comparePluginVersions(release.version, PLUGIN_VERSION);

            if (inPhotoshop && comparison < 0) {
                setMessage(`最新可用版 ${version}（${SOURCE_TEXT[release.source]}）低于当前版本 v${PLUGIN_VERSION}。`);
                return;
            }
            if (operation === "check" && comparison <= 0) {
                setMessage(comparison === 0
                    ? `当前已是最新版本 v${PLUGIN_VERSION}（检查来源：${SOURCE_TEXT[release.source]}）${githubNote}。`
                    : `${version}（${SOURCE_TEXT[release.source]}）低于当前版本${githubNote}。`);
                return;
            }
            if (!release.installerUrl && release.source !== "share") {
                setMessage(`${version} 已发布，Windows 安装包尚未附上。`);
                return;
            }
            rememberDownload(release);
            const sourceNote = (share && github && release.source === "github" && comparePluginVersions(share.version, github.version) < 0)
                ? `（共享盘还停在 v${share.version}）`
                : "";
            setMessage(operation === "check"
                ? `发现新版本 ${version}，来源：${SOURCE_TEXT[release.source]}${sourceNote}${githubNote}。`
                : `已找到 ${version} 安装包，来源：${SOURCE_TEXT[release.source]}${sourceNote}${githubNote}。`);
            if (operation !== "check") await openDownload(release);
        } catch (error) {
            setMessage(error?.message || "操作失败，请稍后重试。");
        } finally {
            lock.current = false;
            setBusy("");
        }
    }, [inPhotoshop, openDownload, rememberDownload]);

    useEffect(() => {
        if (!active) return;
        const refresh = () => {
            if (document.visibilityState !== "hidden") requestUpdate("check");
        };
        refresh();
        const timer = setInterval(refresh, REFRESH_INTERVAL_MS);
        document.addEventListener("visibilitychange", refresh);
        return () => {
            clearInterval(timer);
            document.removeEventListener("visibilitychange", refresh);
        };
    }, [active, requestUpdate]);

    return (
        <SettingsCard cardClass="rh-config-card wfa-plugin-update" title="插件与更新">
            <div className="wfa-plugin-update-body">
                <span>当前{inPhotoshop ? "插件" : "预览"}版本 v{PLUGIN_VERSION}　更新优先走共享盘，连不上再用 GitHub</span>
                <div className="wfa-plugin-update-actions">
                    <button type="button" disabled={Boolean(busy)} onClick={() => requestUpdate("check")}>
                        {busy === "check" ? "检测中…" : "检测更新"}
                    </button>
                    <button type="button" disabled={Boolean(busy)} onClick={() => requestUpdate("install")}>
                        {busy === "install" ? "查询中…" : "安装插件"}
                    </button>
                    <button type="button" disabled={Boolean(busy) || !inPhotoshop} onClick={() => requestUpdate("reinstall")}>
                        {busy === "reinstall" ? "查询中…" : "重新安装插件"}
                    </button>
                </div>
                {message && <p role="status">{message}</p>}
                {checkedAt && <small>最近成功查询 {checkedAt.toLocaleTimeString()}</small>}
                {download && (inPhotoshop
                    ? (
                        <button type="button" disabled={Boolean(busy)} onClick={() => requestUpdate("download", download)}>
                            {download.source === "share" ? `从共享盘更新 v${download.version}（局域网复制）` : `下载 v${download.version} 安装包`}
                        </button>
                    )
                    : <a href={download.installerUrl} target="_blank" rel="noopener noreferrer">下载 v{download.version} 安装包</a>)}
                {!inPhotoshop && <a href={PLUGIN_RELEASES_PAGE} target="_blank" rel="noopener noreferrer">GitHub Releases</a>}
            </div>
        </SettingsCard>
    );
}
