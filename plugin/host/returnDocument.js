// Resolve inside executeAsModal, after generation and any earlier placements.
export async function withReturnDocument(app, docId, select, place) {
    const documents = Array.from(app.documents || []);
    if (!documents.length) throw Error("没有打开的 Photoshop 文档，请打开文档后点击贴回");
    const active = app.activeDocument;
    const source = documents.find(doc => doc.id === Number(docId));
    const target = source || active;
    if (!target) throw Error("没有打开的 Photoshop 文档，请打开文档后点击贴回");
    const restore = active && active.id !== target.id;
    try {
        if (active?.id !== target.id) await select(target.id);
        if (app.activeDocument?.id !== target.id) throw Error("无法激活回图文档，请稍后重试贴回");
        return await place(!source);
    } finally {
        if (restore && app.activeDocument?.id !== active.id) {
            try { await select(active.id); }
            catch (error) { console.warn("恢复原先显示的文档失败", error); }
        }
    }
}
