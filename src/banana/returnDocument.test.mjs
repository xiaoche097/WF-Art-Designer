import { test } from "node:test";
import assert from "node:assert/strict";
import { withReturnDocument } from "../../plugin/host/returnDocument.js";

function setup() {
    const a = { id: 41, name: "same.psd" };
    const b = { id: 52, name: "same.psd" };
    const app = { documents: [a, b], activeDocument: b };
    const select = async id => { app.activeDocument = app.documents.find(doc => doc.id === id); };
    return { a, b, app, select };
}

test("return targets the captured ID and restores the document being edited", async () => {
    const { a, b, app, select } = setup();
    await withReturnDocument(app, a.id, select, async fallback => {
        assert.equal(app.activeDocument, a);
        assert.equal(fallback, false);
    });
    assert.equal(app.activeDocument, b);
});

test("a closed source uses the active document at placement time and drops the old rectangle", async () => {
    const { a, b, app } = setup();
    app.documents = [b];
    const target = await withReturnDocument(app, a.id, assert.fail, fallback => [app.activeDocument.id, fallback]);
    assert.deepEqual(target, [52, true]);
});

test("no documents means wait for manual placement, without invalidating captured ID", async () => {
    const { a, b, app, select } = setup();
    app.documents = [];
    app.activeDocument = null;
    await assert.rejects(withReturnDocument(app, a.id, select, assert.fail), /没有打开的 Photoshop 文档/);
    app.documents = [b];
    app.activeDocument = b;
    assert.equal(await withReturnDocument(app, a.id, select, fallback => fallback), true);
});

test("failed activation cannot place into the wrong open document", async () => {
    const { a, app } = setup();
    await assert.rejects(withReturnDocument(app, a.id, async () => {}, assert.fail), /无法激活/);
});

test("a placement failure restores focus without replaying the place operation", async () => {
    const { a, b, app, select } = setup();
    let writes = 0;
    await assert.rejects(withReturnDocument(app, a.id, select, async () => {
        writes++;
        throw Error("placement failed");
    }), /placement failed/);
    assert.equal(app.activeDocument, b);
    assert.equal(writes, 1);
});
