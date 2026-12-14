import React, { useState } from "react";
import { getLibraryCategory, libraryCatalog, libraryCategories } from "./catalog.js";
import { nanoFields, renderNanoPrompt } from "./nanoPrompts.js";
import "./PromptLibrary.css";

const types = [["prompt", "提示词库"], ["style", "风格库"], ["nano", "Nanobanana3提示词"]];

function NanoOptions({ template, values, onChange }) {
    return <div className="wfa-nano-options">
        <strong>{template.inputs}</strong>
        {nanoFields.filter(field => template.body.includes("{{" + field.label + "}}")).map(({ key, label, options }) => {
            const update = event => onChange({ ...values, [key]: event.target.value });
            return <label key={key}>{label}
                {options ? <select value={values[key] ?? options[0]} onChange={update}>
                    {options.map(option => <option key={option}>{option}</option>)}
                </select> : key === "factor"
                    ? <input type="number" min="0.1" max="10" step="0.1" value={values.factor ?? "0.7"} onChange={update} />
                    : <input value={values.target ?? template.target ?? ""} onChange={update} />}
            </label>;
        })}
        <span className="wfa-library-note">建议思考强度{template.level === "high" ? "高" : "中"} · {template.extra}</span>
    </div>;
}

export function PromptLibrary({ onUse, existingPresets, stored, setStored }) {
    const [kind, setKind] = useState("prompt");
    const [category, setCategory] = useState(libraryCategories.prompt[0][0]);
    const [expanded, setExpanded] = useState(null);
    const [query, setQuery] = useState("");
    const [editor, setEditor] = useState(null);
    const [pendingDelete, setPendingDelete] = useState(null);
    const [notice, setNotice] = useState("");
    const [variables, setVariables] = useState({});
    const personal = Array.isArray(stored) ? stored : [];
    const presets = kind === "prompt" ? existingPresets.map(item => ({
        id: "preset-" + item.id, name: item.name, text: item.prompt, category: "preset",
    })) : [];
    const seen = new Set();
    const all = [
        ...personal.filter(item => item.kind === kind).map(item => ({ ...item, own: true, category: "personal" })),
        ...libraryCatalog[kind], ...presets,
    ].filter(item => {
        const key = item.template ? item.id : item.text.trim();
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
    const keyword = query.trim().toLocaleLowerCase();
    const categories = libraryCategories[kind].filter(([id]) => id !== "preset" || presets.length);
    const labels = Object.fromEntries(categories);
    const visible = all.filter(item => {
        const group = getLibraryCategory(item);
        return keyword
            ? [item.name, labels[group], item.text, item.tag, item.template?.inputs].some(value => value?.toLocaleLowerCase().includes(keyword))
            : group === category;
    });

    function changeKind(id) {
        if (id === kind) return;
        setKind(id);
        setCategory(libraryCategories[id][0][0]);
        setExpanded(null);
        setQuery("");
        setEditor(null);
        setPendingDelete(null);
        setNotice("");
    }

    function save(event) {
        event.preventDefault();
        const name = editor.name.trim();
        const text = editor.text.trim();
        if (!name || !text) return;
        const entry = { id: editor.id || `library-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, kind, name, text };
        setStored(value => [entry, ...(Array.isArray(value) ? value.filter(item => item.id !== entry.id) : [])]);
        setEditor(null);
        setQuery("");
        setCategory("personal");
        setNotice("已保存到我的收藏");
    }

    return <section className="wfa-prompt-library" aria-label="提示词与风格">
        <div className="wfa-library-toolbar">
            <div className="wfa-library-tabs" role="group" aria-label="库类型">
                {types.map(([id, label]) => <button key={id} type="button" aria-pressed={kind === id}
                    onClick={() => changeKind(id)}>
                    {label}
                </button>)}
            </div>
        </div>
        <div className="wfa-library-tools">
        <input className="wfa-library-search" type="search" value={query} aria-label="搜索提示词和风格"
            placeholder={kind === "style" ? "搜索全部风格分类" : "搜索全部提示词分类"}
            onChange={event => { setQuery(event.target.value); setExpanded(null); }} />
        <button type="button" className="wfa-library-add" onClick={() => {
            setEditor({ name: "", text: "" }); setNotice("");
        }}>{kind === "style" ? "新增风格" : "新增提示词"}</button>
        </div>
        <nav className="wfa-library-categories" aria-label="库内分类">
            {categories.map(([id, label]) => <button key={id} type="button"
                aria-pressed={!keyword && category === id} onClick={() => {
                    setCategory(id); setQuery(""); setExpanded(null); setPendingDelete(null);
                }}>{label}</button>)}
        </nav>
        {kind === "nano" ? <span className="wfa-library-note">展开可查看参考图顺序并调整模板。「使用」将正文追加到织影提示词。</span> : <details className="wfa-library-guide">
            <summary>Skills Wiki · 提示词用法</summary>
            <ul>
                <li>先确定任务与交付画面，例如白底主图、SKU 换色或材质特写。</li>
                <li>编辑参考图时，写清修改范围及要保留的文字、纹理和背景。</li>
                <li>再选一个风格，补充光线、色调或构图。效果合适时可保存到收藏。</li>
                <li>双图编辑按模板顺序添加参考图。场景复刻从主体、风格、镜头、环境、光照五项提炼。</li>
            </ul>
        </details>}
        {editor && <form className="wfa-library-card wfa-library-form" onSubmit={save}>
            <label>名称<input autoFocus required maxLength={60} value={editor.name}
                onChange={event => setEditor({ ...editor, name: event.target.value })} /></label>
            <label>内容<textarea required rows={4} maxLength={8000} value={editor.text}
                onChange={event => setEditor({ ...editor, text: event.target.value })} /></label>
            <div className="wfa-library-actions">
                <button type="button" onClick={() => setEditor(null)}>取消</button>
                <button className="wfa-library-use" type="submit" disabled={!editor.name.trim() || !editor.text.trim()}>保存</button>
            </div>
        </form>}
        {notice && <p role="status" className="wfa-library-note">{notice}</p>}
        <div className="wfa-library-list" aria-label={keyword ? "搜索结果" : labels[category]}>
            {visible.map(item => {
                const rowId = (item.own ? "own-" : "") + item.id;
                const open = expanded === rowId;
                const values = variables[rowId] || {};
                const text = item.template ? renderNanoPrompt(item.template, values) : item.text;
                return <article key={rowId} className="wfa-library-card">
                    <header>
                        <div><h2>{item.name}</h2><span className="wfa-library-note">{keyword ? labels[getLibraryCategory(item)] : (item.tag || labels[getLibraryCategory(item)])}</span></div>
                        <button type="button" className="wfa-library-use" aria-label={`使用 ${item.name}`}
                            onClick={() => onUse(text)}>使用</button>
                    </header>
                    {open && item.template && <NanoOptions template={item.template} values={values}
                        onChange={next => setVariables(current => ({ ...current, [rowId]: next }))} />}
                    <p id={`library-text-${rowId}`} className={open ? "" : "wfa-library-snippet"}>{text}</p>
                    <div className="wfa-library-actions">
                        <button type="button" aria-expanded={open} aria-controls={`library-text-${rowId}`}
                            onClick={() => setExpanded(open ? null : rowId)}>{open ? "收起全文" : item.template ? "查看与调整" : "查看全文"}</button>
                        {item.template && <button type="button" onClick={() => {
                            setEditor({ name: item.name, text }); setNotice("");
                        }}>另存到收藏</button>}
                        {item.own && <>
                        <button type="button" onClick={() => { setEditor(item); setPendingDelete(null); }}>编辑</button>
                        {pendingDelete === item.id ? <>
                            <button type="button" onClick={() => setPendingDelete(null)}>取消删除</button>
                            <button type="button" onClick={() => {
                                setStored(items => items.filter(entry => entry.id !== item.id));
                                if (editor?.id === item.id) setEditor(null);
                                setPendingDelete(null);
                                setNotice("已删除收藏");
                            }}>确认删除</button>
                        </> : <button type="button" onClick={() => setPendingDelete(item.id)}>删除</button>}
                        </>}
                    </div>
                </article>;
            })}
            {!visible.length && <p className="wfa-library-note" role="status">{keyword ? "没有找到匹配的条目。" : "该分类暂无条目。"}</p>}
        </div>
    </section>;
}
