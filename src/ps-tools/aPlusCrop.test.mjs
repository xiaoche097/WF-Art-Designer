import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { A_PLUS, annotateCropBlankRatios, cropAPlusRegion, cropBlankRatio, detectAPlusCrops } from "./aPlusCrop.js";

function image(width, height, boxes) {
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    for (const { x, y, width: w, height: h } of boxes) {
        for (let row = y; row < y + h; row++) {
            for (let column = x; column < x + w; column++) {
                data[(row * width + column) * 4] = (row + column) % 70;
                data[(row * width + column) * 4 + 1] = 80;
            }
        }
    }
    return { data, width, height };
}

test("documents that are exact multiples of the spec are cut from the top-left on a fixed grid", () => {
    const six = Array.from({ length: 6 }, (_, row) => ({
        x: 0, y: row * 600, width: 1464, height: 600, exact: true,
    }));
    assert.deepEqual(detectAPlusCrops(image(1464, 3600, six), 1464, 3600), { pc: six, sj: [] });
    const at2x = [{ x: 0, y: 0, width: 2928, height: 1200, exact: true }];
    assert.deepEqual(detectAPlusCrops(image(2928, 1200, at2x), 2928, 1200), { pc: at2x, sj: [] });
    assert.deepEqual(cropAPlusRegion({ x: 0, y: 0, width: 599, height: 450 }, A_PLUS.sj), []);
});

test("mixed A+ plans detect stacked and side-by-side PC and mobile panels", () => {
    const pc = [{ x: 0, y: 0, width: 1464, height: 600 }];
    const sj = [{ x: 1524, y: 0, width: 600, height: 450 }];
    assert.deepEqual(detectAPlusCrops(image(2124, 600, [...pc, ...sj]), 2124, 600), { pc, sj });
});

test("blank crop ratios mark empty tiles so the panel can skip them", () => {
    const source = image(1464, 1200, [{ x: 0, y: 600, width: 1464, height: 600 }]);
    const blankTile = { x: 0, y: 0, width: 1464, height: 600 };
    const filledTile = { x: 0, y: 600, width: 1464, height: 600 };
    assert.equal(cropBlankRatio(source, blankTile, 1464, 1200), 1);
    assert.ok(cropBlankRatio(source, filledTile, 1464, 1200) < .1);
    const plans = annotateCropBlankRatios(source, 1464, 1200, { pc: [blankTile, filledTile], sj: [] });
    assert.deepEqual(plans.pc.map(crop => crop.blank), [1, 0]);
    assert.deepEqual(plans.sj, []);
});

const jsx = readFileSync(new URL("../../plugin/ps-scripts/rename-from-list.jsx", import.meta.url), "utf8")
    .replace(/^\uFEFF?#target photoshop/m, "").replace(/batchRenameFromList\(\);\s*$/, "");

function selectedGroups({ ids, indices, background, docOnly = false }) {
    const layers = new Map(Array.from({ length: 10 }, (_, index) => [index + 1, {
        layerID: index + 1, itemIndex: 21 - index, layerSection: index === 9 ? "layerSectionContent" : "layerSectionStart",
    }]));
    const props = { targetLayersIDs: ids, targetLayers: indices };
    const context = {
        charIDToTypeID: key => key, stringIDToTypeID: key => key, typeIDToStringID: key => key,
        ActionReference: function () {
            this.putProperty = (_, key) => { this.property = key; };
            this.putEnumerated = type => { this.type = type; };
            this.putIdentifier = (_, id) => { this.id = id; };
            this.putIndex = (_, index) => { this.index = index; };
        },
        executeActionGet(ref) {
            if (ref.type === "Dcmn") {
                return {
                    hasKey: key => Boolean(props[key]) && (!docOnly || !ref.property),
                    getList: key => ({ count: props[key].length, getReference: index => ({
                        getIdentifier: () => props[key][index], getIndex: () => props[key][index],
                    }) }),
                };
            }
            const layer = ref.index != null ? [...layers.values()].find(entry => entry.itemIndex === ref.index) : layers.get(ref.id ?? 1);
            return { getInteger: key => layer[key], getEnumerationValue: key => layer[key] };
        },
        doc: { get backgroundLayer() { if (background) return {}; throw new Error("no background"); } },
    };
    return Array.from(runInNewContext(`${jsx}\ngetSelectedGroupsTopToBottom(doc);`, context), group => group.id);
}

test("rename counts all nine selected groups in stack order and ignores pixel layers", () => {
    assert.deepEqual(selectedGroups({ ids: [4, 9, 10, 2, 3, 7, 1, 6, 5, 8, 3] }), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test("rename can read document-level selection or index lists with and without background", () => {
    assert.deepEqual(selectedGroups({ ids: [2, 1], docOnly: true }), [1, 2]);
    assert.deepEqual(selectedGroups({ ids: [1], indices: [19, 20] }), [1, 2]);
    assert.deepEqual(selectedGroups({ indices: [20, 21], background: true }), [1, 2]);
    assert.deepEqual(selectedGroups({}), [1]);
});
