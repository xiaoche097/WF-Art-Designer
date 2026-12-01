import assert from "node:assert/strict";
import test from "node:test";
import { fetchBananaModels, resolveBananaRunConfig, runBananaImageUntilComplete } from "./bananaApi.js";

const config = { protocol: "libtv", baseUrl: "http://127.0.0.1:3230", apiKey: "fixture-key" };
const models = [
    { id: "nebula-ultra", name: "全能图片模型V2", params: [
        { key: "aspectRatio", options: ["1:1", "9:16"] },
        { key: "resolution", options: [{ value: "1k" }, { value: "2k" }, { value: "4k" }] },
    ] },
    { id: "nebula-2.1", name: "实测 1K", params: { resolution: ["1K", "2K", "4K"] } },
    { id: "video-fixture", type: "video", name: "视频" },
];

test("libtv catalog uses its site key, preserves the vendor's IDs and labels, and limits known 1K models", async t => {
    t.mock.method(globalThis, "fetch", async (url, request) => {
        assert.equal(url, config.baseUrl + "/api/models");
        assert.equal(request.headers["x-site-key"], config.apiKey);
        assert.equal(request.headers.Authorization, undefined);
        assert.equal(request.redirect, "error");
        return Response.json({ ok: true, models });
    });
    assert.equal(resolveBananaRunConfig(config).baseUrl, config.baseUrl);
    assert.throws(() => resolveBananaRunConfig({ ...config, baseUrl: config.baseUrl + "/v1" }), /主机和端口/);
    const catalog = await fetchBananaModels(config);
    assert.deepEqual(catalog.models, ["nebula-ultra", "nebula-2.1"]);
    assert.equal(catalog.modelNames["nebula-ultra"], "全能图片模型V2");
    assert.deepEqual(catalog.byModel["nebula-2.1"].sizes, ["1K"]);
    assert.deepEqual(catalog.byModel["nebula-ultra"].sizes, ["1K", "2K", "4K"]);
    await assert.rejects(runBananaImageUntilComplete(config, { prompt: "fixture", model: "nebula-2.1", size: "2K" }), /不支持 2K/);
});

test("libtv submits one image job, polls by ID and resolves returned image URLs", async t => {
    const calls = [];
    t.mock.method(globalThis, "fetch", async (url, request) => {
        const route = String(url).slice(config.baseUrl.length);
        calls.push(route);
        assert.equal(request.headers["x-site-key"], config.apiKey);
        if (route === "/api/models") return Response.json({ ok: true, models });
        if (route === "/api/gen") {
            assert.equal(request.method, "POST");
            assert.deepEqual(JSON.parse(request.body), {
                prompt: "测试图", modelId: "nebula-ultra", batchSize: 1, aspectRatio: "9:16", resolution: "2k",
                inputs: ["fixture.jpg"], images: ["data:image/jpeg;base64,YQ=="],
            });
            return Response.json({ ok: true, id: "example 42" });
        }
        if (route === "/api/jobs") return Response.json({ ok: true, items: [{ id: "other" }] });
        assert.equal(route, "/api/gen?id=example%2042");
        return Response.json({ ok: true, status: "done", images: [
            { url: "/files/example.png" }, { url: "https://images.example.test/second.png" },
        ] });
    });
    const urls = await runBananaImageUntilComplete(config, {
        model: "nebula-ultra", prompt: "测试图", size: "2K", aspectRatio: "9:21", timeoutMs: 6000,
    }, { mimeType: "image/jpeg", base64: "YQ==", fileName: "fixture.jpg" });
    assert.deepEqual(urls, [config.baseUrl + "/files/example.png", "https://images.example.test/second.png"]);
    assert.deepEqual(calls, ["/api/models", "/api/gen", "/api/jobs", "/api/gen?id=example%2042"]);
});

test("libtv does not resubmit when the server disconnects during submission", async t => {
    let posts = 0;
    t.mock.method(globalThis, "fetch", async (url, { method }) => {
        if (method === "GET") return Response.json({ ok: true, models });
        posts++;
        throw new Error("连接关闭");
    });
    await assert.rejects(runBananaImageUntilComplete(config, { model: "nebula-ultra", prompt: "fixture" }, [],
        { wait: async () => assert.fail("a billable request must not be retried") }), /连接 libtv 失败/);
    assert.equal(posts, 1);
});
