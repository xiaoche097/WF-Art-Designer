import test from "node:test";
import assert from "node:assert/strict";
import { blendPattern, measurePattern, patternSampler, renderPattern, verifyPattern } from "./patternGeometry.js";
import { describePattern, patternPrompt, resolvePatternSpec } from "./patternSpec.js";
import { referenceModelId } from "./patternPhotoshop.js";

const roi = { x: .08, y: .08, width: .84, height: .84 };
const flat = { x: .2, y: .2, width: .6, height: .6 };
const stripe = { type: "stripe", period: 40, bands: [{ width: 16, color: "#263a53" }, { width: 24, color: "#dfcfbd" }] };
const dots = { type: "dot", spacingX: 34, spacingY: 24, stagger: true, diameter: 9, foreground: "#ede0d5", background: "#59403b" };

function fixture(spec, angle = 0) {
    const width = 252, height = 244;
    const sample = patternSampler(spec, { angle }, roi, width, height);
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
        const shade = (x / width - .5) * 16 + (x % 2 ? 2 : -2);
        data.set([...sample(x + .5, y + .5).map(value => value + shade), 255], i);
    }
    return { width, height, data };
}

test("maps exact prompt units and refuses conflicting or unbound targets", () => {
    const input = { type: "stripe", source: "original", piece: "衣身", measured: stripe, pixelsPerReferencePixel: 1 };
    assert.equal(resolvePatternSpec({ ...input, instruction: "条纹宽度缩小 30%，保留衣片光影" }).period, 28);
    assert.equal(resolvePatternSpec({ ...input, instruction: "条纹周期设为 24 px" }).period, 24);
    assert.throws(() => resolvePatternSpec({ ...input, instruction: "条纹缩小 30%，周期设为 32 px" }), /冲突/);
    assert.throws(() => resolvePatternSpec({ ...input, instruction: "条纹 24 px，用图二的花色" }), /图二/);
    assert.throws(() => resolvePatternSpec({ ...input, instruction: "随意处理 35%" }), /明确尺寸/);
    const dot = { type: "dot", source: "reference", piece: "左袖", measured: dots, pixelsPerReferencePixel: .8 };
    const spec = resolvePatternSpec({ ...dot, instruction: "波点直径放大 1.5 倍，间距保持原样" });
    assert.ok(Math.abs(spec.diameter - 10.8) < 1e-6);
    assert.ok(Math.abs(spec.spacingX - 27.2) < 1e-6);
    assert.match(patternPrompt("波点直径放大 1.5 倍", spec, "reference", 640, 480), /图二是图案取样[\s\S]*10\.80 px/);
    assert.throws(() => resolvePatternSpec({ ...dot, instruction: "波点直径 30 px" }), /超出可测/);
    assert.ok(referenceModelId("zhiying/gpt-image-2"));
    assert.ok(referenceModelId("zhiying/gemini-nano-banana-2.1"));
    assert.equal(referenceModelId("not-gpt-image-test"), false);
});

test("describes stripe resizing as a masked photo edit with measured source and target widths", () => {
    const instruction = "只处理：左袖，条纹缩小到原来的 70%，保持条纹方向和光影";
    const spec = resolvePatternSpec({ instruction, type: "stripe", source: "original", piece: "",
        measured: stripe, pixelsPerReferencePixel: 1 });
    assert.equal(spec.piece, "左袖");
    assert.equal(spec.period, 28);
    const prompt = patternPrompt(instruction, spec, "original", 2048, 1536);
    assert.match(prompt, /以图一原照为底稿.*左袖/);
    assert.match(prompt, /源周期 40\.00 px.*原宽度的 70\.00%.*周期 28\.00 px/);
    assert.match(prompt, /#263a53 11\.20 px → #dfcfbd 16\.80 px/);
    assert.match(prompt, /固定的衣片边界[\s\S]*在缝线、折边和遮挡处按原结构截断/);
    assert.equal(describePattern(spec, .5), "周期 14.00 px，每周期 #263a53 5.60 px → #dfcfbd 8.40 px");
});

test("measures dots, detects a wrong AI size, and corrects dots and stripes within the mask", () => {
    for (const [base, wanted, angle] of [
        [dots, { ...dots, diameter: 14 }, 0],
        [stripe, { ...stripe, period: 28, bands: stripe.bands.map(band => ({ ...band, width: band.width * .7 })) }, 24],
    ]) {
        const frame = fixture(base, angle);
        const measured = measurePattern(frame, roi, base.type);
        assert.equal(measured.reason, undefined);
        assert.equal(verifyPattern(frame, flat, wanted).ok, false);
        const mask = Uint8ClampedArray.from({ length: frame.width * frame.height }, (_, p) => p % frame.width > 25 && p % frame.width < 230 ? 255 : 0);
        const candidate = renderPattern(frame, mask, flat, wanted, measured, measured);
        const result = blendPattern(frame, candidate, mask);
        const checked = verifyPattern(result, flat, wanted);
        assert.ok(checked.ok, JSON.stringify(checked));
        for (let p = 0; p < mask.length; p++) if (!mask[p]) {
            const i = p * 4;
            assert.deepEqual(result.data.subarray(i, i + 4), frame.data.subarray(i, i + 4));
        }
    }
});

test("replaces a flat garment with the reference stripe colors and band widths at the entered scale", () => {
    const reference = { type: "stripe", period: 32, bands: [
        { width: 7, color: "#8d2835" }, { width: 11, color: "#e4d8a0" }, { width: 14, color: "#245269" },
    ] };
    const measured = measurePattern(fixture(reference), roi, "stripe");
    assert.equal(measured.reason, undefined);
    const spec = resolvePatternSpec({ instruction: "", type: "stripe", source: "reference", piece: "",
        measured, pixelsPerReferencePixel: 1, size: 40, unit: "px" });
    const width = 252, height = 244;
    const frame = { width, height, data: Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : 160) };
    const mask = new Uint8Array(width * height).fill(255);
    const rendered = renderPattern(frame, mask, roi, spec, { angle: 0 }, null);
    assert.equal(spec.period, 40);
    assert.ok(verifyPattern(rendered, roi, spec).ok);
    assert.equal(verifyPattern(rendered, roi, { ...spec, bands: spec.bands.map(band => ({ ...band, color: "#ffffff" })) }).ok, false);
});

test("expands and shrinks existing dots on their original centers, including a shifted dot", () => {
    const base = { ...dots, stagger: false };
    const width = 252, height = 244;
    const centers = Array.from({ length: 42 }, (_, i) => [24 + i % 6 * 34 + (i === 20 ? 3 : 0), 26 + Math.floor(i / 6) * 24]);
    const frame = { width, height, data: new Uint8ClampedArray(width * height * 4) };
    for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
        frame.data.set(centers.some(([cx, cy]) => Math.hypot(x - cx, y - cy) <= 4.5) ? [237, 224, 213, 255] : [89, 64, 59, 255], i);
    }
    const measured = measurePattern(frame, roi, "dot");
    assert.equal(measured.reason, undefined);
    const mask = new Uint8Array(width * height).fill(255);
    for (const size of [5, 14]) {
        const spec = resolvePatternSpec({ instruction: "", type: "dot", source: "original", piece: "",
            measured, pixelsPerReferencePixel: 1, size, unit: "px" });
        const result = renderPattern(frame, mask, roi, spec, measured, measured);
        assert.equal(result.resizedDots, centers.length);
        assert.equal(spec.spacingX, measured.spacingX);
        assert.equal(spec.spacingY, measured.spacingY);
        for (const [cx, cy] of centers) {
            let total = 0, sx = 0, sy = 0;
            for (let y = cy - 8; y <= cy + 8; y++) for (let x = cx - 8; x <= cx + 8; x++) {
                if (result.data[(y * width + x) * 4] < 163) continue;
                total++;
                sx += x;
                sy += y;
            }
            assert.equal(sx / total, cx);
            assert.equal(sy / total, cy);
            assert.ok(Math.abs(Math.sqrt(4 * total / Math.PI) - size) <= 1);
        }
    }
});
