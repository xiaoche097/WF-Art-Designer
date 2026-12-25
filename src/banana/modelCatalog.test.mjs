import test from "node:test";
import assert from "node:assert/strict";
import { editModelSource, saveModelCatalog } from "./modelCatalog.js";

const profile = { protocol: "openai", baseUrl: "https://example.com", model: "a" };
const result = {
    models: ["a", "b"], byModel: { b: { ratios: ["3:4"], sizes: ["2K"] } },
    modelNames: { b: "B" }, excludedModels: ["text"],
};

test("保存完整模型目录，选择单个模型及重载后保留参数", () => {
    const saved = saveModelCatalog(profile, profile, { ...result, pending: true, endpointLabel: "test" });
    const restored = JSON.parse(JSON.stringify(editModelSource(saved, "model", "b")));
    assert.equal(restored.model, "b");
    assert.deepEqual(restored.modelCatalog, result);
});

test("空目录不覆盖已有目录，有效的新列表允许移除下架模型", () => {
    const saved = saveModelCatalog(profile, profile, result);
    assert.equal(saveModelCatalog(saved, profile, { models: [] }), saved);
    assert.deepEqual(saveModelCatalog(saved, profile, { models: ["a"] }).modelCatalog.models, ["a"]);
});

test("变更服务地址、协议或账号后不复用旧目录，也不接受旧请求", () => {
    const saved = saveModelCatalog(profile, profile, result);
    for (const key of ["baseUrl", "protocol", "apiKey"]) {
        const changed = editModelSource(saved, key, "changed");
        assert.equal(changed.modelCatalog, undefined);
        assert.equal(saveModelCatalog(changed, saved, result), changed);
    }
});
