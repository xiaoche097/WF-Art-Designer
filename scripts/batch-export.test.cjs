const assert = require("node:assert/strict");
const test = require("node:test");
const Module = require("node:module");

test("replaces matching JPG and PNG files after encoding, preserves failed exports, and rejects duplicate targets", async () => {
    const layers = [
        { id: 1, kind: "curves", visible: true, isClippingMask: true },
        { id: 2, name: "look.jpg", kind: "pixel", visible: true },
        { id: 3, name: "look second", kind: "group", visible: false, layers: [
            { id: 31, name: "内层 1", kind: "pixel", visible: true },
            { id: 32, name: "内层 2", kind: "pixel", visible: false },
        ] },
        { id: 4, name: "CON", kind: "pixel", visible: false },
        { id: 5, name: "failed", kind: "pixel", visible: false },
        { id: 6, name: "curves", kind: "curves", visible: true },
    ];
    for (const layer of layers[2].layers) layer.parent = layers[2];
    function makeFolder(existing = []) {
        const files = new Set(existing);
        return {
            isFolder: true, files,
            async getEntries() { return Array.from(files, name => ({ name })); },
            async createFile(name, { overwrite }) {
                assert.equal(overwrite, false);
                assert.ok(!files.has(name));
                return { name, files, async delete() { files.delete(name); }, async read() { return [255, 216, 255, 217]; } };
            },
            async renameEntry(file, name, options) {
                assert.equal(options.overwrite, true);
                assert.ok(files.delete(file.name));
                const previous = [...files].find(path => path.toLowerCase() === name.toLowerCase());
                if (previous) files.delete(previous);
                files.add(name);
            },
        };
    }
    const folder = makeFolder(["LOOK.JPG", "failed.jpg", "内层 2.PNG"]), temporary = makeFolder();
    const saves = [], copies = [], progress = [];
    const doc = {
        id: 40, title: "Lookbook", width: 1800, height: 2400, mode: "rgb", bitsPerChannel: 8,
        layers, activeLayers: [layers[1], layers[2]],
        async duplicate(_name, merged) {
            assert.equal(merged, false);
            const copy = {
                id: 50 + copies.length, layers: structuredClone(layers), width: this.width, height: this.height, colorProfileName: "Display P3",
                async closeWithoutSaving() { this.closed = true; },
                async convertProfile(profile) { this.colorProfileName = profile; },
                async resizeImage(width, height) { this.width = width; this.height = height; },
                saveAs: { async jpg(entry, options, asCopy) {
                    assert.ok(asCopy && options.embedColorProfile);
                    assert.equal(options.matteColor, "white");
                    const visible = copy.layers.filter(layer => layer.visible).map(layer => layer.id);
                    entry.files.add(entry.name);
                    if (visible.includes(5)) throw Error("encoder failed");
                    saves.push({ visible, quality: options.quality, size: [copy.width, copy.height], profile: copy.colorProfileName });
                }, async png(entry, options, asCopy) {
                    assert.ok(asCopy);
                    assert.deepEqual(options, {});
                    assert.match(entry.name, /\.png$/);
                    assert.deepEqual(copy.layers.filter(layer => layer.visible).map(layer => layer.id), [3]);
                    assert.deepEqual(copy.layers[2].layers.map(layer => layer.visible), [false, true]);
                    entry.files.add(entry.name);
                } },
            };
            copies.push(copy);
            return copy;
        },
    };
    const photoshop = {
        app: { documents: [doc], activeDocument: doc },
        core: { async executeAsModal(task) {
            const registered = [];
            try {
                return await task({ isCancelled: false, reportProgress({ value }) { assert.ok(value <= 1); },
                    hostControl: { async registerAutoCloseDocument(id) { registered.push(id); } } });
            } finally {
                for (const id of registered) await copies.find(copy => copy.id === id).closeWithoutSaving();
            }
        } },
        constants: { LayerKind: { NORMAL: "pixel", GROUP: "group" }, DocumentMode: { RGB: "rgb" }, BitsPerChannelType: { EIGHT: 8 },
            Intent: { RELATIVECOLORIMETRIC: "relative" }, MatteColor: { WHITE: "white" } },
    };
    const uxp = { storage: { formats: { binary: "binary" }, localFileSystem: {
        getTemporaryFolder: async () => temporary,
        getEntryForPersistentToken: async token => token === "photos" ? folder : null,
    } } };
    const load = Module._load;
    Module._load = function (name, ...args) {
        if (name === "photoshop") return photoshop;
        if (name === "uxp") return uxp;
        if (name === "./retouch/retouchHost") return { toBase64: value => Buffer.from(value).toString("base64") };
        return load.call(this, name, ...args);
    };
    let host;
    try { host = require("../plugin/host/batchExportHost"); }
    finally { Module._load = load; }

    assert.deepEqual(host.list().layers.map(({ id }) => id), [2, 3]);
    assert.equal(host.list().selectedCount, 2);
    assert.equal((await host.preview({ docId: 40, layerId: 2 })).uri, "data:image/jpeg;base64,/9j/2Q==");
    assert.deepEqual(saves.shift().visible, [1, 2]);
    assert.equal(temporary.files.size, 0);
    const settings = { format: "jpg", folderToken: "photos", quality: 7, scale: 50, convertSRGB: true };
    await assert.rejects(host.run({ ...settings, docId: 9, ids: [2], selectedCount: 1 }), /文档已切换/);
    await assert.rejects(host.run({ ...settings, docId: 40, ids: [2, 4], selectedCount: 2 }), /选中的图层已变化/);
    layers[2].name = "LOOK";
    await assert.rejects(host.run({ ...settings, docId: 40, ids: [2, 3], selectedCount: 2 }), /本批次有多个选中项/);
    assert.deepEqual([...folder.files], ["LOOK.JPG", "failed.jpg", "内层 2.PNG"]);
    layers[2].name = "look second";
    doc.activeLayers = [layers[2], layers[1], layers[3], layers[4], layers[5]];
    const result = await host.run({ ...settings, docId: 40, ids: [2, 3, 4, 5], selectedCount: 5 }, update => progress.push(update.done));
    assert.deepEqual(result.files, ["look.jpg", "look second.jpg", "_CON.jpg"]);
    assert.deepEqual(result.failures, [{ name: "failed", detail: "encoder failed" }]);
    assert.deepEqual([...folder.files], ["failed.jpg", "内层 2.PNG", ...result.files]);
    assert.deepEqual(saves.map(item => item.visible), [[1, 2], [3], [4]]);
    for (const item of saves) {
        assert.equal(item.quality, 12);
        assert.deepEqual(item.size, [900, 1200]);
        assert.equal(item.profile, "sRGB IEC61966-2.1");
    }
    assert.deepEqual(copies[1].layers[2].layers.map(layer => layer.visible), [true, false]);
    assert.deepEqual(layers.map(layer => layer.visible), [true, true, false, false, false, true]);
    assert.deepEqual(progress, [1, 2, 3, 4]);
    assert.equal(copies.length, 2);
    assert.ok(copies.every(copy => copy.closed));

    doc.activeLayers = [layers[2].layers[1]];
    assert.deepEqual(host.list().layers.map(({ id }) => id), [32]);
    const png = await host.run({ ...settings, format: "png", quality: undefined, docId: 40, ids: [32], selectedCount: 1 }, () => {});
    assert.deepEqual(png.files, ["内层 2.png"]);
    assert.deepEqual([...folder.files], ["failed.jpg", ...result.files, "内层 2.png"]);
    assert.equal(copies[2].closed, true);
    assert.deepEqual(layers[2].layers.map(layer => layer.visible), [true, false]);
});
