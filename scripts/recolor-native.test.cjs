const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const recolor = require("../src/retouch/recolorCore.js");
const { buildUpperGarmentSample } = require("../src/retouch/clothScope.js");

function sample(rgb) {
    const width = 20, height = 20;
    const data = new Uint8Array(width * height * 4);
    for (let p = 0; p < width * height; p++) {
        const shade = p % width - 10;
        data.set([...rgb.map(channel => channel + shade), 255], p * 4);
    }
    return { width, height, data };
}

const source = sample([123, 146, 171]);
const reference = sample([167, 64, 102]);
const stats = {
    src: recolor.analyzeSource(source, new Float32Array(400).fill(1)),
    ref: recolor.analyzeReference(reference, { x: 0, y: 0, width: 20, height: 20 }),
};

test("automatic SKU sampling isolates the upper garment from skin, hair and similarly colored lower garments", () => {
    const width = 52, height = 52, count = width * height;
    const pixels = new Uint8ClampedArray(count * 4);
    const atr = new Float32Array(count * 18).fill(-5);
    const selfie = new Float32Array(count * 6).fill(-5);
    const topColor = [72, 96, 141];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const p = y * width + x;
        const head = y >= 4 && y < 13 && x >= 19 && x < 33;
        const skin = head && x >= 23 || y >= 15 && y < 32 && x >= 12 && x < 18;
        const hair = head && !skin || y >= 13 && y < 22 && x >= 18 && x < 22;
        const top = y >= 13 && y < 32 && x >= 18 && x < 34 && !hair;
        const pants = y >= 32 && y < 48 && x >= 18 && x < 34;
        const bag = y >= 17 && y < 29 && x >= 34 && x < 43;
        // The portrait model must protect skin and hair even where the garment model mislabels them.
        atr[(top || skin || hair ? 4 : pants ? 6 : bag ? 16 : 0) * count + p] = 4;
        if (top && y < 24) {
            atr[4 * count + p] = 2;
            atr[7 * count + p] = 4;
        } else if (top && y < 26) {
            atr[7 * count + p] = 3.5;
        }
        selfie[p * 6 + (skin ? 2 : hair ? 1 : top || pants ? 4 : bag ? 5 : 0)] = 4;
        const rgb = top ? topColor : pants || bag ? [91, 106, 154] : skin ? [189, 123, 86] : hair ? [55, 50, 45] : [218, 217, 212];
        pixels.set([...rgb, 255], p * 4);
    }
    const mask = buildUpperGarmentSample({ width, height, pixels }, atr, selfie);
    assert.ok(mask[24 * width + 27]);
    assert.ok(mask[19 * width + 27]);
    assert.ok(mask.every((weight, p) => !weight || topColor.every((channel, c) => pixels[p * 4 + c] === channel)));
    const result = recolor.analyzeReferenceMask({ width, height, data: pixels }, mask);
    assert.deepEqual(result.rgb, topColor);
    assert.equal(result.method, "reference-upper-garment");

    const withoutLower = atr.slice();
    withoutLower.fill(-5, 6 * count, 7 * count);
    const strictlyUpper = buildUpperGarmentSample({ width, height, pixels }, withoutLower, selfie);
    assert.equal(strictlyUpper[19 * width + 27], 0);

    atr.fill(-5, 4 * count, 5 * count);
    const noTop = buildUpperGarmentSample({ width, height, pixels }, atr, selfie);
    assert.ok(noTop.every(value => value === 0));
    assert.throws(() => recolor.analyzeReferenceMask({ width, height, data: pixels }, noTop), /未识别到足够可靠的上衣/);
});

test("solid fill is independent of color strength in the preview and native recipe", () => {
    for (const mode of ["mode1", "mode2"]) {
        const opts = { matchMode: mode, colorStrength: .6 };
        const noFill = recolor.buildNativeRecipe(stats, { ...opts, solidFill: 0 });
        const fullFill = recolor.buildNativeRecipe(stats, { ...opts, solidFill: 1 });
        const zero = noFill.layers.find(layer => layer.kind === "solid");
        const full = fullFill.layers.find(layer => layer.kind === "solid");
        assert.deepEqual(full, { ...zero, fillOpacity: 1 });
        assert.equal(zero.fillOpacity, 0);
        assert.equal(full.opacity, .6);
        assert.deepEqual(noFill.layers.filter(layer => layer.kind !== "solid"),
            fullFill.layers.filter(layer => layer.kind !== "solid"));

        const input = [123, 146, 171];
        const render = fill => recolor.buildPipelineMode(stats, { ...opts, solidFill: fill }).transform(input);
        const empty = render(0), filled = render(1), half = render(.5);
        assert.notDeepEqual(empty, filled);
        for (let channel = 0; channel < 3; channel++) {
            assert.ok(Math.abs(half[channel] - (empty[channel] + filled[channel]) / 2) <= 1);
        }
    }
    for (const mode of ["mode3", "mode4"]) {
        assert.ok(!recolor.buildNativeRecipe(stats, { matchMode: mode, solidFill: 1 }).layers.some(layer => layer.kind === "solid"));
    }
    const legacy = recolor.buildNativeRecipe(stats).layers.find(layer => layer.kind === "solid");
    assert.equal(legacy.fillOpacity, Math.round(.75 * 255) / 255);
});

test("levels recolor aligns a pale reference while keeping garment shadows and highlights separated", () => {
    const native = require("../plugin/host/retouch/recolorNative.js");
    const pale = {
        src: { rgb: [103, 107, 113], p10: 62, p50: 107, p90: 151 },
        ref: { rgb: [222, 214, 199], p10: 212, p50: 215, p90: 218 },
    };
    const options = { matchMode: "mode5", colorStrength: 1 };
    const recipe = native.validate(recolor.buildNativeRecipe(pale, options));
    const [levels, color] = recipe.layers;
    assert.equal(levels.kind, "levels");
    assert.equal(color.blend, "color");
    assert.deepEqual(color.rgb, pale.ref.rgb);
    assert.deepEqual(native.descriptor(levels).using.type.adjustment[0].input, levels.input);
    assert.deepEqual(native.descriptor(levels).using.type.adjustment[0].output, levels.output);
    assert.throws(() => native.descriptor({ ...levels, input: [100, 100] }), /黑白点/);
    assert.equal(native.validatePreviewSettings(options).matchMode, "mode5");

    const { transform } = recolor.buildPipelineMode(pale, options);
    const shadow = recolor.lum(...transform([62, 62, 62]));
    const mid = recolor.lum(...transform(pale.src.rgb));
    const highlight = recolor.lum(...transform([151, 151, 151]));
    assert.ok(Math.abs(mid - recolor.lum(...pale.ref.rgb)) <= 2);
    assert.ok(mid - shadow >= 20 && highlight - mid >= 15 && highlight < 255);
    const zero = { ...options, colorStrength: 0 };
    assert.deepEqual(recolor.buildPipelineMode(pale, zero).transform(pale.src.rgb), pale.src.rgb);
    assert.ok(recolor.buildNativeRecipe(pale, zero).layers.every(layer => layer.opacity === 0));
});

test("Photoshop writes editable fills, rejects stale reads and safely handles existing SKU groups", async () => {
    const commands = [];
    const histories = [];
    const previousLayers = [{ name: "柔和明暗—曲线" }, { name: "主色匹配—RGB曲线" }, { name: "手动微调" }];
    const previous = { id: 8, name: "SKU 0", kind: "group", visible: true, layers: previousLayers };
    const custom = { id: 9, name: "手工目录", kind: "group", visible: true, layers: [] };
    const target = { id: 10, name: "服装", kind: "group", layers: [previous, custom] };
    let nextId = 11;
    function mockImage(data, components) {
        return { imageData: { width: 20, height: 20, components, componentSize: 8,
            async getData() { return data; }, dispose() {} } };
    }
    const document = {
        id: 1, width: 20, height: 20, layers: [target], activeLayers: [], selection: { bounds: null },
        activeHistoryState: { id: 70 },
        async createLayerGroup({ name }) {
            return { id: nextId++, name, kind: "group", layers: [], async move(other, placement) {
                if (placement === "inside") other.layers.push(this);
                else {
                    target.layers.splice(target.layers.indexOf(this), 1);
                    target.layers.splice(target.layers.indexOf(other), 0, this);
                }
            } };
        },
    };
    const photoshop = {
        app: { documents: [document], activeDocument: document },
        action: {
            async batchPlay([command]) {
                commands.push(command);
                if (command._obj === "get") return [{ hasUserMask: true, mode: { _value: "passThrough" } }];
                if (command._obj === "make") document.activeLayers = [{
                    id: nextId++, name: command.using.name, kind: "adjustment", async move(group) { group.layers.push(this); },
                }];
                return [{}];
            },
        },
        imaging: {
            async getPixels() {
                assert.equal(previous.visible, false);
                assert.equal(custom.visible, true);
                return mockImage(source.data, 4);
            },
            async getLayerMask() { return mockImage(new Uint8Array(400).fill(255), 1); },
        },
        constants: { LayerKind: { GROUP: "group" }, ElementPlacement: { PLACEINSIDE: "inside", PLACEBEFORE: "before" } },
        core: { executeAsModal: task => task({ hostControl: {
            async suspendHistory() { return target.layers.map(layer => [layer, layer.visible]); },
            async resumeHistory(snapshot, success) {
                histories.push(success);
                if (!success) for (const [layer, visible] of snapshot) layer.visible = visible;
                else document.activeHistoryState.id++;
            },
        } }) },
    };
    const load = Module._load;
    Module._load = function (name, ...args) {
        return name === "photoshop" ? photoshop : load.call(this, name, ...args);
    };
    let host;
    try { host = require("../plugin/host/retouch/retouchHost.js"); }
    finally { Module._load = load; }

    const items = [1, .75, 0].map((solidFill, index) => ({
        name: "SKU " + index,
        recipe: recolor.buildNativeRecipe(stats, { colorStrength: 1, solidFill }),
    }));
    const request = { docId: document.id, layerId: target.id };
    const read = await host.read(request);
    assert.equal(read.revision, 70);
    assert.equal(previous.visible, true);
    assert.deepEqual(read.existingSkus, [{ name: "SKU 0", managed: true }, { name: "手工目录", managed: false }]);
    const before = target.layers.length;
    await assert.rejects(host.place({ ...request, revision: read.revision - 1, items }), /重新读取原图/);
    await assert.rejects(host.place({ ...request, revision: read.revision, collision: "update",
        items: [{ ...items[0], name: custom.name }] }), /无法安全更新/);
    assert.equal(target.layers.length, before);
    const response = await host.place({ ...request, revision: read.revision, collision: "update", items });
    assert.equal(response.count, 3);
    assert.equal(response.updated, 1);
    assert.equal(previous.name, "SKU 0（备份）");
    assert.equal(previous.visible, false);
    assert.equal(previous.layers, previousLayers);
    assert.equal(custom.visible, true);
    assert.equal(target.layers.find(layer => layer.name === "SKU 0").visible, true);
    assert.deepEqual(commands.filter(command => command.to?.fillOpacity).map(command => command.to.fillOpacity._value),
        [100, 75, 0]);
    assert.deepEqual(commands.filter(command => command.using?.type?._obj === "solidColorLayer")
        .map(command => command.using.opacity._value), [100, 100, 100]);
    const additional = await host.place({ ...request, revision: 71, collision: "add", items: [items[0]] });
    assert.equal(additional.groups[0].name, "SKU 0（2）");
    assert.equal(target.layers.find(layer => layer.name === "SKU 0").visible, false);
    assert.deepEqual(histories, [false, true, true]);
    const levels = recolor.buildNativeRecipe(stats, { matchMode: "mode5" });
    const withLevels = await host.place({ ...request, revision: 72, items: [{ name: "色阶 SKU", recipe: levels }] });
    assert.ok(withLevels.source.existingSkus.some(sku => sku.name === "色阶 SKU" && sku.managed));
    assert.ok(commands.some(command => command.using?.type?._obj === "levels"));
});
