import React, { useCallback, useEffect, useRef, useState } from "react";
import { invoke, isInWebView } from "../../bridge/uxpBridge.js";
import { SettingsCard } from "./SettingsCard.jsx";

const DEFAULT_RELAY = { baseUrl: "http://172.21.13.26:3000/api", fileBase: "http://172.21.13.26:10000" };

function Dot({ on }) {
    return <span className={`wfa-local-service-dot${on ? " is-on" : ""}`} aria-hidden="true" />;
}

export function LocalServiceSettingsCard({ active }) {
    const [status, setStatus] = useState(null);
    const [busy, setBusy] = useState("");
    const [message, setMessage] = useState("");
    const [form, setForm] = useState({ baseUrl: DEFAULT_RELAY.baseUrl, fileBase: DEFAULT_RELAY.fileBase, username: "", password: "" });
    const inPhotoshop = isInWebView();
    const autoStarted = useRef(false);

    const refresh = useCallback(async () => {
        try {
            const info = await invoke("localService.status");
            setStatus(info || null);
            if (info) {
                setForm((prev) => ({
                    ...prev,
                    baseUrl: info.relay?.baseUrl || prev.baseUrl,
                    fileBase: prev.fileBase || DEFAULT_RELAY.fileBase,
                    username: info.relay?.username || prev.username,
                }));
            }
        } catch (error) {
            setStatus({ ok: false, error: String((error && error.message) || error) });
        }
    }, []);

    useEffect(() => {
        if (!active || !inPhotoshop) return;
        refresh();
        const timer = setInterval(() => {
            if (document.visibilityState !== "hidden") refresh();
        }, 15000);
        return () => clearInterval(timer);
    }, [active, inPhotoshop, refresh]);

    /* 安装过服务但没自动起来（静默安装/刚开机）时，打开设置页顺手拉一次，只尝试一遍 */
    useEffect(() => {
        if (!active || !inPhotoshop || autoStarted.current) return;
        if (!status || status.relay?.running) return;
        autoStarted.current = true;
        invoke("localService.start").catch(() => { });
        setTimeout(() => refresh(), 4000);
    }, [active, inPhotoshop, status, refresh]);

    /* React 16 会把事件对象池化回收，放在 setState 更新器里再读 e.target.value 会拿到 null，
       所以先把值取出来再进更新器 */
    const changeField = (name) => (event) => {
        const value = event.target.value;
        setForm((prev) => ({ ...prev, [name]: value }));
    };

    const run = useCallback(async (method, payload) => {
        if (busy) return;
        setBusy(method);
        setMessage("");
        try {
            const result = await invoke(method, payload || {});
            if (result && result.ok === false) {
                setMessage(result.error || "操作失败");
            } else if (result && result.note) {
                setMessage(result.note);
            } else if (method === "localService.relayConfig") {
                setMessage(`账号已保存${result && result.username ? `（${result.username}）` : ""}，登录校验通过。织影供应商用 http://127.0.0.1:8791 拉模型，API Key 留空即可。`);
                setForm((prev) => ({ ...prev, password: "" }));
            }
            await refresh();
        } catch (error) {
            setMessage(String((error && error.message) || error));
        } finally {
            setBusy("");
        }
    }, [busy, refresh]);

    const relayOn = !!status?.relay?.running;
    const erpOn = !!status?.erp?.running;
    const installed = !!status?.installed;
    const tokenOn = status?.relay?.token === "set";

    return (
        <SettingsCard cardClass="rh-config-card wfa-local-service" title="本地服务">
            <div className="wfa-local-service-body">
                <div className="wfa-local-service-row">
                    <div className="wfa-local-service-name">
                        <Dot on={relayOn} />
                        <span>织影中转</span>
                        <small>127.0.0.1:8791</small>
                    </div>
                    <div className="wfa-local-service-state">
                        {relayOn ? (tokenOn ? "已运行 · 已登录" : "已运行 · 未登录") : "未运行"}
                    </div>
                </div>
                <div className="wfa-local-service-row">
                    <div className="wfa-local-service-name">
                        <Dot on={erpOn} />
                        <span>ERP 登录态同步</span>
                        <small>127.0.0.1:3215</small>
                    </div>
                    <div className="wfa-local-service-state">{erpOn ? "已运行" : "未运行"}</div>
                </div>

                {status && !installed && !relayOn && !erpOn && (
                    <p className="wfa-local-service-hint">本机还没安装服务文件，请用 2.4.75 及以上的安装包重装一次插件。</p>
                )}

                <div className="wfa-plugin-update-actions">
                    <button type="button" disabled={Boolean(busy) || !inPhotoshop} onClick={() => run("localService.start")}>
                        {busy === "localService.start" ? "启动中…" : "启动服务"}
                    </button>
                    <button type="button" disabled={Boolean(busy) || !inPhotoshop} onClick={() => run("localService.stop")}>
                        停止服务
                    </button>
                    <button type="button" disabled={Boolean(busy) || !inPhotoshop} onClick={() => refresh()}>刷新状态</button>
                    <button type="button" disabled={Boolean(busy) || !inPhotoshop} onClick={() => run("localService.openFolder")}>
                        打开目录
                    </button>
                </div>

                <div className="wfa-local-service-form">
                    <div className="input-row">
                        <label htmlFor="wfa-relay-base">中转上游地址</label>
                        <input
                            id="wfa-relay-base"
                            className="settings-textfield"
                            value={form.baseUrl}
                            spellCheck={false}
                            onChange={changeField("baseUrl")}
                            placeholder="http://172.21.13.26:3000/api"
                        />
                    </div>
                    <div className="input-row">
                        <label htmlFor="wfa-relay-file">文件服务地址</label>
                        <input
                            id="wfa-relay-file"
                            className="settings-textfield"
                            value={form.fileBase}
                            spellCheck={false}
                            onChange={changeField("fileBase")}
                            placeholder="http://172.21.13.26:10000"
                        />
                    </div>
                    <div className="input-row">
                        <label htmlFor="wfa-relay-user">织影账号</label>
                        <input
                            id="wfa-relay-user"
                            className="settings-textfield"
                            value={form.username}
                            autoComplete="off"
                            spellCheck={false}
                            onChange={changeField("username")}
                            placeholder="填你自己的织影账号"
                        />
                    </div>
                    <div className="input-row">
                        <label htmlFor="wfa-relay-pass">密码</label>
                        <input
                            id="wfa-relay-pass"
                            className="settings-textfield"
                            type="password"
                            value={form.password}
                            autoComplete="new-password"
                            onChange={changeField("password")}
                            placeholder={relayOn && tokenOn ? "已登录，留空表示不改密码" : "账号密码只保存在本机 config.json"}
                        />
                        <span className="helper-text">保存后立即用该账号登录织影校验，失败会保留配置并提示原因。</span>
                    </div>
                    <button
                        type="button"
                        className="wfa-local-service-save"
                        disabled={Boolean(busy) || !inPhotoshop || !relayOn || !form.username}
                        onClick={() => run("localService.relayConfig", form)}
                    >
                        {busy === "localService.relayConfig" ? "保存并校验中…" : "保存账号并校验登录"}
                    </button>
                </div>

                {message && <p role="status">{message}</p>}
                {status?.dir && <small>服务目录 {status.dir}</small>}
            </div>
        </SettingsCard>
    );
}
