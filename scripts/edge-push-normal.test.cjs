const assert = require("node:assert/strict");
const test = require("node:test");
const { distance, shiftPixels } = require("../plugin/host/retouch/edgePushNormalCore");

function boundaryFixture(width = 32, height = 32) {
    const mask = new Uint8Array(width * height);
    const rgba = new Uint8ClampedArray(width * height * 4);
    const index = (x, y) => y * width + x;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const inside = x < 16;
            mask[index(x, y)] = inside ? 255 : 0;
            rgba.set(inside ? [137, 79, 66, 255] : [184, 128, 93, 255], index(x, y) * 4);
        }
    }
    return { width, height, mask, rgba, index };
}

test("distance field grows from the target class with unit-step Euclidean distances", () => {
    const size = 7;
    const binary = new Uint8Array(size * size).fill(1);
    binary[3 * size + 3] = 0;
    const field = distance(binary, size, size, 0);
    assert.equal(field[3 * size + 3], 0);
    assert.ok(Math.abs(field[3 * size + 2] - 1) < 1e-6);
    assert.ok(Math.abs(field[2 * size + 2] - Math.SQRT2) < 1e-6);
});

test("outward push pulls outside color onto the inner edge; inward push keeps a uniform interior intact", () => {
    const { width, height, mask, rgba, index } = boundaryFixture();

    const outward = shiftPixels(rgba, mask, width, height, { amount: 1.5, band: 4, dir: 1 });
    assert.ok(outward.changed > 0, "outward push should repaint the inner edge");
    assert.equal(outward.rgba.length, rgba.length);
    for (let p = 0; p < width * height; p++) assert.equal(outward.rgba[p * 4 + 3], 255);
    // 内部远离边界、外侧远离边界的像素保持原色
    for (let y = 4; y < height - 4; y++) {
        for (let x = 4; x < 12; x++) {
            assert.deepEqual([...outward.rgba.subarray(index(x, y) * 4, index(x, y) * 4 + 4)], [137, 79, 66, 255]);
        }
        for (let x = 20; x < width - 4; x++) {
            assert.deepEqual([...outward.rgba.subarray(index(x, y) * 4, index(x, y) * 4 + 4)], [184, 128, 93, 255]);
        }
    }

    const inward = shiftPixels(rgba, mask, width, height, { amount: 1.5, band: 4, dir: -1 });
    assert.ok(inward.changed > 0, "inward push should repaint the outside fringe with interior color");
    assert.equal(inward.rgba.length, rgba.length);
    for (let p = 0; p < width * height; p++) assert.equal(inward.rgba[p * 4 + 3], 255);
    // 远离边界的内部与外侧像素保持原色
    for (let y = 4; y < height - 4; y++) {
        for (let x = 4; x < 12; x++) {
            assert.deepEqual([...inward.rgba.subarray(index(x, y) * 4, index(x, y) * 4 + 4)], [137, 79, 66, 255]);
        }
        for (let x = 20; x < width - 4; x++) {
            assert.deepEqual([...inward.rgba.subarray(index(x, y) * 4, index(x, y) * 4 + 4)], [184, 128, 93, 255]);
        }
    }
});

test("rejects an all-black or all-white mask, mismatched buffers and invalid options", () => {
    const { width, height, mask, rgba } = boundaryFixture();
    const emptyMask = new Uint8Array(width * height);
    const fullMask = new Uint8Array(width * height).fill(255);
    assert.throws(() => shiftPixels(rgba, emptyMask, width, height, { amount: 1.5, band: 4, dir: 1 }), /全黑/);
    assert.throws(() => shiftPixels(rgba, fullMask, width, height, { amount: 1.5, band: 4, dir: 1 }), /全白/);
    assert.throws(() => shiftPixels(rgba, mask.subarray(1), width, height, { amount: 1.5, band: 4, dir: 1 }), /尺寸不一致/);
    assert.throws(() => shiftPixels(rgba, mask, width, height, { amount: 0, band: 4, dir: 1 }), /幅度无效/);
    assert.throws(() => shiftPixels(rgba, mask, width, height, { amount: 1.5, band: 4, dir: 2 }), /方向无效/);
});
