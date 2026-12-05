const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const recolor = require("../src/retouch/recolorCore.js");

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
});
