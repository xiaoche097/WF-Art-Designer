const assert = require("node:assert/strict");
const test = require("node:test");
const Module = require("node:module");
const { detectPush } = require("../plugin/host/retouch/edgePushCore");

function fixture() {
    const width = 16, height = 12, size = width * height;
    const original = new Uint8Array(size * 4);
    const composite = new Uint8Array(size * 4);
    const mask = new Uint8Array(size);
    const evidence = new Uint8Array(size);
    const index = (x, y) => y * width + x;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const p = index(x, y);
        const cloth = x >= 3 && x <= 8 && y >= 2 && y <= 9;
        const shadedSkin = x >= 10 && x <= 12 && y >= 2 && y <= 9;
        original.set(cloth || shadedSkin ? [137, 79, 66, 255] : [245, 245, 245, 255], p * 4);
        if (cloth && x <= 6) mask[p] = 255;
        evidence[p] = cloth || x === 9 ? 1 : 0;
        composite.set(mask[p] ? [230, 227, 225, 255] : original.subarray(p * 4, p * 4 + 4), p * 4);
    }
    return { width, height, original, composite, mask, evidence, index };
}

test("detects the old-colored clothing strip while leaving a white gap and similar-looking skin intact", () => {
    const image = fixture();
    const { width, height, evidence, index, mask } = image;
    const selection = new Uint8Array(mask.length);
    selection.fill(255, 0, index(0, 7));
    const result = detectPush({ ...image, selection }, evidence, width, height, 2);
    assert.equal(result.count, 10);
    assert.deepEqual(result.bounds, { left: 7, top: 2, right: 9, bottom: 7 });
    assert.equal(result.output[index(7, 4)], 255);
    assert.equal(result.output[index(8, 4)], 235);
    for (const x of [9, 10, 11, 12]) assert.equal(result.output[index(x, 4)], 0);
    assert.equal(result.output[index(7, 7)], 0);
    assert.equal(mask[index(7, 4)], 0);
    assert.equal(detectPush({ ...image, composite: image.original }, evidence, width, height, 2).count, 0);
});

test("finds a thin white halo on both sides of the mask even when the garment model misses the outer pixel", () => {
    const width = 20, height = 18, size = width * height;
    const original = new Uint8Array(size * 4), composite = new Uint8Array(size * 4);
    const mask = new Uint8Array(size), evidence = new Uint8Array(size), selection = new Uint8Array(size);
    const index = (x, y) => y * width + x;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const p = index(x, y);
        const cloth = x <= 9;
        original.set(cloth ? [137, 79, 66, 255] : [184, 128, 93, 255], p * 4);
        composite.set(x === 8 || x === 9 ? [247, 246, 246, 255] :
            cloth ? [224, 220, 221, 255] : [184, 128, 93, 255], p * 4);
        if (x <= 8) mask[p] = 255;
        if (x <= 7) evidence[p] = 1;
        if (y >= 4 && y <= 13) selection[p] = 255;
    }
    const image = { original, composite, mask, selection, width, height };
    const result = detectPush(image, evidence, width, height, 5);
    assert.equal(result.output[index(9, 7)], 255);
    assert.equal(result.output[index(10, 7)], 0);
    assert.equal(result.output[index(9, 3)], 0);
    assert.equal(result.samples.get(index(8, 7)), index(5, 7));
    assert.equal(result.review[index(9, 7)], 0);
    assert.equal(result.count, 10);
    assert.equal(result.samples.size, 10);
    assert.equal(result.reviewCount, 0);
    const weakModel = detectPush(image, new Uint8Array(size), width, height, 5);
    assert.equal(weakModel.count, 0);
    assert.equal(weakModel.samples.size, 10);
    assert.equal(weakModel.reviewCount, 10);

    for (let y = 0; y < height; y++) original.set([247, 246, 246, 255], index(8, y) * 4);
    const existingTrim = detectPush(image, evidence, width, height, 5);
    assert.equal(existingTrim.samples.size, 0);
    assert.equal(existingTrim.review[index(8, 7)], 1);
    for (let y = 0; y < height; y++) original.set([137, 79, 66, 255], index(8, y) * 4);

    for (let y = 0; y < height; y++) for (let x = 9; x <= 14; x++) {
        const p = index(x, y);
        original.set([250, 250, 250, 255], p * 4);
        composite.set([250, 250, 250, 255], p * 4);
    }
    const gap = detectPush(image, evidence, width, height, 5);
    assert.equal(gap.count, 0);
    assert.equal(gap.reviewCount, 0);
});

test("follows the neckline, sides, hem and angled edges while ignoring internal stitching and a white background", () => {
    const width = 100, height = 90, size = width * height;
    const original = new Uint8Array(size * 4), composite = new Uint8Array(size * 4);
    const mask = new Uint8Array(size), evidence = new Uint8Array(size);
    const outline = new Uint8Array(size), stitching = new Uint8Array(size);
    const counts = new Array(8).fill(0), totals = new Array(8).fill(0);
    const section = (x, y) => Math.round(Math.atan2(y - 45, x - 50) / (Math.PI / 4) + 4) % 8;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const p = y * width + x;
        const radius = Math.hypot((x - 50) / 31, (y - 45) / 25);
        const cloth = radius <= 1;
        const background = !cloth && x < 26 && y >= 36 && y <= 54;
        outline[p] = cloth && radius > .942;
        stitching[p] = cloth && radius > .64 && radius < .68;
        const skin = [184, 128, 93, 255], white = [250, 250, 250, 255];
        original.set(cloth ? [137, 79, 66, 255] : background ? white : skin, p * 4);
        composite.set(outline[p] || stitching[p] || background ? white : cloth ? [221, 217, 218, 255] : skin, p * 4);
        if (cloth) mask[p] = 255;
    }
    const result = detectPush({ original, composite, mask, width, height }, evidence, width, height, 5);
    assert.equal(result.count, 0);
    for (let p = 0; p < size; p++) {
        const x = p % width, y = Math.floor(p / width);
        if (x < 26 && y >= 36 && y <= 54 && !mask[p]) assert.equal(result.review[p], 0, `${x},${y}`);
        if (result.samples.has(p)) assert.equal(outline[p], 1);
        if (x < 26 && y >= 34 && y <= 56) continue;
        if (outline[p]) totals[section(x, y)]++;
        if (result.review[p] || result.samples.has(p)) {
            assert.equal(outline[p], 1);
            counts[section(x, y)]++;
        }
    }
    for (let k = 0; k < totals.length; k++) assert.ok(counts[k] >= totals[k] * .75, `${k}: ${counts[k]}/${totals[k]}`);
});

test("detects without editing, then places a single copy and applies a local, undoable mask patch", async () => {
    const image = fixture();
    const { width, height, original, composite, mask, evidence } = image;
    const bottom = { id: 3, kind: "adjustment" };
    const group = { id: 2, name: "调色组", kind: "group", visible: true, layers: [bottom] };
    const calls = [];
    const originalLayer = { id: 4, kind: "normal", name: "图层 2", visible: true, opacity: 100,
        async duplicate() {
            calls.push("duplicate");
            return { ...this, id: 5, async move(target, placement) {
                assert.equal(target, bottom);
                assert.equal(placement, "after");
                group.layers.push(this);
            } };
        },
    };
    const doc = { id: 1, width, height, mode: "RGB", bitsPerChannel: 8, activeLayers: [group],
        activeHistoryState: { id: 19 }, layers: [group, originalLayer], selection: { bounds: null },
        async createPixelLayer({ name }) {
            const layer = { id: 6, name, move: async (target, placement) => {
                assert.equal(placement, "before");
                assert.equal(target.name, "图层 2 拷贝");
                this.layers.shift();
                group.layers.splice(group.layers.indexOf(target), 0, layer);
            } };
            this.layers.unshift(layer);
            return layer;
        },
    };
    const bounds = { left: 0, top: 0, right: width, bottom: height };
    function pixels(data, components) {
        return { sourceBounds: bounds, imageData: { width, height, components, componentSize: 8,
            async getData() { return data; }, dispose() {} } };
    }
    const photoshop = {
        app: { documents: [doc], activeDocument: doc },
        action: { async batchPlay([command]) {
            return [command._target[0]._id === group.id ? { hasUserMask: true, mode: { _value: "passThrough" } } : {}];
        } },
        constants: { DocumentMode: { RGB: "RGB" }, BitsPerChannelType: { EIGHT: 8 },
            LayerKind: { GROUP: "group", NORMAL: "normal" }, ElementPlacement: { PLACEAFTER: "after", PLACEBEFORE: "before" } },
        imaging: {
            async getPixels(args) { return pixels(args.layerID ? original : composite, 4); },
            async getLayerMask() { return pixels(mask, 1); },
            async createImageDataFromBuffer(data, options) { return { data, ...options, dispose() {} }; },
            async putLayerMask(options) { calls.push(options); },
            async putPixels(options) { calls.push(options); },
        },
        core: { async executeAsModal(task) { return task({ hostControl: {
            async suspendHistory() { calls.push("history-start"); return 1; },
            async resumeHistory(id, commit) { calls.push(commit); },
        } }); } },
    };
    const load = Module._load;
    Module._load = function (name, ...args) { return name === "photoshop" ? photoshop : load.call(this, name, ...args); };
    let host;
    try { host = require("../plugin/host/retouch/edgePushHost"); }
    finally { Module._load = load; }

    const source = await host.read();
    const preview = host.detect({ id: source.id, reach: 2, encoded: Buffer.from(evidence).toString("base64") });
    assert.equal(preview.count, 16);
    assert.deepEqual(calls, []);
    doc.activeHistoryState = { id: 20 };
    await assert.rejects(host.apply({ id: source.id }), /重新检测/);
    assert.deepEqual(calls, []);
    const fresh = await host.read();
    host.detect({ id: fresh.id, reach: 2, encoded: Buffer.from(evidence).toString("base64") });
    await host.apply({ id: fresh.id });
    assert.deepEqual(calls.slice(0, 2), ["history-start", "duplicate"]);
    assert.equal(calls[2].layerID, group.id);
    assert.equal(calls[2].replace, false);
    assert.deepEqual(calls[2].targetBounds, { left: 7, top: 2 });
    assert.equal(calls[2].imageData.width, 2);
    assert.equal(calls.at(-1), true);
    assert.equal(group.layers.at(-1).name, "自动推边 · 原图");
    assert.equal((await host.read()).sourceName, "自动推边 · 原图");
    group.layers.at(-1).name = "图层 2 拷贝";

    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const p = y * width + x;
        const cloth = x <= 8;
        original.set(x === 8 ? [147, 89, 76, 255] : cloth ? [137, 79, 66, 255] : [184, 128, 93, 255], p * 4);
        composite.set(x === 8 ? [247, 246, 246, 255] : cloth ? [224, 220, 221, 255] : [184, 128, 93, 255], p * 4);
        mask[p] = cloth ? 255 : 0;
        evidence[p] = 0;
    }
    calls.length = 0;
    const fringe = await host.read();
    const marked = host.detect({ id: fringe.id, reach: 5, encoded: Buffer.from(evidence).toString("base64") });
    assert.equal(marked.count, 0);
    assert.equal(marked.fringeCount, 10);
    assert.deepEqual(Buffer.from(marked.marked, "base64").subarray(image.index(8, 5) * 4, image.index(8, 5) * 4 + 4),
        Buffer.from([255, 159, 62, 255]));
    assert.deepEqual(calls, []);
    const repaired = await host.apply({ id: fringe.id });
    assert.equal(repaired.fringeCount, 10);
    assert.equal(doc.layers[0], group);
    assert.equal(group.layers.at(-2).name, "自动推边 · 白边修复");
    assert.equal(group.layers.at(-1).name, "图层 2 拷贝");
    assert.deepEqual(calls[1].targetBounds, { left: 8, top: 1 });
    assert.equal(calls[1].layerID, 6);
    assert.deepEqual([...calls[1].imageData.data.subarray(0, 4)], [137, 79, 66, 255]);
    assert.equal(calls.at(-1), true);
});
