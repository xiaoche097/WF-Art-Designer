import assert from "node:assert/strict";
import { test } from "node:test";
import { openAiImageSizeFields, readModelImageOptions, resolveModelImageSelection } from "./imageModelOptions.js";
import { fetchBananaModels, runBananaImage } from "./bananaApi.js";
import { imageModelKind } from "./imageModelFilter.js";
import { nanoBanana3ImageOptions, nanoBanana3Payload } from "./nanoBanana3.js";

test("Nano Banana 3 keeps generation, masked editing and upscaling options separate", () => {
    const model = "gemini-nano-banana-3";
    const options = readModelImageOptions(null, model, "gemini");
    assert.deepEqual(options.sizes, ["1K", "2K", "4K", "8K"]);
    assert.equal(options.ratios.length, 14);
    assert.ok(options.ratios.includes("1:8"));
    assert.equal(resolveModelImageSelection(options, null, "gemini").size, "2K");
    const upscale = nanoBanana3ImageOptions(options, "upscale");
    assert.deepEqual(upscale.sizes, ["2K", "4K", "8K"]);
    assert.deepEqual(upscale.ratios, []);
    const image = { base64: "AQID", mimeType: "image/png" };
    const up = nanoBanana3Payload({ model, imageTool: "upscale", size: "8K", aspectRatio: "1:8", googleSearch: "images" }, [image], options);
    assert.deepEqual(up.generationConfig, { responseModalities: ["IMAGE"], imageConfig: { imageSize: "8K", task: "UPSCALE" } });
    assert.equal(up.contents[0].parts.length, 1);
    assert.equal(up.tools, undefined);
    const mask = nanoBanana3Payload({ model, imageTool: "mask", size: "8K", aspectRatio: "1:8", mask: image, prompt: "Replace the button" }, [image], options);
    assert.equal(mask.generationConfig.imageConfig, undefined);
    assert.deepEqual(mask.contents[0].parts.slice(0, 2).map(part => part.imageMetadata.referenceType), ["BASE_IMAGE", "MASK"]);
});

test("Nano Banana 3 sends search for both generation and editing and reads streamed 8K output", async t => {
    const requests = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
        requests.push({ url: String(url), body: JSON.parse(options.body) });
        const result = { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: "AQID" } }] } }] };
        return new Response(String(url).includes("alt=sse") ? `data: ${JSON.stringify(result)}\r\n\r\n` : JSON.stringify(result));
    });
    const config = { baseUrl: "https://generativelanguage.googleapis.com", apiKey: "test-key", protocol: "gemini" };
    const task = { model: "gemini-nano-banana-3", prompt: "A picture", size: "8K", aspectRatio: "4:1", googleSearch: "web" };
    assert.deepEqual(await runBananaImage(config, task), ["data:image/png;base64,AQID"]);
    assert.match(requests[0].url, /:streamGenerateContent\?alt=sse$/);
    assert.deepEqual(requests[0].body.generationConfig.imageConfig, { imageSize: "8K", aspectRatio: "4:1" });
    assert.deepEqual(requests[0].body.tools, [{ googleSearch: { searchTypes: { webSearch: {} } } }]);
    await runBananaImage(config, { ...task, size: "2K", googleSearch: "images" }, { base64: "AQID" });
    assert.match(requests[1].url, /:generateContent$/);
    assert.deepEqual(requests[1].body.tools, [{ googleSearch: { searchTypes: { webSearch: {}, imageSearch: {} } } }]);
    assert.ok(requests[1].body.contents[0].parts.some(part => part.inlineData));
});

test("OpenAI-configured Nano Banana 3 keeps basic generation and routes advanced features to the same provider", async t => {
    const requests = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
        requests.push({ url: String(url), body: JSON.parse(options.body), redirect: options.redirect });
        if (requests.length === 4) return new Response("Not Found", { status: 404 });
        return new Response(JSON.stringify(String(url).endsWith("/images/generations")
            ? { data: [{ b64_json: "AQID" }] }
            : { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: "AQID" } }] } }] }));
    });
    const config = { baseUrl: "https://provider.example/gateway/v1", apiKey: "test-key", protocol: "openai" };
    const task = { model: "zhiying/nano-banana-3-preview", imageTool: "generate", prompt: "A picture",
        openAiSizeMode: "ratio-and-resolution", aspectRatio: "1:8", size: "4K", thinkingLevel: "MEDIUM" };
    await runBananaImage(config, { ...task, background: "opaque", thinkingLevel: "HIGH" });
    assert.equal(requests[0].url, "https://provider.example/gateway/v1/images/generations");
    assert.equal(requests[0].body.size, "1:8");
    assert.equal(requests[0].body.model, "gemini-nano-banana-3");
    assert.equal(requests[0].body.thinking_level, "high");
    assert.equal(requests[0].body.background, "opaque");
    const image = { base64: "AQID", mimeType: "image/png" };
    await runBananaImage(config, { ...task, googleSearch: "images" }, image);
    assert.equal(requests[1].url, "https://provider.example/gateway/v1beta/models/gemini-nano-banana-3:generateContent");
    assert.equal(requests[1].redirect, "error");
    assert.deepEqual(requests[1].body.tools[0].googleSearch.searchTypes, { webSearch: {}, imageSearch: {} });
    assert.ok(requests[1].body.contents[0].parts[0].inlineData);
    await runBananaImage(config, { ...task, imageTool: "upscale", prompt: "", size: "8K" }, image);
    assert.deepEqual(requests[2].body.generationConfig.imageConfig, { imageSize: "8K", task: "UPSCALE" });
    assert.equal(requests[2].body.contents[0].parts.length, 1);
    await assert.rejects(runBananaImage(config, { ...task, googleSearch: "web" }),
        error => error.retryable === false && /未开放.*Gemini/.test(error.message));
    assert.equal(requests.length, 4);
});

test("advertised options override the model catalog and stale selections are removed", () => {
    const options = readModelImageOptions({ capabilities: { image: {
        supported_resolutions: ["2k", "2K", "invalid"], supported_aspect_ratios: [" 4:5 ", "4:5", "0:1"],
    } } }, "gemini-3-pro-image", "gemini");
    assert.deepEqual(options, { sizes: ["2K"], ratios: ["4:5"] });
    assert.deepEqual(resolveModelImageSelection(options, { size: "4K", aspectRatio: "16:9" }, "gemini"),
        { size: "", aspectRatio: "", sizes: ["2K"], ratios: ["4:5"] });
    assert.deepEqual(readModelImageOptions({}, "unknown", "gemini"), { sizes: [], ratios: [] });
    assert.deepEqual(readModelImageOptions({ sizes: [] }, "gemini-3-pro-image", "gemini").sizes, []);
    assert.deepEqual(readModelImageOptions({}, "gemini-2.5-flash-image", "gemini").sizes, []);
});

test("OpenAI ratios remain bound to the actual wire size", () => {
    const options = readModelImageOptions({ parameters: { properties: { size: { enum: ["1024x1024", "1024x1536", "2048×3072"] } } } }, "provider-image", "openai");
    assert.deepEqual(options.ratios, ["1:1", "2:3"]);
    assert.deepEqual(resolveModelImageSelection(options, { size: "1024x1024", aspectRatio: "2:3" }, "openai"),
        { size: "1024x1536", aspectRatio: "2:3", sizes: ["1024x1536", "2048x3072"], ratios: ["1:1", "2:3"] });
});

test("provider pull and generation send only the selected fields in the required format", async (context) => {
    const requests = [];
    const fetch = globalThis.fetch;
    context.after(() => { globalThis.fetch = fetch; });
    globalThis.fetch = async (url, options) => {
        if (url.endsWith("/models")) {
            return Response.json({ models: [
                { name: "models/image-a", output_modalities: ["image"], resolutions: ["2K"], ratios: ["4:5"] },
                { name: "models/image-b", task: "text-to-image", imageConfig: { imageSizes: ["1K"], aspectRatios: ["1:1"] } },
                { name: "models/gemini-3-flash", supportedGenerationMethods: ["generateContent"] },
                { name: "models/veo-3-image-to-video", output_modalities: ["image", "video"] },
            ] });
        }
        const payload = options.body instanceof FormData ? Object.fromEntries(options.body) : JSON.parse(options.body);
        requests.push({ url, payload });
        return url.includes(":generateContent")
            ? Response.json({ candidates: [{ content: { parts: [{ inlineData: { data: "AQID" } }] } }] })
            : Response.json({ data: [{ b64_json: "AQID" }] });
    };
    const config = { baseUrl: "https://provider.example", apiKey: "test-key", protocol: "gemini" };
    const result = await fetchBananaModels(config);
    assert.deepEqual(result.models, ["image-a", "image-b"]);
    assert.deepEqual(result.excludedModels, ["gemini-3-flash", "veo-3-image-to-video"]);
    assert.deepEqual(result.byModel, {
        "image-a": { sizes: ["2K"], ratios: ["4:5"] },
        "image-b": { sizes: ["1K"], ratios: ["1:1"] },
    });
    const base = { model: "image-a", prompt: "test", timeoutMs: 1000 };
    await runBananaImage(config, { ...base, size: "2K", aspectRatio: "4:5" }, []);
    await runBananaImage(config, base, []);
    const openai = { ...config, protocol: "openai" };
    await runBananaImage(openai, { ...base, size: "1024x1536", aspectRatio: "2:3" }, []);
    await runBananaImage(openai, { ...base, size: "1536x1024", aspectRatio: "3:2" }, [{ base64: "AQID" }]);
    assert.deepEqual(requests[0].payload.generationConfig.imageConfig, { imageSize: "2K", aspectRatio: "4:5" });
    assert.equal(requests[1].payload.generationConfig.imageConfig, undefined);
    assert.equal(requests[2].payload.size, "1024x1536");
    assert.equal(requests[2].payload.aspectRatio, undefined);
    assert.match(requests[3].url, /\/images\/edits$/);
    assert.equal(requests[3].payload.size, "1536x1024");
});

test("mixed OpenAI-compatible lists keep only identifiable image-output models", async context => {
    const fetch = globalThis.fetch;
    context.after(() => { globalThis.fetch = fetch; });
    globalThis.fetch = async () => Response.json({ data: [
        { id: "zhiying/doubao-seedream-5-0-pro-260628" },
        { id: "zhiying/gpt-image-2" },
        { id: "zhiying/gpt-image-2.5-sunburst" },
        { id: "zhiying/gpt-image-2.5-flare" },
        { id: "zhiying/gemini-nano-banana-2.1" },
        { id: "zhiying/gpt-5", input_modalities: ["image", "text"], output_modalities: ["text"] },
        { id: "zhiying/kling-image-to-video" },
        { id: "zhiying/doubao-seedance-2-0" },
        { id: "zhiying/qwen-vl-image-caption", output_modalities: ["text"] },
        { id: "zhiying/opaque-alias", capabilities: { image_edit: true } },
        { id: "zhiying/unknown" },
    ] });
    const result = await fetchBananaModels({ baseUrl: "https://provider.example", apiKey: "test-key", protocol: "openai" });
    assert.deepEqual(result.models, [
        "zhiying/doubao-seedream-5-0-pro-260628", "zhiying/gpt-image-2", "zhiying/gpt-image-2.5-sunburst",
        "zhiying/gpt-image-2.5-flare", "zhiying/gemini-nano-banana-2.1", "zhiying/opaque-alias",
    ]);
    assert.deepEqual(Object.keys(result.byModel), result.models);
    assert.equal(result.excludedModels.length, 4);
});

test("manual Gemini Nano Banana IDs are recognized without weakening output checks", () => {
    const id = "zhiying/gemini-nano-banana-2.1";
    assert.equal(imageModelKind(id), "image");
    assert.equal(imageModelKind(id, { output_modalities: ["text", "image"] }), "image");
    assert.equal(imageModelKind(id, { output_modalities: ["text"] }), "non-image");
    assert.equal(imageModelKind("zhiying/gemini-nano-banana-2.1-video"), "non-image");
    assert.equal(imageModelKind("zhiying/gemini-3-flash"), "non-image");
});

test("Zhiying uses model-specific options and defaults to 2K when supported", () => {
    const nano = "zhiying/gemini-nano-banana-2.1";
    const gpt = "zhiying/gpt-image-2.5-sunburst";
    const seedream = "zhiying/doubao-seedream-5-0-pro-260628";
    const cases = [
        [nano, "gemini", ["1K", "2K", "4K"], 14, ""],
        [nano, "openai", ["1K", "2K", "4K"], 14, ""],
        [gpt, "openai", ["1K", "2K", "4K"], 13, "1:1"],
        [seedream, "openai", ["1K", "2K"], 8, ""],
    ];
    for (const [id, protocol, sizes, ratioCount, defaultRatio] of cases) {
        const options = readModelImageOptions({}, id, protocol);
        assert.deepEqual(options.sizes, sizes);
        assert.equal(options.ratios.length, ratioCount);
        const result = resolveModelImageSelection(options, null, protocol);
        assert.equal(result.size, "2K");
        assert.equal(result.aspectRatio, defaultRatio);
        assert.equal(resolveModelImageSelection(options, { size: "1K", aspectRatio: "16:9" }, protocol).size, "1K");
    }
    const restricted = readModelImageOptions({ parameters: { properties: {
        resolution: { enum: ["1K"] }, size: { enum: ["auto", "9:16"] },
    } } }, nano, "openai");
    assert.deepEqual(restricted.sizes, ["1K"]);
    assert.deepEqual(restricted.ratios, ["9:16"]);
    assert.equal(resolveModelImageSelection(restricted, null, "openai").size, "1K");
    assert.equal(resolveModelImageSelection(restricted, { size: "" }, "openai").size, "");
    assert.deepEqual(readModelImageOptions({ sizes: [], ratios: [] }, nano, "openai").sizes, []);
    assert.deepEqual(readModelImageOptions({ sizes: ["1024x1536"] }, gpt, "openai"),
        { sizes: ["1024x1536"], ratios: ["2:3"] });
});

test("Seedream 5.5 defaults to 1K and auto ratio and retains valid model selections", () => {
    const model = "zhiying/doubao-seedream-5-5-261028";
    const options = readModelImageOptions({}, model, "openai");
    assert.deepEqual(options.sizes, ["1K", "1.5K", "2K"]);
    assert.deepEqual(options.ratios, ["1:1", "9:16", "16:9", "3:4", "4:3", "3:2", "2:3", "21:9"]);
    const initial = resolveModelImageSelection(options, { background: "auto" }, "openai");
    assert.equal(initial.size, "1K");
    assert.equal(initial.aspectRatio, "");
    assert.equal(initial.autoRatio, true);
    const saved = resolveModelImageSelection(options, { size: "1.5K", aspectRatio: "9:16" }, "openai");
    assert.equal(saved.size, "1.5K");
    assert.equal(saved.aspectRatio, "9:16");
    const restricted = readModelImageOptions({ supported_resolutions: ["2K"], supported_ratios: ["3:4"] }, model, "openai");
    assert.equal(resolveModelImageSelection(restricted, null, "openai").size, "2K");
    assert.deepEqual(restricted.ratios, ["3:4"]);
});

test("Zhiying tiers and ratios use the request encoding for each model", async context => {
    const original = globalThis.fetch;
    context.after(() => { globalThis.fetch = original; });
    const requests = [];
    globalThis.fetch = async (url, options) => {
        requests.push(options.body instanceof FormData ? Object.fromEntries(options.body) : JSON.parse(options.body));
        return String(url).includes(":generateContent")
            ? Response.json({ candidates: [{ content: { parts: [{ inlineData: { data: "AQID" } }] } }] })
            : Response.json({ data: [{ b64_json: "AQID" }] });
    };
    const nano = "zhiying/gemini-nano-banana-2.1";
    const gpt = "zhiying/gpt-image-2.5-sunburst";
    const seedream = "zhiying/doubao-seedream-5-0-pro-260628";
    for (const [model, protocol, input] of [
        [nano, "gemini"], [nano, "openai", { base64: "AQID" }], [gpt, "openai"], [seedream, "openai"],
    ]) {
        const { openAiSizeMode } = readModelImageOptions(null, model, protocol);
        await runBananaImage({ baseUrl: "https://provider.example", apiKey: "test-key", protocol },
            { model, openAiSizeMode, prompt: "test", size: "2K", aspectRatio: "16:9" }, input);
    }
    assert.deepEqual(requests[0].generationConfig.imageConfig, { imageSize: "2K", aspectRatio: "16:9" });
    assert.equal(requests[1].size, "16:9");
    assert.equal(requests[1].resolution, "2K");
    assert.equal(requests[2].size, "2048x1152");
    assert.equal(requests[2].resolution, undefined);
    assert.equal(requests[3].size, "2816x1584");
    const options = readModelImageOptions(null, gpt, "openai");
    for (const size of options.sizes) for (const aspectRatio of options.ratios) {
        const fields = openAiImageSizeFields({ size, aspectRatio, openAiSizeMode: options.openAiSizeMode });
        const [w, h] = fields.size.split("x").map(Number);
        const [rw, rh] = aspectRatio.split(":").map(Number);
        assert.equal(w * rh, h * rw);
        assert.ok(w % 16 === 0 && h % 16 === 0 && Math.max(w,h) <= 3840 && w*h >= 655360 && w*h <= 8294400);
    }
    const model = "doubao-seedream-5-5-261028";
    const { openAiSizeMode } = readModelImageOptions(null, model, "openai");
    const config = { baseUrl: "https://provider.example", apiKey: "test-key", protocol: "openai" };
    await runBananaImage(config, { model, openAiSizeMode, prompt: "test", size: "1K", aspectRatio: "", background: "auto" });
    await runBananaImage(config, { model, openAiSizeMode, prompt: "test", size: "1.5K", aspectRatio: "9:16" }, { base64: "AQID" });
    assert.equal(requests[4].size, "1K");
    assert.equal(requests[4].background, undefined);
    assert.equal(requests[5].size, "1152x2048");
});

test("batch size on the route turns 生成数量 into one request with n instead of separate tasks", async context => {
    const original = globalThis.fetch;
    context.after(() => { globalThis.fetch = original; });
    /* 织影中转的模型目录形态：params.batchSize 声明单任务最多出几张 */
    const relayModel = {
        id: "gemini-nano-banana-3", type: "image", owned_by: "zhiying",
        params: { batchSize: { type: "select", options: ["1", "2", "3", "4"], defaultValue: "1" },
            aspectRatio: { type: "select", options: ["Auto", "1:1"], defaultValue: "Auto" } },
    };
    const options = readModelImageOptions(relayModel, "gemini-nano-banana-3", "openai");
    assert.equal(options.batch, 4);
    assert.equal(readModelImageOptions(null, "gemini-nano-banana-3", "openai").batch, undefined);
    assert.equal(readModelImageOptions({ params: { batchSize: { options: ["1"] } } }, "gemini-nano-banana-3", "openai").batch, 1);

    const requests = [];
    globalThis.fetch = async (url, init) => {
        requests.push({ url: String(url), payload: JSON.parse(init.body) });
        return Response.json({ data: [{ b64_json: "AQID" }, { b64_json: "BAUG" }, { b64_json: "BwgJ" }] });
    };
    const config = { baseUrl: "http://127.0.0.1:8791/v1", apiKey: "test-key", protocol: "openai" };
    const urls = await runBananaImage(config,
        { model: "zhiying/gemini-nano-banana-3", prompt: "test", batchCount: 3, modelImageOptions: options }, []);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].payload.n, 3);
    assert.deepEqual(urls, ["data:image/png;base64,AQID", "data:image/png;base64,BAUG", "data:image/png;base64,BwgJ"]);
    await runBananaImage(config, { model: "zhiying/gemini-nano-banana-3", prompt: "test" }, []);
    assert.equal(requests[1].payload.n, 1);
});
