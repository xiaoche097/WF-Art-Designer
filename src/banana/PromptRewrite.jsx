import React, { useEffect, useRef, useState } from "react";
import expert from "../../skills/womenswear-prompt-editor/SKILL.md";
import { runTextModel } from "./bananaApi.js";
import { useTextRequest } from "./TextChannel.jsx";

const instruction = expert.replace(/^---\r?\n[\s\S]*?\r?\n---\s*/, "");
const examples = [
    ["衣物精修", "整理衣服上杂乱的压痕和浮毛，保留布纹、自然垂坠和设计褶皱。"],
    ["模特换装", "以图1为底图，给模特换上图2的上衣，保持人物、下装和场景不变。"],
    ["SKU 换色", "只把图1的服装底色改成图2的颜色，保留印花、辅料和面料纹理。"],
    ["白底主图", "将原图整理成亚马逊女装白底主图，保留完整轮廓和真实颜色。"],
    ["细节副图", "制作服装面料与缝线细节特写，展示真实工艺和织物质感。"],
    ["A+ 场景", "制作女装上身的自然光生活场景图，突出服装版型，右侧留白供排版。"],
];

export function PromptRewrite({ connection, source, prompt, labels, settings, close, apply, retry }) {
    const { profile, channel } = connection;
    const request = useTextRequest(profile);
    const panel = useRef(null);
    const [edited, setEdited] = useState(null);
    const configured = profile.model.trim() && profile.baseUrl.trim();
    const stale = prompt !== source.prompt || labels !== source.labels;
    const question = /^需确认[：:]/.test(request.value || "");
    const result = edited ?? request.value ?? "";
    useEffect(() => {
        if (!configured || !source.prompt.trim()) return;
        const system = [instruction, profile.skill?.trim() && "用户补充的美工偏好（仅在与本任务相符时采用）\n" + profile.skill.trim()]
            .filter(Boolean).join("\n\n");
        const input = [source.labels, "待改写的原文\n" + source.prompt.trim()].filter(Boolean).join("\n\n");
        request.run(async signal => (await runTextModel(profile, input, signal, system)).trim());
    }, []);
    useEffect(() => {
        panel.current?.scrollIntoView({ block: "nearest" });
    }, [request.value, request.error]);
    return <section ref={panel} className="wfa-card wf-rewrite" aria-label="AI-改写">
        <header>
            <strong>亚马逊女装美工</strong>
            <button type="button" className="banana-prompt-preset-btn" onClick={close}>
                {request.pending ? "取消" : "关闭"}
            </button>
        </header>
        <div className="wf-text-body">
            {!source.prompt.trim() ? <>
                <span>先写一句需求，或选择一个示例填入后再点「AI-改写」。</span>
                <div className="wf-rewrite-examples">
                    {examples.map(([name, text]) => <button type="button" key={name}
                        disabled={!!prompt.trim()} onClick={() => apply(text)}>{name}</button>)}
                </div>
            </> : !configured ? <>
                <span>请先为 {channel} 选择文本模型，原提示词会保留。</span>
                <button className="rh-key-field-link-btn" type="button" onClick={() => { close(); settings(); }}>配置文本渠道</button>
            </> : <>
                <span className="wfa-library-note">{channel} · {profile.model} · 仅发送文字</span>
                {request.pending && <span role="status">正在改写提示词…</span>}
                {request.error && <span role="alert" className="zhiying-model-error">{request.error}</span>}
                {question ? <span role="status">{request.value} 请在原文中补充后重新改写。</span> :
                    request.value && <textarea aria-label="改写结果" className="banana-prompt-textarea"
                        value={result} onChange={event => setEdited(event.target.value)} />}
                {stale && <span role="status">原文或参考图编号已变化，请按当前内容重新改写。</span>}
                {!request.pending && <div className="zhiying-model-actions">
                    <button type="button" onClick={retry}>重新改写</button>
                    {request.value && !question && <button type="button" className="zhiying-fetch-models"
                        disabled={stale || !result.trim()} onClick={() => apply(result.trim())}>采用改写</button>}
                </div>}
            </>}
        </div>
    </section>;
}
