import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchTextModels, runTextModel, runBananaVision, resolveBananaRunConfig } from "./bananaApi.js";

const local = { baseUrl: "http://127.0.0.1:3425/v1", protocol: "openai", textGateway: true, model: "auto/model" };

test("local gateway accepts keyless chat without changing the image channel", async t => {
    const requests = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
        requests.push({ url, options });
        if (url.endsWith("/models")) return Response.json({ data: [
            { id: "auto/model", modalities: { output: ["text"] } }, "auto/model", "gpt-image-1", "text-embedding-3-small",
        ] });
        return Response.json({ choices: [{ message: { content: "回答" } }] });
    });
    assert.deepEqual(await fetchTextModels(local), ["auto/model"]);
    assert.equal(await runTextModel(local, " 问题 "), "回答");
    assert.equal(requests[0].url, local.baseUrl + "/models");
    assert.equal(requests[1].url, local.baseUrl + "/chat/completions");
    assert.ok(requests.every(r => !new Headers(r.options.headers).has("authorization")));
    assert.deepEqual(JSON.parse(requests[1].options.body), { model: "auto/model", messages: [{ role: "user", content: "问题" }] });
    /* 127.0.0.1 上的本机中转（织影 8791）自己持有登录态，图片通道也允许空 Key */
    assert.ok(resolveBananaRunConfig({ ...local, textGateway: false }));
    await assert.rejects(fetchTextModels({ ...local, baseUrl: "http://192.168.0.2:3425" }), /API Key/);
    await assert.rejects(fetchTextModels({ ...local, baseUrl: "https://localhost.example.com" }), /API Key/);
    assert.equal(requests.length, 2);
});

test("remote gateway authenticates and masks errors, local errors remain legible", async t => {
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (url.startsWith("https")) assert.equal(options.headers.Authorization, "Bearer test-key");
        return Response.json({error: { message: "refused test-key" }}, { status: 401 });
    });
    await assert.rejects(runTextModel({ ...local, baseUrl: "https://example.org", apiKey: "test-key" }, "hello"),
        error => !error.message.includes("test-key"));
    await assert.rejects(runTextModel(local, "hello"), /refused test-key/);
});

test("Gemini supports text only while preserving existing multimodal requests", async t => {
    const config = { ...local, model: "gemini-flash", baseUrl: "https://example.org", protocol: "gemini", apiKey: "test-key" };
    const parts = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (url.endsWith("/models")) return Response.json({ models: [{ name: "models/gemini-flash" }] });
        parts.push(JSON.parse(options.body).contents[0].parts);
        return Response.json({ candidates: [{ content: { parts: [{ thought: true, text: "hidden" }, { text: "ok" }] } }] });
    });
    assert.deepEqual(await fetchTextModels(config), ["gemini-flash"]);
    assert.equal(await runTextModel(config, "hello"), "ok");
    await runBananaVision(config, { model: config.model, prompt: "test", images: [{ mimeType: "image/png", base64: "AQID" }] });
    assert.deepEqual(parts[0], [{text:"hello"}]);
    assert.equal(parts[1][1].inlineData.data, "AQID");
});

test("rewrite uses a separate expert instruction and sends no image data on either protocol", async t => {
    const requests = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
        requests.push(JSON.parse(options.body));
        return Response.json(url.endsWith("/chat/completions")
            ? { choices: [{ message: { content: "改写稿" } }] }
            : { candidates: [{ content: { parts: [{ text: "改写稿" }] } }] });
    });
    const prompt = "图2上衣给图1穿，别动裤子";
    const expert = "保留图号和商品细节";
    assert.equal(await runTextModel(local, prompt, undefined, expert), "改写稿");
    assert.deepEqual(requests[0].messages, [{ role: "system", content: expert }, { role: "user", content: prompt }]);
    assert.equal(await runTextModel({ ...local, baseUrl: "https://example.org", apiKey: "test-key",
        protocol: "gemini", model: "gemini-flash" }, prompt, undefined, expert), "改写稿");
    assert.deepEqual(requests[1].systemInstruction, { parts: [{ text: expert }] });
    assert.deepEqual(requests[1].contents, [{ role: "user", parts: [{ text: prompt }] }]);
});
