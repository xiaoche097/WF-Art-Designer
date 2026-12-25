const assert = require("node:assert/strict");
const test = require("node:test");
const Module = require("node:module");

const WIDTH = 32;
const HEIGHT = 32;
const PROFILE = "sRGB IEC61966-2.1";

function buildFixture() {
    const mask = new Uint8Array(WIDTH * HEIGHT);
    const raw = new Uint8Array(WIDTH * HEIGHT * 4);
    for (let y = 0; y < HEIGHT; y++) {
        for (let x = 0; x < WIDTH; x++) {
            const inside = x < 16;
            mask[y * WIDTH + x] = inside ? 255 : 0;
            raw.set(inside ? [137, 79, 66, 255] : [184, 128, 93, 255], (y * WIDTH + x) * 4);
        }
    }
    return { mask, raw };
}

function buildPhotoshop(options = {}) {
    const calls = [];
    const fixture = buildFixture();
    const state = { maskEnabled: options.maskEnabled !== false, targetMask: Boolean(options.targetMask) };
    const group = {
        id: 2, kind: "group", name: "调色组", visible: true,
        layers: [],
    };
    const target = {
        id: 3, kind: "normal", name: "调色像素层", visible: true, opacity: 100,
        isBackgroundLayer: false, locked: false,
        boundsNoEffects: { left: 0, top: 0, right: WIDTH, bottom: HEIGHT },
        parent: group,
    };
    group.layers = [target];
    const doc = {
        id: 1, width: WIDTH, height: HEIGHT, mode: "RGB", bitsPerChannel: 8,
        quickMaskMode: false, activeLayers: [target], activeHistoryState: { id: 7 },
        layers: [group, target],
    };
    const photoshop = {
        app: { documents: [doc], activeDocument: doc },
        action: {
            async batchPlay([command]) {
                const layerId = command._target[0]._id;
                if (layerId === group.id) {
                    return [{ hasUserMask: true, userMaskEnabled: state.maskEnabled,
                        userMaskDensity: 255, userMaskFeather: 0, userMaskDefaultColor: 0 }];
                }
                return [{ hasUserMask: state.targetMask, hasVectorMask: false, layerEffects: false }];
            },
        },
        constants: {
            DocumentMode: { RGB: "RGB" },
            BitsPerChannelType: { EIGHT: 8 },
            LayerKind: { GROUP: "group", NORMAL: "normal" },
        },
        imaging: {
            async getPixels(args) {
                calls.push(["getPixels", args.layerID]);
                return {
                    sourceBounds: { left: 0, top: 0, right: WIDTH, bottom: HEIGHT },
                    imageData: { width: WIDTH, height: HEIGHT, components: 4, componentSize: 8,
                        colorProfile: PROFILE, async getData() { return fixture.raw; }, dispose() {} },
                };
            },
            async getLayerMask(args) {
                calls.push(["getLayerMask", args.layerID]);
                return {
                    sourceBounds: { left: 0, top: 0, right: WIDTH, bottom: HEIGHT },
                    imageData: { width: WIDTH, height: HEIGHT, components: 1, componentSize: 8,
                        async getData() { return fixture.mask; }, dispose() {} },
                };
            },
            async createImageDataFromBuffer(data, options) {
                calls.push(["createImageData", options.width, options.height, options.components]);
                return { data, ...options, dispose() {} };
            },
            async putPixels(options) { calls.push(["putPixels", options.layerID, options.replace, options.targetBounds]); },
        },
        core: {
            async executeAsModal(task) {
                return task({ hostControl: {
                    async suspendHistory() { calls.push("history-start"); return 1; },
                    async resumeHistory(id, commit) { calls.push(["history-resume", commit]); },
                } });
            },
        },
    };
    return { photoshop, doc, group, target, calls, state };
}

function loadHost(photoshop) {
    const load = Module._load;
    Module._load = function (name, ...args) {
        return name === "photoshop" ? photoshop : load.call(this, name, ...args);
    };
    try {
        delete require.cache[require.resolve("../plugin/host/retouch/edgePushNormalHost.js")];
        return require("../plugin/host/retouch/edgePushNormalHost.js");
    } finally {
        Module._load = load;
    }
}

test("writes the normal push back to the selected pixel layer under one undo step", async () => {
    const { photoshop, group, target, calls } = buildPhotoshop();
    const host = loadHost(photoshop);
    const result = await host.push({ dir: 1, amount: 1.5 });

    assert.ok(result.changed > 0);
    assert.equal(result.width, WIDTH);
    assert.equal(result.height, HEIGHT);
    assert.equal(result.target, target.name);
    assert.equal(result.mask, group.name);
    assert.equal(calls[0][0], "getPixels");
    assert.equal(calls[0][1], target.id);
    assert.equal(calls[1][0], "getLayerMask");
    assert.equal(calls[1][1], group.id);
    const startIndex = calls.findIndex(entry => entry === "history-start");
    assert.ok(startIndex >= 0);
    assert.equal(calls[startIndex + 1][0], "putPixels");
    assert.deepEqual(calls.at(-1), ["history-resume", true]);
    const put = calls.find(entry => entry[0] === "putPixels");
    assert.equal(put[1], target.id);
    assert.equal(put[2], true);
    assert.deepEqual(put[3], { left: 0, top: 0 });
});

test("rejects invalid selection, protected layer, masked layer and disabled mask", async () => {
    const cases = [
        { setup: mock => { mock.doc.activeLayers = [mock.target, mock.group]; }, match: /一个普通像素层/ },
        { setup: mock => { mock.doc.activeLayers = [mock.group]; }, match: /不要选组/ },
        { setup: mock => { mock.target.isBackgroundLayer = true; }, match: /背景层/ },
        { setup: mock => { mock.target.locked = true; }, match: /已锁定/ },
        { setup: mock => { mock.state.targetMask = true; }, match: /蒙版 \/ 样式/ },
        { setup: mock => { mock.state.maskEnabled = false; }, match: /蒙版被禁用/ },
    ];
    for (const { setup, match } of cases) {
        const mock = buildPhotoshop();
        setup(mock);
        const host = loadHost(mock.photoshop);
        await assert.rejects(() => host.push({ dir: -1, amount: 1.5 }), match);
        assert.ok(!mock.calls.some(entry => entry[0] === "putPixels"));
    }
});

test("rejects a missing direction mask and out-of-range amount", async () => {
    const mock = buildPhotoshop();
    mock.doc.layers = [mock.target];
    const host = loadHost(mock.photoshop);
    await assert.rejects(() => host.push({ dir: 1, amount: 1.5 }), /没找到方向蒙版/);
    await assert.rejects(() => host.push({ dir: 1, amount: 9 }), /0.2–5/);
    await assert.rejects(() => host.push({ dir: 2, amount: 1.5 }), /方向无效/);
});
