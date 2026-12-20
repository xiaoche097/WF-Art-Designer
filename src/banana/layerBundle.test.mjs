import test from "node:test";
import assert from "node:assert/strict";
import { zipSync } from "fflate";
import { Jimp } from "jimp";
import { runBananaImageUntilComplete } from "./bananaApi.js";
import { readLayerBundle } from "./layerBundle.js";

const config = { protocol: "openai", baseUrl: "https://fixture.invalid", apiKey: "fixture" };
const task = { model: "gemini-nano-banana-3", prompt: "分层svg", imageTool: "generate", background: "transparent", timeoutMs: 5000 };
const base = await new Jimp({ width: 3, height: 3, color: 0xffffffff }).getBuffer("image/png");
const overlay = await new Jimp({ width: 3, height: 3, color: 0xff440080 }).getBuffer("image/png");
const image = b => "data:image/png;base64," + b.toString("base64");
const input = [{ mimeType: "image/png", base64: base.toString("base64") }];

test("layer prompt sends one plain edit and unpacks a ZIP in numbered order", async t => {
    const zip = zipSync({ "image-10.png": overlay, "image-2.png": base });
    t.mock.method(globalThis, "fetch", async (url, { body }) => {
        assert.equal(body.get("prompt"), "分层svg");
        assert.equal(body.has("background"), false);
        return new Response(zip, { headers: { "Content-Type": "application/zip" } });
    });
    assert.deepEqual(await runBananaImageUntilComplete(config, task, input), [image(base), image(overlay)]);
});

test("accept an opaque base with transparent PNGs, without relaxing ordinary cutout validation", async t => {
    t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({
        data: [base, overlay].map(bytes => ({ b64_json: bytes.toString("base64") })),
    })));
    assert.deepEqual(await runBananaImageUntilComplete(config, task, input), [image(base), image(overlay)]);
    await assert.rejects(runBananaImageUntilComplete(config, { ...task, prompt: "抠图" }, input), /没有实际透明区域/);
    await assert.rejects(readLayerBundle([image(base), image(base)]), /第 2 层/);
    await assert.rejects(readLayerBundle([image(base)]), /单图/);
});
