import React, { useEffect, useRef, useState } from "react";
import { RhSecureKeyField } from "../runninghub/ui/RhApiKeySettingsBlock.jsx";
import { usePersistedState } from "../hooks/usePersistedState.js";
import { fetchTextModels, GEMINI_IMAGES, isLocalTextGateway, OPENAI_IMAGES, runTextModel } from "./bananaApi.js";

const channels = ["Magpie", "Skills"];
const empty = { baseUrl: "http://127.0.0.1:3425/v1", apiKey: "", protocol: OPENAI_IMAGES, model: "", textGateway: true };

export function useTextChannel() {
    const [channel, select] = usePersistedState("wfa_text_channel", channels[0]);
    const [profiles, save] = usePersistedState("wfa_text_profiles", {});
    const profile = profiles?.[channel] || empty;
    const change = (key, value) => save(prev => ({ ...prev, [channel]: {
        ...(prev?.[channel] || empty), [key]: value,
        ...(key === "protocol" ? { model: "" } : {}),
        ...(key === "baseUrl" ? { model: "", apiKey: "" } : {}),
    } }));
    return { channel, select, profile, change };
}

export function useTextRequest(profile) {
    const [status, setStatus] = useState({ pending: false });
    const current = useRef(null);
    useEffect(() => {
        setStatus({ pending: false });
        return () => current.current?.abort();
    }, [profile.baseUrl, profile.apiKey, profile.protocol, profile.textGateway]);
    async function run(operation) {
        current.current?.abort();
        const controller = new AbortController();
        current.current = controller;
        setStatus({ pending: true });
        try {
            const value = await operation(controller.signal);
            if (!controller.signal.aborted) setStatus({ pending: false, value });
        } catch (error) {
            if (!controller.signal.aborted) setStatus({ pending: false, error: error.message });
        }
    }
    return { ...status, run, cancel() { current.current?.abort(); setStatus({ pending: false }); } };
}

export function TextChannelSettings({ connection }) {
    const { channel, select, profile, change } = connection;
    const request = useTextRequest(profile);
    const models = request.value || [];
    return <div className="rh-config-content banana-account-stack">
        <span className="rh-config-label">文本模型渠道 · LLM</span>
        <div className="rh-key-mode-switch" role="group" aria-label="文本模型渠道">
            {channels.map(name => <button key={name} type="button" className="rh-key-mode-btn"
                aria-pressed={channel === name} onClick={() => select(name)}>{name}</button>)}
        </div>
        <div className="rh-key-field-card banana-key-card is-active banana-provider-fields">
            <label className="banana-provider-field">API Base URL
                <input type="url" aria-label="文本 API Base URL" placeholder="https://api.example.com" value={profile.baseUrl}
                    onChange={event => change("baseUrl", event.target.value)} />
            </label>
            <div className="zhiying-segments" role="group" aria-label="文本接口格式">
                {[[OPENAI_IMAGES, "OpenAI 兼容"], [GEMINI_IMAGES, "Gemini 兼容"]].map(([id, label]) =>
                    <button key={id} type="button" aria-pressed={profile.protocol === id}
                        onClick={() => profile.protocol !== id && change("protocol", id)}>{label}</button>)}
            </div>
            <div className="banana-provider-field">{isLocalTextGateway(profile) ? "API Key（本机可留空）" : "API Key"}
                <RhSecureKeyField key={channel} inputLabel="文本 API Key" placeholder={isLocalTextGateway(profile) ? "本机网关无需密钥" : "填写当前文本渠道的 API Key"}
                    value={profile.apiKey} onValueChange={value => change("apiKey", value)} />
            </div>
            <div className="banana-provider-field">文本模型
                <div className="zhiying-model-actions">
                    <input aria-label="文本模型 ID" placeholder="手动填写模型 ID" value={profile.model}
                        onChange={event => change("model", event.target.value)} />
                    <button className="zhiying-fetch-models" type="button" disabled={request.pending}
                        onClick={() => request.run(signal => fetchTextModels(profile, signal))}>
                        {request.pending ? "拉取中…" : "拉取文本模型"}
                    </button>
                </div>
                {models.length > 0 && <select aria-label="可用文本模型" value={models.includes(profile.model) ? profile.model : ""} onChange={e => change("model", e.target.value)}>
                    <option disabled value="">选择文本模型（{models.length}）</option>
                    {models.map(id => <option key={id}>{id}</option>)}
                </select>}
                {request.error && <span role="alert" className="zhiying-model-error">{request.error}</span>}
                {channel === "Skills" && <label>技能指令
                    <textarea className="banana-prompt-textarea" placeholder="粘贴技能说明，发送时附在文字前面" value={profile.skill || ""}
                        onChange={e => change("skill", e.target.value)} />
                </label>}
                <span className="wfa-library-note">在织影主页展开「文本助手」发送文字。生图仍使用原图片供应商。</span>
            </div>
        </div>
    </div>;
}

export function TextAssistant({ connection, prompt, apply, settings }) {
    const { channel, profile } = connection;
    const [draft, setDraft] = useState("");
    const request = useTextRequest(profile);
    const ready = profile.baseUrl.trim() && (profile.apiKey.trim() || isLocalTextGateway(profile)) && profile.model.trim();
    return <details className="wfa-card wf-text-assistant">
        <summary>文本助手 · {channel}{profile.model && " / " + profile.model}</summary>
        <div className="wf-text-body">
            {ready ? <>
                {profile.skill?.trim() && <span>已启用 Skills，发送时会附带技能指令。</span>}
                <textarea aria-label="发送给文本模型的内容" className="banana-prompt-textarea"
                    placeholder="输入问题或提示词要求，仅发送此处的文字" value={draft} onChange={e => setDraft(e.target.value)} />
                <div className="zhiying-model-actions">
                    <button type="button" disabled={!prompt.trim() || request.pending}
                        onClick={() => setDraft("请优化以下生图提示词，保留原意和参考图顺序，只返回优化后的正文。\n\n" + prompt)}>带入当前提示词</button>
                    {request.pending ? <button type="button" onClick={request.cancel}>取消</button> :
                        <button type="button" className="zhiying-fetch-models" disabled={!draft.trim()}
                            onClick={() => request.run(signal => runTextModel(profile, [profile.skill?.trim(), draft].filter(Boolean).join("\n\n"), signal))}>发送</button>}
                </div>
                {request.error && <span role="alert" className="zhiying-model-error">{request.error}</span>}
                {request.value && <>
                    <div className="wf-text-response" role="status">{request.value}</div>
                    <div className="zhiying-model-actions">
                        <button type="button" onClick={() => apply(request.value)}>替换提示词</button>
                        <button type="button" onClick={() => apply([prompt.trimEnd(), request.value].filter(Boolean).join("\n\n"))}>追加到提示词</button>
                    </div>
                </>}
            </> : <span>请先配置网关并选择文本模型。</span>}
            <button type="button" className="rh-key-field-link-btn" onClick={settings}>配置文本渠道</button>
        </div>
    </details>;
}
