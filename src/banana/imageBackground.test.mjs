import test from "node:test";
import assert from "node:assert/strict";
import { Jimp } from "jimp";
import { runBananaImageUntilComplete } from "./bananaApi.js";
import { imageBackgroundOptions } from "./imageBackground.js";
import { readModelImageOptions } from "./imageModelOptions.js";

const config = { protocol: "openai", baseUrl: "https://fixture.invalid", apiKey: "test-key" };
const task = { model: "zhiying/gpt-image-2.5-sunburst", prompt: "产品照", background: "transparent" };
const png = async color => (await new Jimp({ width: 3, height: 3, color }).getBuffer("image/png")).toString("base64");
const json = payload => new Response(JSON.stringify(payload), { status: 200 });

test("background controls follow the actual route and advertised modes", () => {
    assert.deepEqual(imageBackgroundOptions("openai", task.model), ["auto", "opaque", "transparent"]);
    assert.deepEqual(imageBackgroundOptions("openai", "doubao-seedream-5.5-260701"), ["auto", "opaque", "transparent"]);
    assert.deepEqual(imageBackgroundOptions("openai", "seedream-4.5"), []);
    assert.deepEqual(imageBackgroundOptions("gemini", task.model), []);
    assert.deepEqual(imageBackgroundOptions("libtv", "doubao-seedream-5-5"), []);
    const metadata = readModelImageOptions({ parameters: { properties: { background: { enum: ["opaque"] } } } }, task.model, "openai");
    assert.deepEqual(imageBackgroundOptions("openai", task.model, metadata.backgrounds), ["auto", "opaque"]);
});

test("GPT sends native transparent PNG settings and refuses opaque results without resubmitting", async t => {
    const alpha = await png(0xff553344);
    const opaque = await png(0xff5533ff);
    const seen = [];
    t.mock.method(globalThis, "fetch", async (url, { body }) => {
        seen.push(JSON.parse(body));
        return json({ data: [{ b64_json: seen.length === 1 ? alpha : opaque }] });
    });
    assert.deepEqual(await runBananaImageUntilComplete(config, task), [`data:image/png;base64,${alpha}`]);
    await assert.rejects(runBananaImageUntilComplete(config, task), /没有实际透明区域/);
    assert.equal(seen.length, 2);
    assert.equal(seen[0].background, "transparent");
    assert.equal(seen[0].output_format, "png");
});

test("Seedream PNG input rules are enforced before submission and URL output preserves alpha", async t => {
    const alpha = await png(0x24916620);
    const opaque = await png(0x249166ff);
    const edited = { ...task, model: "zhiying/doubao-seedream-5-0-pro-260628" };
    const requests = [];
    t.mock.method(globalThis, "fetch", async (url, { body }) => {
        requests.push({ url: String(url), body });
        if (String(url).endsWith("/alpha.png")) return new Response(Buffer.from(alpha, "base64"), { headers: { "Content-Type": "image/png" } });
        return json({ data: [{ url: "https://assets.invalid/alpha.png" }] });
    });
    const makeInput = base64 => ({ mimeType: "image/png", base64, filename: "input.png" });
    await assert.rejects(runBananaImageUntilComplete(config, edited, makeInput(opaque)), /带透明区域的 PNG/);
    assert.equal(requests.length, 0);
    assert.deepEqual(await runBananaImageUntilComplete(config, edited, makeInput(alpha)), [`data:image/png;base64,${alpha}`]);
    assert.match(requests[0].url, /images\/edits$/);
    assert.equal(requests[0].body.get("background"), "transparent");
    assert.equal(requests[0].body.get("output_format"), "png");
    await runBananaImageUntilComplete(config, { ...edited, model: "seedream-5.5", background: "opaque" }, makeInput(opaque));
    assert.match(requests[2].body.get("prompt"), /保留主参考图/);
    assert.equal(requests[2].body.has("output_format"), false);
});

test("libtv forwards background only when the model catalog permits it", async t => {
    const alpha = await png(0x24916620);
    const lib = { ...config, protocol: "libtv" };
    const model = "doubao-seedream-5-5";
    const bodies = [];
    t.mock.method(globalThis, "fetch", async (input, options) => {
        const url = new URL(input);
        if (url.pathname === "/api/models") return json({ models: [{ id: model, params: [
            { key: "background", options: ["auto", "opaque", "transparent"] },
            { key: "output_format", options: ["png", "jpeg"] },
        ] }] });
        if (options.method === "POST") {
            bodies.push(JSON.parse(options.body));
            return json({ id: "job-1" });
        }
        if (url.pathname === "/api/jobs") return json({ items: [] });
        if (url.pathname === "/api/gen") return json({ status: "done", images: [{ url: "/alpha.png" }] });
        return new Response(Buffer.from(alpha, "base64"), { headers: { "content-type": "image/png" } });
    });
    await assert.rejects(runBananaImageUntilComplete(lib, { ...task, model, libtvOptions: { resolutionValues: {}, ratios: [] } }), /未开放/);
    assert.deepEqual(await runBananaImageUntilComplete(lib, { ...task, model }), [`data:image/png;base64,${alpha}`]);
    assert.equal(bodies.length, 1);
    assert.equal(bodies[0].background, "transparent");
    assert.equal(bodies[0].output_format, "png");
});
