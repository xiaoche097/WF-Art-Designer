import { test } from "node:test";
import assert from "node:assert/strict";
import { libraryCatalog, libraryCategories } from "./catalog.js";
import { renderNanoPrompt } from "./nanoPrompts.js";

test("Nano templates have unique IDs and ready-to-use defaults", () => {
    const items = libraryCatalog.nano;
    assert.equal(new Set(items.map(item => item.id)).size, 49);
    assert.deepEqual(libraryCategories.nano.map(([id]) =>
        items.filter(item => item.category === id).length), [15, 15, 10, 9, 0]);
    for (const { text, template } of items) {
        assert.ok(template.inputs && text);
        assert.doesNotMatch(text, /{{.*?}}/);
    }
});

test("custom framing, ratio and subject are applied without changing template defaults", () => {
    const find = name => libraryCatalog.nano.find(item => item.name === name).template;
    const scene = find("万能参考图复刻");
    const text = renderNanoPrompt(scene, { frame: "细节特写", ratio: "9:16" });
    assert.match(text, /细节特写/);
    assert.match(text, /9:16/);
    assert.match(renderNanoPrompt(scene), /2:3/);
    const stripe = find("条纹宽度调整");
    assert.match(renderNanoPrompt(stripe, { target: "袖口", factor: 1.5 }), /1\.5.*袖口/);
    assert.match(renderNanoPrompt(stripe), /0\.7/);
});
