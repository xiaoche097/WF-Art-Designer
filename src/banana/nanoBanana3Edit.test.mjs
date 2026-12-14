import assert from "node:assert/strict";
import { test } from "node:test";
import { runBananaImage } from "./bananaApi.js";

const config = { baseUrl: "https://provider.example/v1", protocol: "openai", apiKey: "test-key" };
const task = { model: "gemini-nano-banana-3", prompt: "改成蓝色", imageTool: "generate", size: "2K" };
const images = [{ base64: "AQID", mimeType: "image/png" }, { base64: "BAUG", mimeType: "image/jpeg" }];
const media = ["data:image/png;base64,AQID", "data:image/jpeg;base64,BAUG"];
const rejection = { success: false, error: "INVALID_GEMINI_IMAGE_PARAMS", message: "Nano Banana 请提交 inputMedia，文生图使用空列表" };

for (const count of [1, 2]) test("Nano Banana 3 preserves " + count + " edits after gateway rejection", async t => {
    const requests = [];
    t.mock.method(globalThis, "fetch", async (url, { body }) => {
        assert.equal(url, config.baseUrl + "/images/edits");
        requests.push(body);
        if (requests.length === 1) return Response.json({ error: { message: "织影 POST /generate -> 422 " + JSON.stringify(rejection) } }, { status: 502 });
        return Response.json({ data: [{ b64_json: "AQID" }] });
    });
    assert.deepEqual(await runBananaImage(config, task, images.slice(0, count)), [media[0]]);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].has("inputMedia"), false);
    assert.deepEqual(JSON.parse(requests[1].get("inputMedia")), media.slice(0, count));
    assert.equal(requests[1].get("model"), task.model);
    assert.equal(requests[1].get("prompt"), task.prompt);
    assert.equal(requests[1].getAll(count === 1 ? "image" : "image[]").length, count);
});

test("Gemini keeps inline images and search on inputMedia fallback", async t => {
    const requests = [];
    t.mock.method(globalThis, "fetch", async (url, { body }) => {
        requests.push(JSON.parse(body));
        if (requests.length === 1) return Response.json(rejection, { status: 422 });
        return Response.json({ candidates: [{ content: { parts: [{ inlineData: { data: "AQID" } }] } }] });
    });
    await runBananaImage(config, { ...task, googleSearch: "web" }, images);
    assert.deepEqual(requests[1], { ...requests[0], inputMedia: media });
    assert.ok(requests[1].tools);
});

test("no downgrade to generation, no replay on other models or unrelated errors, stop after one fallback", async t => {
    let calls = 0;
    t.mock.method(globalThis, "fetch", async () => {
        calls++;
        return Response.json(calls === 2 ? { error: "unauthorized" } : rejection, { status: 422 });
    });
    await assert.rejects(runBananaImage(config, task, [{}]), /参考图数据为空/);
    assert.equal(calls, 0);
    await assert.rejects(runBananaImage(config, { ...task, model: "gpt-image-1" }, images));
    assert.equal(calls, 1);
    await assert.rejects(runBananaImage(config, task, images), /unauthorized/);
    assert.equal(calls, 2);
    await assert.rejects(runBananaImage(config, task, images), e => e.retryable === false && /已补传/.test(e.message));
    assert.equal(calls, 4);
});
