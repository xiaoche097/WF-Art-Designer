const assert = require("node:assert/strict");
const Module = require("node:module");
const { test } = require("node:test");
const { composite, constrainMask, insideGarment, insetConfidenceMask, resizeMask } = require("../plugin/host/retouch/clothComposite");

test("garment and shoe scope erodes boundaries and never accepts skin, accessories or background", () => {
    const width = 9, height = 5;
    const regions = Uint8Array.from({ length: width * height }, (_, p) =>
        p % width < 4 ? 1 : p % width > 4 ? 4 : 0);
    const mask = new Uint8Array(regions.length).fill(255);
    mask[2 * width + 1] = 170;
    const clothing = insideGarment(mask, regions, width, height);
    const shoes = insideGarment(mask, regions, width, height, true);
    assert.equal(clothing[2 * width + 1], 170);
    assert.equal(clothing[2 * width + 2], 213);
    assert.equal(clothing[2 * width + 3], 0);
    assert.equal(shoes[2 * width + 6], 255);
    for (let p = 0; p < regions.length; p++) {
        if (regions[p] !== 1) assert.equal(clothing[p], 0);
        if (regions[p] !== 4) assert.equal(shoes[p], 0);
    }
});

test("model boundaries and ambiguous pixels remain protected when the mask is enlarged", () => {
    const width = 18, height = 14;
    const regions = Uint8Array.from({ length: width * height }, (_, p) => p % width < 11 ? 1 : 2);
    const confidence = new Uint8Array(regions.length).fill(255);
    const at = (x, y) => y * width + x;
    regions[at(4, 6)] = 0; // Small hand or accessory inside the garment outline.
    confidence[at(7, 6)] = 0; // Below the model's confidence threshold.
    const mask = insetConfidenceMask(confidence, regions, width, height);
    for (const [x, y] of [[4, 6], [3, 5], [4, 8], [7, 6], [8, 5], [10, 5], [11, 5]]) {
        assert.equal(mask[at(x, y)], 0);
    }
    assert.equal(mask[at(4, 9)], 85);
    assert.equal(mask[at(14, 6)], 170);
    const scaled = resizeMask(mask, width, height, width * 3, height * 3);
    const rgba = new Uint8Array(scaled.length * 4).fill(128);
    for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
    const result = renderTone(rgba, width * 3, height * 3, new Float32Array(mask.length).fill(32),
        width, height, scaled, 100);
    for (let p = 0; p < scaled.length; p++) {
        if (!scaled[p]) assert.deepEqual(result.subarray(p * 4, p * 4 + 4), rgba.subarray(p * 4, p * 4 + 4));
    }
    assert.ok(result.some((value, i) => value !== rgba[i]));
});
const { buildToneField, buildToneBands, buildGarmentRelief, combineToneBands, renderTone } = require("../plugin/host/retouch/clothTone");

test("clothing intensity lifts fold shadows without changing alpha or unmasked pixels", () => {
    const width = 160, height = 100;
    const mask = new Uint8Array(width * height);
    const rgba = new Uint8Array(mask.length * 4);
    for (let y = 0, p = 0; y < height; y++) {
        for (let x = 0; x < width; x++, p++) {
            const value = 175 - (Math.abs(x - 80) <= 2 ? 25 : 0) + (y % 2 ? 6 : 0);
            rgba.set([value + 15, value, value - 15, x === 60 ? 100 : 255], p * 4);
            if (x > 20 && x < 140) mask[p] = 255;
        }
    }
    const field = buildToneField(rgba, mask, width, height);
    const at = (x, y) => (y * width + x) * 4;
    const slight = renderTone(rgba, width, height, field, width, height, mask, 30);
    const strong = renderTone(rgba, width, height, field, width, height, mask, 100);
    assert.deepEqual(renderTone(rgba, width, height, field, width, height, mask, 0), rgba);
    assert.ok(strong[at(80, 48)] > slight[at(80, 48)]);
    assert.ok(slight[at(80, 48)] > rgba[at(80, 48)]);
    assert.ok(strong[at(80, 49)] - strong[at(80, 48)] >= 6);
    assert.equal(strong[at(80, 48)] - strong[at(80, 48) + 1], 15);
    const bands = buildToneBands(rgba, mask, width, height);
    const off = combineToneBands(bands, { fine: 0, coarse: 0 });
    const fineOnly = combineToneBands(bands, { fine: 100, coarse: 0 });
    const coarseOnly = combineToneBands(bands, { fine: 0, coarse: 100 });
    assert.ok(off.every(value => value === 0));
    assert.notDeepEqual(fineOnly, coarseOnly);
    assert.ok(fineOnly[48 * width + 79] > 0);
    const labels = Uint8Array.from(mask, (_, p) => p % width < 80 ? 1 : 2);
    const onlyUpper = combineToneBands(bands, { upper: 100, lower: 0, fine: 100, coarse: 100 }, labels);
    assert.ok(onlyUpper[48 * width + 79] > 0);
    assert.equal(onlyUpper[48 * width + 80], 0);
    for (let p = 0; p < mask.length; p++) {
        assert.equal(strong[p * 4 + 3], rgba[p * 4 + 3]);
        if (!mask[p] || rgba[p * 4 + 3] !== 255) {
            assert.deepEqual(strong.subarray(p * 4, p * 4 + 4), rgba.subarray(p * 4, p * 4 + 4));
        }
    }
});

test("independent garment controls isolate tone estimates and brush edits only affect blending", () => {
    const width = 160, height = 100;
    const regions = Uint8Array.from({ length: width * height }, (_, p) => p < width * 50 ? 1 : 2);
    const mask = new Uint8Array(regions.length).fill(255);
    const rgba = new Uint8Array(regions.length * 4);
    for (let p = 0; p < regions.length; p++) {
        const x = p % width;
        const tone = regions[p] === 1 ? 200 : 120 - (Math.abs(x - 80) <= 2 ? 25 : 0);
        rgba.set([tone, tone, tone, 255], p * 4);
    }
    const bands = buildToneBands(rgba, mask, width, height, regions);
    const independent = { fine: 0, coarse: 0, lowerFine: 100, lowerCoarse: 0 };
    const field = combineToneBands(bands, independent, regions);
    const seam = 49 * width + 80, fold = 70 * width + 79;
    assert.ok(Math.abs(bands.coarse[seam]) < .001);
    assert.ok(field[fold] > 0);
    assert.ok(field.subarray(0, width * 50).every(value => value === 0));
    const before = renderTone(rgba, width, height, field, width, height, mask, 100);
    mask[fold] = 0;
    const after = renderTone(rgba, width, height, field, width, height, mask, 100);
    assert.ok(before[fold * 4] > after[fold * 4]);
    assert.deepEqual(after.slice((fold + 1) * 4), before.slice((fold + 1) * 4));
    assert.deepEqual(after.slice(0, fold * 4), before.slice(0, fold * 4));
    assert.equal(after[fold * 4], rgba[fold * 4]);
});

test("portrait scope excludes occluders and preserves connected dark fabric", () => {
    const width = 32, height = 32, count = width * height;
    const pixels = new Uint8ClampedArray(count * 4);
    const atr = new Float32Array(count * 18).fill(-3);
    const selfie = new Float32Array(count * 6).fill(-3);
    const limit = new Uint8Array(count).fill(255);
    for (let y = 0, p = 0; y < height; y++) {
        for (let x = 0; x < width; x++, p++) {
            const shirt = x >= 5 && x < 19 && y >= 8 && y < 18;
            const shorts = x >= 7 && x < 17 && y >= 18 && y < 27;
            const other = x >= 24 && x < 29 && y >= 20 && y < 27;
            const hand = x >= 8 && x < 12 && y >= 11 && y < 15;
            const skin = y < 5 || hand;
            const belt = y === 17 && shirt;
            const dx = x === 5 && shirt;
            pixels.set(skin ? [190, 130, 85, 255] : shorts || other ? [22, 19, 20, 255] : [210, 140, 164, 255], p * 4);
            atr[(belt ? 8 : dx ? 11 : shirt ? 4 : shorts || other ? 6 : 0) * count + p] = 5;
            if (dx) atr[4 * count + p] = 3;
            selfie[p * 6 + (skin ? 2 : shirt || (shorts && y < 20) ? 4 : 0)] = 4;
            if (shorts && y >= 20 || other) selfie[p * 6 + 4] = -2;
        }
    }
    const { buildClothingScope } = require("../src/retouch/clothScope");
    const frame = { width, height, pixels };
    const p = (x, y) => y * width + x;
    // The portrait model slightly prefers background at a cloth overlap.
    // The garment model and adjacent fabric agree that the point is covered.
    selfie[p(15, 13) * 6] = 4.4;
    selfie[p(16, 13) * 6] = 4.4;
    pixels.set([135, 130, 45, 255], p(16, 13) * 4);
    limit[p(15, 10)] = 0;
    const result = buildClothingScope(frame, limit, atr, selfie);
    assert.ok(result.mask[p(16, 11)] > 0);
    assert.ok(result.mask[p(5, 11)] > 0, "a second opinion can recover a weak collar edge");
    assert.equal(result.mask[p(15, 13)], 170, "a locally consistent corner receives a soft mask");
    assert.equal(result.mask[p(16, 13)], 0, "a differently colored object cannot extend the mask");
    assert.ok(result.mask[p(10, 24)] > 0, "nearby confirmed shorts allow dark fabric recovery");
    for (const point of [[9, 13], [10, 17], [26, 23], [15, 10]]) assert.equal(result.mask[p(...point)], 0);
    const noPortrait = new Float32Array(selfie.length).fill(-3);
    assert.equal(buildClothingScope(frame, limit, atr, noPortrait), null);
    assert.ok(buildClothingScope(frame, limit, atr, noPortrait, true)?.mask.some(Boolean));
});

test("portrait-supported fabric follows connected color while excluding nearby limbs and disconnected background", () => {
    const width = 48, height = 48, count = width * height;
    const pixels = new Uint8ClampedArray(count * 4);
    const atr = new Float32Array(count * 18).fill(-5);
    const selfie = new Float32Array(count * 6);
    const limit = new Uint8Array(count).fill(255);
    for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
        const garment = x >= 6 && x < 36 && y >= 10 && y < 34;
        const pale = garment && x >= 17;
        const hand = x >= 25 && x < 30 && y >= 24 && y < 28;
        const face = x >= 15 && x < 31 && y < 8;
        const falseCloth = x >= 39 && y > 16 && y < 30;
        const crossedColor = x >= 36 && x < 38 && y >= 16 && y < 30;
        pixels.set(face ? [178, 117, 81, 255] : hand ? [128, 100, 170, 255] :
            crossedColor ? [195, 206, 111, 255] : [198, 212, 225, 255], p * 4);
        selfie[p * 6 + (face ? 2 : garment || falseCloth || crossedColor ? 4 : 0)] = hand ? 3.6 : 4;
        atr[4 * count + p] = 2;
        atr[(hand ? 14 : pale || falseCloth || crossedColor ? 0 : garment ? 4 : 0) * count + p] = hand ? 2.4 : 6;
    }
    const { buildClothingScope } = require("../src/retouch/clothScope");
    const at = (x, y) => y * width + x;
    limit[at(23, 18)] = 0;
    const scope = buildClothingScope({ pixels, width, height }, limit, atr, selfie);
    assert.ok(scope.mask[at(32, 18)] >= 220, "recover a panel far from the model's original garment seed");
    for (const point of [[27, 26], [23, 18], [16, 4], [37, 20], [43, 20]]) {
        assert.equal(scope.mask[at(...point)], 0, `protected point ${point.join(",")}`);
    }
});

test("dress-class ambiguity joins the adjacent lower garment while a one-piece dress keeps its label", () => {
    const width = 48, height = 48, count = width * height;
    const { buildClothingScope } = require("../src/retouch/clothScope");
    const at = (x, y) => y * width + x;
    function scopeFor(separates) {
        const pixels = new Uint8ClampedArray(count * 4);
        const atr = new Float32Array(count * 18).fill(-4);
        const selfie = new Float32Array(count * 6);
        for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
            const garment = x >= 8 && x < 40 && y >= 9 && y < 44;
            const top = garment && y < 26;
            const face = x >= 15 && x < 31 && y < 6;
            const confidentLower = garment && !top && x >= 30;
            const label = garment ? separates && top ? 4 : separates && confidentLower ? 6 : 7 : 0;
            pixels.set(face ? [184, 120, 83, 255] : top ? [212, 192, 182, 255] : [97, 140, 161, 255], p * 4);
            selfie[p * 6 + (face ? 2 : garment ? 4 : 0)] = 4;
            atr[label * count + p] = 6;
            if (label === 7 && !top) atr[6 * count + p] = 4;
            if (separates && garment && x === 22 && y >= 32 && y < 40) atr[4 * count + p] = 4.5;
        }
        return buildClothingScope({ pixels, width, height }, new Uint8Array(count).fill(255), atr, selfie);
    }
    const separates = scopeFor(true);
    assert.equal(separates.regions[at(14, 17)], 1);
    assert.equal(separates.regions[at(14, 35)], 2);
    assert.equal(separates.regions[at(22, 35)], 2, "ambiguous seam stays with the surrounding lower garment");
    assert.equal(separates.mask[at(14, 35)], 255);
    assert.equal(separates.mask[at(24, 4)], 0);
    const dress = scopeFor(false);
    assert.equal(dress.regions[at(14, 17)], 3);
    assert.equal(dress.regions[at(14, 35)], 3);
});

test("wrinkle correction separates print contrast from same-color shading", () => {
    const width = 320, height = 128;
    const mask = new Uint8Array(width * height).fill(255);
    const rgba = new Uint8Array(mask.length * 4);
    for (let y = 0, p = 0; y < height; y++) {
        for (let x = 0; x < width; x++, p++) {
            const material = y < 64 ? (Math.floor(x / 12) % 2 ? 45 : 195) : 195;
            const shadow = y < 64 ? 0 : 30 * Math.exp(-((x - 160) ** 2) / 100);
            const value = Math.round(material - shadow) + (y < 64 ? 0 : 4 * (y % 2));
            rgba.set([value, value, value, 255], p * 4);
        }
    }
    const regions = Uint8Array.from(mask, (_, p) => p < width * 64 ? 1 : 2);
    const bands = buildToneBands(rgba, mask, width, height, regions);
    const field = combineToneBands(bands, { fine: 100, coarse: 100 }, regions);
    const result = renderTone(rgba, width, height, field, width, height, mask, 100);
    assert.deepEqual(result.subarray(0, 64 * width * 4), rgba.subarray(0, 64 * width * 4));
    const strongBands = buildToneBands(rgba, mask, width, height, regions, true);
    const strongField = combineToneBands(strongBands, { fine: 100, coarse: 100 }, regions);
    const strong = renderTone(rgba, width, height, strongField, width, height, mask, 100);
    assert.deepEqual(strong.subarray(0, 64 * width * 4), rgba.subarray(0, 64 * width * 4));
    const crease = (100 * width + 160) * 4;
    assert.ok(result[crease] > rgba[crease] + 1, "the same-color crease should lighten");
    assert.ok(result[crease + 4 * width] - result[crease] >= 3, "weave contrast should remain visible");
});

test("deep repair lifts a dark trough without altering print, weave or disabled regions", () => {
    const width = 480, height = 160;
    const mask = new Uint8Array(width * height).fill(255);
    const regions = new Uint8Array(mask.length);
    const pixels = new Uint8Array(mask.length * 4);
    for (let p = 0; p < mask.length; p++) {
        const x = p % width, y = Math.floor(p / width);
        regions[p] = y < 80 ? 1 : 2;
        const fold = 82 * Math.exp(-((x - 225) ** 2) / 64);
        const v = x < 120 ? (Math.floor(x / 12) % 2 ? 25 : 192)
            : Math.round(190 - fold + 3 * (y % 2) - 54 * Math.tanh((x - 360) / 12));
        pixels.set([v, v, v, 255], p * 4);
    }
    const bands = buildToneBands(pixels, mask, width, height, regions, true);
    const settings = { fine: 100, coarse: 100, lowerCoarse: 0 };
    const render = deep => renderTone(pixels, width, height,
        combineToneBands(bands, { ...settings, deep }, regions), width, height, mask, 100);
    const off = render(0), on = render(100);
    const center = (40 * width + 225) * 4;
    assert.ok(on[center] > off[center] + 15);
    assert.ok(on[center] <= 248);
    assert.ok(on[center + width * 4] - on[center] >= 2);
    for (let p = 0; p < mask.length; p++) {
        if (regions[p] === 2 || p % width < 110 || p % width > 300) assert.equal(on[p * 4], off[p * 4]);
    }
});

test("directional correction treats folds beside an occlusion without flattening form lighting", () => {
    const width = 420, height = 280;
    const mask = new Uint8Array(width * height);
    const pixels = new Uint8Array(mask.length * 4);
    const at = (x, y) => (y * width + x) * 4;
    for (let y = 0, p = 0; y < height; y++) {
        for (let x = 0; x < width; x++, p++) {
            const fabric = x >= 25 && x < 397 && y >= 15 && y < 260 && !(x < 77 && y >= 105);
            mask[p] = fabric ? 255 : 0;
            const light = 184 + 31 * Math.tanh((x - 240) / 48);
            const fine = 29 * Math.exp(-((x - 128) ** 2) / 7);
            const coarse = 40 * Math.exp(-((x - 326) ** 2) / 95);
            const corner = y >= 98 ? 28 * Math.exp(-((x - 85) ** 2) / 40) : 0;
            const value = fabric ? Math.round(light - fine - coarse - corner) + (y % 2 ? 4 : 0) : 43;
            pixels.set([value + 5, value, value - 5, 255], p * 4);
        }
    }
    const render = (reconstruct, selected = false) => {
        const bands = buildToneBands(pixels, mask, width, height, null, reconstruct, selected);
        const field = combineToneBands(bands, { fine: 100, coarse: 100 });
        return renderTone(pixels, width, height, field, width, height, mask, 100);
    };
    const standard = render(false);
    const result = render(true);
    const selected = render(true, true);
    for (const [x, y, minimum] of [[128, 150, 8], [326, 150, 8], [85, 155, 7]]) {
        const i = at(x, y);
        assert.ok(standard[i] - pixels[i] >= minimum);
        assert.ok(result[i] - pixels[i] >= 2 * minimum);
        assert.ok(selected[i] - pixels[i] >= minimum);
    }
    assert.ok(result[at(128, 150)] - pixels[at(128, 150)] >= 20, "the reconstruction should also reduce residual fine folds");
    for (const output of [result, selected]) {
        for (const x of [225, 237]) assert.ok(Math.abs(output[at(x, 150)] - pixels[at(x, 150)]) <= 2);
        const transition = image => image[at(258, 150)] - image[at(208, 150)];
        assert.ok(Math.abs(transition(output) - transition(pixels)) <= 3);
    }
    assert.ok(result[at(128, 151)] - result[at(128, 150)] >= 3);
    for (let p = 0; p < mask.length; p++) {
        const i = p * 4;
        if (!mask[p]) assert.deepEqual(result.subarray(i, i + 4), pixels.subarray(i, i + 4));
    }
});

test("P0 compositor preserves source alpha, hidden RGB and all unmasked bytes", () => {
    const original = Uint8Array.of(1, 2, 3, 255, 10, 20, 30, 117, 70, 80, 90, 0, 9, 8, 7, 250);
    const candidate = Uint8Array.of(201, 202, 203, 200, 110, 120, 130, 255, 170, 180, 190, 255, 199, 198, 197, 1);
    const result = composite(original, candidate, Uint8Array.of(0, 128, 255, 0));
    assert.deepEqual(result, Uint8Array.of(1, 2, 3, 255, 60, 70, 80, 117, 70, 80, 90, 0, 9, 8, 7, 250));
    assert.deepEqual(constrainMask(Uint8Array.of(255, 255, 255, 90), original, [
        Uint8Array.of(255, 127, 255, 0), Uint8Array.of(0, 128, 255, 255),
    ]), Uint8Array.of(0, 127, 0, 0));
});

test("strong fine-only finish clears shallow ripples beside a hard cast shadow", () => {
    const width = 440, height = 300;
    const pixels = new Uint8Array(width * height * 4);
    const mask = new Uint8Array(width * height);
    const expected = new Uint8Array(width * height);
    for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
        const covered = x >= 20 && x < width - 20 && y >= 10 && y < height - 10;
        const cast = x < 207 + y * .48 ? 0 : -49;
        const form = 19 * Math.cos((x - 135) / 98);
        const texture = y % 2 ? 3 : 0;
        const ripple = 7 * Math.sin((x + y * .22) * Math.PI / 7) + 4 * Math.sin((y - x * .1) * Math.PI / 6);
        const fabric = Math.round(153 + form + cast) + texture;
        expected[p] = fabric;
        mask[p] = covered ? 255 : 0;
        const value = covered ? fabric + Math.round(ripple) : 70;
        pixels.set([value + 15, value, value + 8, 255], p * 4);
    }
    const bands = buildToneBands(pixels, mask, width, height, null, true);
    const output = renderTone(pixels, width, height, combineToneBands(bands, { fine: 100, coarse: 0 }), width, height, mask, 100);
    const off = renderTone(pixels, width, height, combineToneBands(bands, { fine: 0, coarse: 0 }), width, height, mask, 100);
    assert.deepEqual(off, pixels);
    let noise = 0, remaining = 0;
    for (let y = 45; y < 260; y++) for (let x = 40; x < 400; x++) {
        const p = y * width + x, d = 207 + y * .48;
        if (Math.abs(x - d) < 20) continue;
        noise += Math.abs(pixels[p * 4 + 1] - expected[p]);
        remaining += Math.abs(output[p * 4 + 1] - expected[p]);
    }
    assert.ok(remaining < noise * .70, `remaining wrinkle amplitude ${remaining / noise}`);
    for (let y = 45; y < 260; y++) {
        const left = (y * width + Math.ceil(207 + y * .48) - 1) * 4;
        const right = left + 4;
        assert.ok(output[left + 1] - output[right + 1] >= 36);
    }
});

test("strong fine and coarse correction preserves a soft diagonal shadow and still treats short folds", () => {
    const width = 460, height = 334;
    const mask = new Uint8Array(width * height).fill(255);
    const rgba = new Uint8Array(mask.length * 4);
    const clean = new Uint8Array(mask.length);
    for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
        const distance = (x - 174 - y * .46) / 14;
        const shadow = 37 * Math.tanh(distance);
        const drape = 26 * Math.exp(-((x - 355) ** 2) / 4000);
        const weave = y % 2 ? 2 : 0;
        clean[p] = Math.round(152 - shadow + drape + weave);
        const fold = y < 145 && x < 147 ? 9 * Math.sin((x + y * .26) / 4.1) : 0;
        const value = clean[p] + Math.round(fold);
        rgba.set([value + 9, value, value + 4, 255], p * 4);
    }
    const bands = buildToneBands(rgba, mask, width, height, null, true);
    const field = combineToneBands(bands, { fine: 100, coarse: 100 });
    const output = renderTone(rgba, width, height, field, width, height, mask, 100);
    let shadowError = 0, samples = 0, foldBefore = 0, foldAfter = 0;
    for (let y = 168; y < 285; y++) for (let x = 45; x < 411; x++) {
        const p = y * width + x;
        const distance = Math.abs(x - 174 - y * .46);
        if (distance > 27) continue;
        shadowError += Math.abs(output[p * 4 + 1] - clean[p]);
        samples++;
    }
    for (let y = 35; y < 115; y++) for (let x = 48; x < 112; x++) {
        const p = y * width + x;
        foldBefore += Math.abs(rgba[p * 4 + 1] - clean[p]);
        foldAfter += Math.abs(output[p * 4 + 1] - clean[p]);
    }
    assert.ok(shadowError / samples <= 1.15, `shadow gradient error: ${shadowError / samples}`);
    assert.ok(foldAfter < foldBefore * .62, `remaining wrinkle amplitude: ${foldAfter / foldBefore}`);
});

test("AI relief uses the clean candidate's fold lighting and retains original fabric texture and color", () => {
    const width = 240, height = 100;
    const mask = new Uint8Array(width * height);
    const original = new Uint8Array(mask.length * 4);
    const candidate = new Uint8Array(original.length);
    for (let p = 0; p < mask.length; p++) {
        const x = p % width, y = Math.floor(p / width);
        const i = p * 4;
        mask[p] = x > 10 && x < 230 ? 255 : 0;
        const form = 150 + Math.round(30 * Math.tanh((x - 60) / 34));
        const wrinkle = Math.round(36 * Math.exp(-((x - 150) ** 2) / 45));
        const value = form - wrinkle + 4 * (y % 2);
        original.set([value + 10, value, value - 9, 255], i);
        candidate.set([form + 6, form + 6, form + 6, 255], i);
    }
    const field = buildGarmentRelief(original, candidate, mask, width, height);
    const result = renderTone(original, width, height, field, width, height, mask, 100);
    const fold = (50 * width + 150) * 4;
    const shadow = (50 * width + 60) * 4;
    assert.ok(result[fold] > original[fold] + 10);
    assert.equal(result[fold] - result[fold + 1], 10);
    assert.ok(result[fold + width * 4] - result[fold] >= 3);
    assert.equal(result[shadow], original[shadow]);
    for (let p = 0; p < mask.length; p++) {
        if (!mask[p]) assert.deepEqual(result.subarray(p * 4, p * 4 + 4), original.subarray(p * 4, p * 4 + 4));
    }
});

test("AI relief transfers broad crease recovery while compensating each garment's exposure", () => {
    const width = 360, height = 220;
    const original = new Uint8Array(width * height * 4);
    const candidate = new Uint8Array(original.length);
    const mask = new Uint8Array(width * height).fill(255);
    const labels = new Uint8Array(mask.length);
    for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
        const lower = y >= height / 2;
        const tone = lower ? 85 : 158;
        const cast = x < 66 ? -30 : 0;
        const crease = Math.round(23 * Math.exp(-((x - 177) ** 2) / 630));
        const input = tone + cast - crease;
        const cleaned = tone + cast + (lower ? -9 : 12);
        labels[p] = lower ? 2 : 1;
        original.set([input, input, input, 255], p * 4);
        candidate.set([cleaned, cleaned, cleaned, 255], p * 4);
    }
    const field = buildGarmentRelief(original, candidate, mask, width, height, labels);
    const result = renderTone(original, width, height, field, width, height, mask, 100);
    const at = (x, y) => (y * width + x) * 4;
    for (const y of [58, 161]) {
        const tone = y < height / 2 ? 158 : 85;
        assert.ok(Math.abs(result[at(177, y)] - tone) <= 4);
        assert.equal(result[at(65, y)], original[at(65, y)]);
        assert.equal(result[at(67, y)], original[at(67, y)]);
        assert.equal(result[at(312, y)], original[at(312, y)]);
    }
});

test("P0/P1 bridge offsets, soft mask, result layer and stale snapshot guard", async () => {
    const resultLayers = [];
    const transactions = [];
    let writePixels, writeMask, failMask = false, failConversion = false, duplicateCount = 0, failedCopyClosed = false;
    const target = { id: 5, name: "服装", kind: "pixel", visible: true };
    const doc = {
        id: 10, title: "fixture", width: 28, height: 36, mode: "rgb", bitsPerChannel: 8,
        colorProfileName: "sRGB IEC61966-2.1", activeHistoryState: { id: 17 },
        selection: { bounds: { left: 3, top: 5, right: 11, bottom: 13 } }, layers: [target],
        async duplicate(title, merged) {
            assert.equal(merged, false);
            duplicateCount++;
            const copy = {
                ...this, title, id: 11, layers: [...this.layers], selection: { bounds: null },
                async changeMode(mode) { this.mode = mode; },
                async convertProfile(profile) {
                    if (failConversion) throw Error("conversion failure");
                    this.colorProfileName = profile;
                },
                closeWithoutSaving() { failedCopyClosed = true; mock.app.activeDocument = doc; },
            };
            mock.app.activeDocument = copy;
            return copy;
        },
        async createPixelLayer({ name }) {
            const layer = { id: 6 + resultLayers.length, name, visible: true };
            resultLayers.push(layer);
            this.layers.unshift(layer);
            return layer;
        },
    };
    const rgba = new Uint8Array(8 * 8 * 4).fill(120);
    rgba[3] = 0;
    const image = (data, components, bounds = doc.selection.bounds) => ({
        sourceBounds: bounds, imageData: {
            width: bounds.right - bounds.left, height: bounds.bottom - bounds.top, components, componentSize: 8,
            async getData() { return data; }, dispose() {},
        },
    });
    const mock = {
        app: { activeDocument: doc, documents: [doc] },
        constants: {
            DocumentMode: { RGB: "rgb", CMYK: "cmyk", LAB: "lab", GRAYSCALE: "gray", INDEXEDCOLOR: "indexed" },
            BitsPerChannelType: { EIGHT: 8, SIXTEEN: 16, THIRTYTWO: 32 },
            ChangeMode: { RGB: "rgb" }, Intent: { RELATIVECOLORIMETRIC: "relative" },
            LayerKind: { GROUP: "group" }, ElementPlacement: { PLACEBEFORE: 1 },
        },
        action: { async batchPlay() { return [{ hasUserMask: true, userMaskEnabled: true }]; } },
        core: { async executeAsModal(task) { return task({ hostControl: {
            async suspendHistory() { return 4; },
            async resumeHistory(id, success) { transactions.push(success); },
        } }); } },
        imaging: {
            async getPixels(opts) { assert.equal(opts.applyAlpha, false); return image(rgba, 4); },
            async getSelection() { return image(new Uint8Array(64).fill(191), 1); },
            async putSelection({ documentID, imageData, targetBounds, replace }) {
                assert.equal(documentID, 11);
                assert.deepEqual(targetBounds, { left: 3, top: 5 });
                assert.equal(replace, true);
                assert.deepEqual(imageData.data, new Uint8Array(64).fill(191));
                mock.app.activeDocument.selection.bounds = { ...doc.selection.bounds };
            },
            async getLayerMask() { return image(new Uint8Array(16).fill(127), 1, { left: 5, top: 7, right: 9, bottom: 11 }); },
            async createImageDataFromBuffer(data) { return { data, dispose() {} }; },
            async putPixels(args) { writePixels = args; },
            async putLayerMask(args) { if (failMask) throw new Error("mask failure"); writeMask = args; },
        },
    };
    const load = Module._load;
    Module._load = function (name, ...args) { return name === "photoshop" ? mock : load.call(this, name, ...args); };
    let host;
    try { host = require("../plugin/host/retouch/clothHost"); }
    finally { Module._load = load; }
    assert.equal((await host.inspect()).masks.length, 1);
    const source = await host.read({ docId: 10, layerId: 5 });
    assert.deepEqual(Buffer.from(source.rgba, "base64"), Buffer.from(rgba));
    assert.equal(Buffer.from(source.constraint, "base64").filter(Boolean).length, 16);
    const detail = host.sampleDetail({ id: source.id, x: 4, y: 4 });
    assert.equal(Buffer.from(detail.constraint, "base64")[2 * 8 + 2], 127);
    doc.activeHistoryState.id++;
    await assert.rejects(host.apply({ id: source.id, fromPhotoshop: true }), /历史状态/);
    doc.activeHistoryState.id--;
    failMask = true;
    await assert.rejects(host.apply({ id: source.id, fromPhotoshop: true }), /mask failure/);
    failMask = false;
    await host.apply({ id: source.id, fromPhotoshop: true });
    assert.deepEqual(transactions, [false, true]);
    assert.deepEqual(writePixels.imageData.data, rgba);
    assert.equal(writeMask.imageData.data.filter(Boolean).length, 16);
    assert.deepEqual(writeMask.targetBounds, { left: 3, top: 5 });
    assert.ok(resultLayers.every(layer => layer.visible === false));
    assert.equal(target.visible, true);
    await assert.rejects(host.apply({ id: source.id, fromPhotoshop: true }), /已失效/);

    doc.bitsPerChannel = 16;
    doc.mode = "cmyk";
    doc.colorProfileName = "CMYK fixture";
    assert.deepEqual((await host.inspect()).format, { mode: "CMYK", depth: 16, profile: "CMYK fixture", ready: false, canConvert: true });
    await assert.rejects(host.read({ docId: doc.id }), /创建 8 位 sRGB 副本/);
    await assert.rejects(host.prepareCopy({ docId: 9 }), /已切换/);
    assert.equal(duplicateCount, 0);
    failConversion = true;
    await assert.rejects(host.prepareCopy({ docId: doc.id }), /conversion failure/);
    assert.equal(failedCopyClosed, true);
    failConversion = false;
    const copy = await host.prepareCopy({ docId: doc.id });
    assert.equal(copy.docId, 11);
    assert.equal(copy.format.ready, true);
    assert.equal(copy.hasSelection, true);
    assert.deepEqual(copy.masks, doc.layers.map(({ id, name }) => ({ id, name })));
    assert.deepEqual([doc.mode, doc.bitsPerChannel, doc.colorProfileName], ["cmyk", 16, "CMYK fixture"]);
    assert.equal((await host.read({ docId: copy.docId, layerId: target.id })).width, 8);
    for (let p = 0; p < 64; p++) rgba[p * 4 + 3] = 255;
    for (let y = 2; y < 6; y++) rgba.set([96, 96, 96, 255], (y * 8 + 3) * 4);
    const beauty = await host.read({ docId: copy.docId, layerId: target.id });
    await assert.rejects(host.apply({ id: beauty.id, fromPhotoshop: true, strength: 0 }), /美化强度/);
    await host.apply({ id: beauty.id, fromPhotoshop: true, strength: 100 });
    assert.equal(resultLayers.at(-1).name, "衣物美化 · 100%");
    assert.equal(resultLayers.at(-1).visible, true);
    assert.notDeepEqual(writePixels.imageData.data, rgba);
    const revised = await host.read({ docId: copy.docId, layerId: target.id });
    const beforeCount = resultLayers.length;
    const settings = { fine: 100, coarse: 80 };
    const detailed = host.getPreview({ id: revised.id, fromPhotoshop: true, settings });
    assert.equal(detailed.width, 8);
    assert.deepEqual(detailed.settings, { upper: 100, lower: 100, ...settings });
    assert.equal(detailed.fromPhotoshop, true);
    const protectedBrush = Buffer.from(revised.constraint, "base64");
    protectedBrush[3 * 8 + 3] = 0;
    const brushed = host.getPreview({ id: revised.id, fromPhotoshop: true, mask: protectedBrush.toString("base64"), settings });
    assert.equal(brushed.analysisMask, revised.constraint);
    assert.equal(Buffer.from(brushed.mask, "base64")[3 * 8 + 3], 0);
    assert.equal(resultLayers.length, beforeCount);
    await host.apply({ id: revised.id, fromPhotoshop: true, settings });
    assert.equal(resultLayers.at(-1).name, "衣物美化 · 细褶 100 粗褶 80");
    const strong = await host.read({ docId: copy.docId, layerId: target.id });
    const strongSettings = { ...settings, reconstruct: true };
    assert.equal(host.getPreview({ id: strong.id, fromPhotoshop: true, settings: strongSettings }).settings.reconstruct, true);
    assert.throws(() => host.validateSettings({ ...settings, reconstruct: "true" }), /强去褶/);
    assert.throws(() => host.validateSettings({ ...strongSettings, deep: 101 }), /强度/);
    assert.equal(host.validateSettings({ ...strongSettings, deep: 80 }).deep, 80);
    await host.apply({ id: strong.id, fromPhotoshop: true, settings: strongSettings });
    assert.equal(resultLayers.at(-1).name, "衣物美化 · 强去褶 · 细褶 100 粗褶 80");
    const separated = await host.read({ docId: copy.docId, layerId: target.id });
    const regions = Buffer.from(Uint8Array.from({ length: 64 }, (_, p) => p % 8 < 4 ? 1 : 2)).toString("base64");
    await host.apply({ id: separated.id, fromPhotoshop: true, regions, settings: { upper: 100, lower: 0, ...settings } });
    assert.equal(writeMask.imageData.data[3 * 8 + 3], 127);
    assert.equal(writeMask.imageData.data[3 * 8 + 4], 0);
    const scoped = await host.read({ docId: copy.docId, layerId: target.id });
    const proposed = Buffer.alloc(64, 255).toString("base64");
    const targetLabels = Buffer.from(Uint8Array.from({ length: 64 }, (_, p) =>
        p % 8 >= 2 && p % 8 <= 5 && p >= 16 && p < 48 ? 1 : 0)).toString("base64");
    const scope = host.registerScope({ id: scoped.id, mask: proposed, regions: targetLabels });
    assert.equal(Buffer.from(scope.clothing, "base64").filter(Boolean).length, 4);
    const splitSettings = { fine: 0, coarse: 0, lowerFine: 80, lowerCoarse: 20 };
    const editedMask = Buffer.from(scope.clothing, "base64");
    editedMask[3 * 8 + 3] = 0;
    const splitPreview = host.getPreview({ id: scoped.id, mask: editedMask.toString("base64"), scope: "clothing", settings: splitSettings });
    assert.deepEqual(splitPreview.settings, { upper: 100, lower: 100, ...splitSettings });
    assert.equal(splitPreview.analysisMask, scope.clothing);
    assert.equal(splitPreview.mask, editedMask.toString("base64"));
    assert.throws(() => host.validateSettings({ ...splitSettings, lowerCoarse: 101 }), /强度/);
    await assert.rejects(host.apply({ id: scoped.id, mask: proposed, scope: "clothing", settings,
        generatedMode: "garmentRelief", generatedStrength: 40 }), /重建设置/);
    const generated = Buffer.alloc(64 * 4, 255).toString("base64");
    await host.apply({ id: scoped.id, mask: proposed, generated, scope: "clothing", settings });
    for (let p = 0; p < 64; p++) {
        if (Buffer.from(scope.clothing, "base64")[p]) continue;
        assert.equal(writeMask.imageData.data[p], 0);
        assert.deepEqual(writePixels.imageData.data.slice(p * 4, p * 4 + 4), new Uint8Array(4));
    }
    const reliefSource = await host.read({ docId: copy.docId, layerId: target.id });
    host.registerScope({ id: reliefSource.id, mask: proposed, regions: targetLabels });
    const smoothCandidate = Buffer.from(rgba);
    smoothCandidate.set([124, 124, 124, 255], (3 * 8 + 3) * 4);
    await host.apply({ id: reliefSource.id, mask: proposed, scope: "clothing", settings,
        generated: smoothCandidate.toString("base64"), generatedMode: "garmentRelief", generatedStrength: 50 });
    assert.equal(resultLayers.at(-1).name, "衣物去褶重建 · AI");
    assert.equal(writeMask.imageData.data[3 * 8 + 3], 64);
    assert.equal(writeMask.imageData.data[3 * 8 + 2], 0);
    const nativePattern = await host.read({ docId: copy.docId, layerId: target.id, pattern: true });
    assert.equal(nativePattern.width, nativePattern.previewWidth);
    await assert.rejects(host.apply({ id: nativePattern.id, patternPixels: "AA==" }), /长度/);
    await assert.rejects(host.apply({ id: nativePattern.id, patternPixels: generated, mask: proposed }), /不匹配/);
    await host.apply({ id: nativePattern.id, patternPixels: generated });
    assert.equal(resultLayers.at(-1).name, "衣片印花重构");
    assert.equal(resultLayers.at(-1).visible, true);
    assert.equal(writeMask.imageData.data.filter(Boolean).length, 16);
    assert.deepEqual(writePixels.imageData.data.slice(0, 4), new Uint8Array(4));
    mock.app.activeDocument = doc;
    doc.mode = "rgb";
    doc.bitsPerChannel = 8;
    doc.colorProfileName = "None";
    assert.deepEqual((await host.inspect()).format, { mode: "RGB", depth: 8, profile: "无色彩配置", ready: false, canConvert: true });
    doc.bitsPerChannel = 32;
    assert.equal((await host.inspect()).format.canConvert, false);
    await assert.rejects(host.prepareCopy({ docId: doc.id }), /在 Photoshop 中/);
});
