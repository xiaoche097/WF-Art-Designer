import React, { useRef, useState } from "react";

// Task 1 keeps the existing persisted fields. Additional drafts live only in this panel session.
export function useTaskPages() {
    const [enabled, setEnabled] = useState(false);
    const [active, select] = useState(1);
    const [extras, update] = useState([]);
    const sequence = useRef(1);
    const id = enabled ? active : 1;
    const current = extras.find(page => page.id === id);
    function updateField(name, value) {
        update(pages => pages.map(page => page.id !== id ? page : {
            ...page, [name]: typeof value === "function" ? value(page[name]) : value,
        }));
    }
    function field(name, primary) {
        return current ? [current[name], value => updateField(name, value)] : primary;
    }
    function add(settings) {
        const next = ++sequence.current;
        update(pages => [...pages, { ...settings, id: next, prompt: "", main: null, refs: {}, mask: null, status: "" }]);
        select(next);
    }
    function remove() {
        if (!current) return;
        update(pages => pages.filter(page => page.id !== id));
        select(1);
    }
    return { id, enabled, setEnabled, extras, current, field, updateField, select, add, remove };
}

export function TaskStrip({ pages, locked, runs, main, add, remove }) {
    const [confirm, setConfirm] = useState(null);
    if (!pages.enabled) return null;
    return <div className="banana-task-strip">
        <div className="banana-task-tabs" role="group" aria-label="织影任务">
            {[1, ...pages.extras.map(page => page.id)].map(id => {
                const count = runs.filter(run => run.workspaceId === id && run.status === "running").length;
                return <button key={id} type="button" disabled={locked} aria-pressed={id === pages.id}
                    onClick={() => { setConfirm(null); pages.select(id); }}>
                    任务 {id}{count > 0 && <small> · 运行中 {count}</small>}
                </button>;
            })}
            <button type="button" className="banana-task-new" disabled={locked}
                onClick={() => { setConfirm(null); add(); }}>＋ 新任务</button>
        </div>
        <div className="banana-task-source">
            <span title={main?.docName}>{main?.docId ? "图 1 回到 " + (main.docName || "文档 #" + main.docId) : "捕获图 1 后绑定回图文档"}</span>
            {pages.current && (confirm === pages.id ? <>
                <button type="button" onClick={() => setConfirm(null)}>取消</button>
                <button type="button" disabled={locked} onClick={() => { setConfirm(null); remove(); }}>确认移除</button>
            </> : <button type="button" disabled={locked} title="移除此草稿，不取消已提交的任务"
                onClick={() => setConfirm(pages.id)}>移除草稿</button>)}
        </div>
        {confirm === pages.id && <small>移除本页的图片和提示词，已提交的任务继续运行。</small>}
    </div>;
}
