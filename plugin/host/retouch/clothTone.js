function boxBlur(input, width, height, radius) {
    const rows = new Float32Array(input.length);
    const result = new Float32Array(input.length);
    for (let y = 0; y < height; y++) {
        const row = y * width;
        let sum = 0;
        for (let x = 0; x <= Math.min(radius, width - 1); x++) sum += input[row + x];
        for (let x = 0; x < width; x++) {
            rows[row + x] = sum / (Math.min(x + radius, width - 1) - Math.max(x - radius, 0) + 1);
            if (x >= radius) sum -= input[row + x - radius];
            if (x + radius + 1 < width) sum += input[row + x + radius + 1];
        }
    }
    for (let x = 0; x < width; x++) {
        let sum = 0;
        for (let y = 0; y <= Math.min(radius, height - 1); y++) sum += rows[y * width + x];
        for (let y = 0; y < height; y++) {
            result[y * width + x] = sum / (Math.min(y + radius, height - 1) - Math.max(y - radius, 0) + 1);
            if (y >= radius) sum -= rows[(y - radius) * width + x];
            if (y + radius + 1 < height) sum += rows[(y + radius + 1) * width + x];
        }
    }
    return result;
}

function buildToneField(rgba, mask, width, height) {
    const values = new Float32Array(mask.length);
    const weights = new Float32Array(mask.length);
    for (let p = 0; p < mask.length; p++) {
        if (rgba[p * 4 + 3] !== 255) continue;
        weights[p] = mask[p] / 255;
        values[p] = weights[p] * (rgba[p * 4] * .2126 + rgba[p * 4 + 1] * .7152 + rgba[p * 4 + 2] * .0722);
    }
    const narrow = Math.max(1, Math.round(Math.max(width, height) * .004));
    const wide = Math.max(narrow + 1, Math.round(Math.max(width, height) * .024));
    const fine = boxBlur(values, width, height, narrow);
    const fineWeight = boxBlur(weights, width, height, narrow);
    const broad = boxBlur(values, width, height, wide);
    const broadWeight = boxBlur(weights, width, height, wide);
    const result = new Float32Array(mask.length);
    for (let p = 0; p < result.length; p++) {
        if (!weights[p] || fineWeight[p] < .2 || broadWeight[p] < .2) continue;
        const difference = broad[p] / broadWeight[p] - fine[p] / fineWeight[p];
        // Attenuate mid-scale luminance, leaving fine texture in the original pixels.
        // Strong transitions (seams, prints and cast shadows) receive less correction.
        const edgeProtection = Math.max(0, 1 - Math.max(0, Math.abs(difference) - 16) / 32);
        result[p] = Math.max(-16, Math.min(16, difference * .78)) * edgeProtection;
    }
    return result;
}

function isLower(region) {
    return region === 2 || region === 5;
}

function buildToneBands(rgba, mask, width, height, regions) {
    const brightness = new Float32Array(mask.length);
    const horizontal = new Float32Array(mask.length);
    const vertical = new Float32Array(mask.length);
    const hardEdges = new Float32Array(mask.length);
    const edge = Math.max(width, height);
    for (let p = 0; p < mask.length; p++) {
        if (mask[p] && rgba[p * 4 + 3] === 255) brightness[p] = luminance(rgba, p * 4);
    }

    for (let y = 0, p = 0; y < height; y++) {
        for (let x = 0; x < width; x++, p++) {
            if (!mask[p] || rgba[p * 4 + 3] !== 255) continue;
            if (x > 0) horizontal[p] = toneAffinity(p, p - 1, rgba, mask, brightness, regions, hardEdges);
            if (y > 0) vertical[p] = toneAffinity(p, p - width, rgba, mask, brightness, regions, hardEdges);
        }
    }

    // Repeated hard transitions usually come from stripes or print. Restrict both
    // cross-edge smoothing and correction strength in those neighborhoods.
    const edgeDensity = boxBlur(hardEdges, width, height, Math.max(3, Math.round(edge * .027)));
    for (let p = 0; p < mask.length; p++) {
        const exponent = 1 + Math.min(3, edgeDensity[p] * 24);
        if (horizontal[p] > 0 && horizontal[p] < 1) horizontal[p] **= exponent;
        if (vertical[p] > 0 && vertical[p] < 1) vertical[p] **= exponent;
    }
    const texture = smoothTone(brightness, width, height, horizontal, vertical, Math.max(1, edge * .0015));
    const detail = smoothTone(brightness, width, height, horizontal, vertical, Math.max(2, edge * .006));
    const broad = smoothTone(brightness, width, height, horizontal, vertical, Math.max(4, edge * .025));
    const fine = new Float32Array(mask.length);
    const coarse = new Float32Array(mask.length);
    for (let p = 0; p < mask.length; p++) {
        if (!mask[p] || rgba[p * 4 + 3] !== 255) continue;
        const fabricWeight = 1 - Math.min(.78, edgeDensity[p] * 8);
        const narrowFold = detail[p] - texture[p];
        const broadFold = broad[p] - detail[p];
        // Lift the crease shadow more than its companion highlight.
        fine[p] = fabricWeight * Math.max(-13, Math.min(24, narrowFold * (narrowFold < 0 ? .4 : .7)));
        coarse[p] = fabricWeight * Math.max(-14, Math.min(26, broadFold * (broadFold < 0 ? .22 : .4)));
    }
    return { fine, coarse };
}

function toneAffinity(p, q, rgba, mask, brightness, regions, hardEdges) {
    const i = p * 4, j = q * 4;
    if (!mask[q] || rgba[j + 3] !== 255 || isLower(regions?.[p]) !== isLower(regions?.[q])) return 0;
    const light = Math.abs(brightness[p] - brightness[q]);
    const chroma = Math.max(Math.abs((rgba[i] - rgba[i + 1]) - (rgba[j] - rgba[j + 1])),
        Math.abs((rgba[i + 2] - rgba[i + 1]) - (rgba[j + 2] - rgba[j + 1])));
    if (light >= 33 || chroma >= 24) hardEdges[p] = hardEdges[q] = 1;
    if (light >= 65 || chroma >= 36) return 0;
    return Math.exp(-Math.max(0, light - 4) / 14 - Math.max(0, chroma - 3) / 10);
}

function smoothTone(values, width, height, horizontal, vertical, scale) {
    const tone = new Float32Array(values);
    // Separable recursive filtering inspired by Gastal and Oliveira's domain transform.
    for (const spatialScale of [scale * .78, scale * .39]) {
        const decay = Math.exp(-Math.SQRT2 / spatialScale);
        for (let row = 0; row < tone.length; row += width) {
            const end = row + width - 1;
            for (let p = row + 1; p <= end; p++) {
                tone[p] += decay * horizontal[p] * (tone[p - 1] - tone[p]);
            }
            for (let p = end - 1; p >= row; p--) {
                tone[p] += decay * horizontal[p + 1] * (tone[p + 1] - tone[p]);
            }
        }
        for (let p = width; p < tone.length; p++) {
            tone[p] += decay * vertical[p] * (tone[p - width] - tone[p]);
        }
        for (let p = (height - 1) * width - 1; p >= 0; p--) {
            tone[p] += decay * vertical[p + width] * (tone[p + width] - tone[p]);
        }
    }
    return tone;
}

function luminance(rgba, i) {
    return rgba[i] * .2126 + rgba[i + 1] * .7152 + rgba[i + 2] * .0722;
}

function hasToneEffect(settings, lower) {
    return lower ? Boolean((settings.lower ?? 100) && ((settings.lowerFine ?? settings.fine) || (settings.lowerCoarse ?? settings.coarse)))
        : Boolean((settings.upper ?? 100) && (settings.fine || settings.coarse));
}

function combineToneBands(bands, settings, regions) {
    const result = new Float32Array(bands.fine.length);
    const upper = (settings.upper ?? 100) / 100;
    const lower = (settings.lower ?? 100) / 100;
    const lowerFine = settings.lowerFine ?? settings.fine;
    const lowerCoarse = settings.lowerCoarse ?? settings.coarse;
    for (let p = 0; p < result.length; p++) {
        const bottom = isLower(regions?.[p]);
        const fine = bottom ? lowerFine : settings.fine;
        const coarse = bottom ? lowerCoarse : settings.coarse;
        result[p] = (bottom ? lower : upper) *
            Math.max(-48, Math.min(48, (bands.fine[p] * fine + bands.coarse[p] * coarse) / 100));
    }
    return result;
}

function renderTone(rgba, width, height, field, fieldWidth, fieldHeight, mask, strength, blendMask = true) {
    const output = new Uint8Array(rgba);
    const matched = width === fieldWidth && height === fieldHeight;
    const scale = strength / 100;
    const xPositions = Float32Array.from({ length: width }, (_, x) =>
        Math.min(fieldWidth - 1, Math.max(0, (x + .5) * fieldWidth / width - .5)));
    for (let y = 0; y < height; y++) {
        const v = Math.min(fieldHeight - 1, Math.max(0, (y + .5) * fieldHeight / height - .5));
        const y0 = Math.floor(v);
        const row = y0 * fieldWidth;
        const lower = Math.min(y0 + 1, fieldHeight - 1) * fieldWidth;
        for (let x = 0, p = y * width; x < width; x++, p++) {
            const i = p * 4;
            if ((mask && !mask[p]) || rgba[i + 3] !== 255) continue;
            let level = field[p];
            if (!matched) {
                const u = xPositions[x], x0 = Math.floor(u), x1 = Math.min(x0 + 1, fieldWidth - 1);
                const top = field[row + x0] + (field[row + x1] - field[row + x0]) * (u - x0);
                const bottom = field[lower + x0] + (field[lower + x1] - field[lower + x0]) * (u - x0);
                level = top + (bottom - top) * (v - y0);
            }
            const delta = level * scale * (blendMask ? mask[p] / 255 : 1);
            const bounded = Math.max(-Math.min(rgba[i], rgba[i + 1], rgba[i + 2]),
                Math.min(255 - Math.max(rgba[i], rgba[i + 1], rgba[i + 2]), Math.round(delta)));
            for (let channel = 0; channel < 3; channel++) output[i + channel] += bounded;
        }
    }
    return output;
}

module.exports = { buildToneField, buildToneBands, combineToneBands, renderTone, hasToneEffect, isLower };
