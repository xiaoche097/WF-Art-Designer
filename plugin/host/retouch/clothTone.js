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

function buildToneBands(rgba, mask, width, height, regions, reconstruct = false, selected = false) {
    const bands = analyzeToneBands(rgba, mask, width, height, regions, reconstruct, selected);
    if (!reconstruct) return bands;

    // Fit the residual folds on a temporary reconstruction. Keep the source
    // pixels for final compositing so their weave is never repeatedly filtered.
    for (let pass = 0; pass < 2; pass++) {
        const current = combineToneBands(bands, { fine: 100, coarse: 100 });
        const surface = renderTone(rgba, width, height, current, width, height, mask, 100);
        const residual = analyzeToneBands(surface, mask, width, height, regions, true, selected);
        for (let p = 0; p < mask.length; p++) {
            if (bands.hardEdges[p]) continue;
            bands.fine[p] += residual.fine[p] * .8;
            bands.coarse[p] += residual.coarse[p] * (selected ? .93 : .86);
        }
    }
    finishFineFolds(rgba, mask, width, height, regions, bands);
    preserveFormLighting(rgba, mask, width, height, regions, bands);
    bands.deep = measureDeepFolds(rgba, mask, width, height, regions, bands);
    // Taper inside the garment, never expand its mask onto skin or background.
    const radius = Math.round(Math.max(width, height) * .012);
    const coverage = boxBlur(Float32Array.from(mask, v => v ? 1 : 0), width, height, radius);
    for (let p = 0; p < mask.length; p++) {
        const t = Math.max(0, Math.min(1, (coverage[p] - .49) / .51));
        const weight = .12 + .88 * t * t * (3 - 2 * t);
        bands.fine[p] *= weight;
        bands.coarse[p] *= weight;
        bands.deep[p] *= weight;
    }
    return bands;
}

// Estimate the missing light between two shoulders of the same fabric.
// Work on low-frequency luminance, leaving weave in the source pixels.
function measureDeepFolds(rgba, mask, width, height, regions, bands) {
    const edge = Math.max(width, height);
    const radius = Math.max(1, Math.round(edge * .0015));
    const light = new Float32Array(mask.length);
    const blocked = new Float32Array(mask.length);
    for (let p = 0; p < mask.length; p++) {
        light[p] = luminance(rgba, p * 4);
        if (!mask[p] || rgba[p * 4 + 3] !== 255 || (regions &&
            ((p % width && regions[p] !== regions[p - 1]) || (p >= width && regions[p] !== regions[p - width])))) blocked[p] = 1;
        if (bands.hardEdges[p]) {
            for (const q of [p - 1, p - width]) {
                if (q < 0 || (q === p - 1 && p % width === 0)) continue;
                const i = p * 4, j = q * 4;
                const green = rgba[i + 1] - rgba[j + 1];
                if (Math.abs(light[p] - light[q]) > 82 || Math.abs(rgba[i] - rgba[j] - green) > 20 ||
                    Math.abs(rgba[i + 2] - rgba[j + 2] - green) > 20) blocked[p] = blocked[q] = 1;
            }
        }
    }
    const surface = boxBlur(light, width, height, radius);
    const barrier = boxBlur(blocked, width, height, radius);
    const relief = new Float32Array(mask.length);
    const steps = Math.max(2, Math.round(edge * .0035));
    const axes = [[1, 0], [0, 1], [1, 1], [1, -1]];
    for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
        if (barrier[p] > .0001 || surface[p] > 242) continue;
        const i = p * 4;
        let best = 0;
        for (const [dx, dy] of axes) {
            const stride = dx + dy * width;
            const reach = Math.min(dx ? Math.min(x, width - 1 - x) : Infinity,
                dy ? Math.min(y, height - 1 - y) : Infinity);
            const step = dx && dy ? Math.max(1, Math.round(steps * .707)) : steps;
            let left = 0, right = 0, jumpLeft = 0, jumpRight = 0;
            for (let k = 1; k <= 12 && k * step <= reach; k++) {
                const a = p - k * step * stride, b = p + k * step * stride;
                if (barrier[a] > .0001 || barrier[b] > .0001 ||
                    regions && (regions[a] !== regions[p] || regions[b] !== regions[p])) break;
                const l = surface[a] - surface[p], r = surface[b] - surface[p];
                // Stop at a second valley (parallel pleats) or across a cast shadow.
                if (l < left - 10 || r < right - 10 || Math.min(l, r) < -12) break;
                for (let n = 0; n < step; n++) {
                    const u = a + n * stride, v = b - n * stride;
                    jumpLeft = Math.max(jumpLeft, light[u] - light[u + stride]);
                    jumpRight = Math.max(jumpRight, light[v] - light[v - stride]);
                }
                left = Math.max(left, l);
                right = Math.max(right, r);
                const depth = Math.min(l, r);
                if (depth < 6 || depth <= best || (jumpLeft > .72 * l && jumpRight > .72 * r)) continue;
                const contrast = Math.abs(l - r);
                const chroma = Math.max(
                    Math.abs(rgba[a * 4] - rgba[a * 4 + 1] - rgba[i] + rgba[i + 1]),
                    Math.abs(rgba[b * 4] - rgba[b * 4 + 1] - rgba[i] + rgba[i + 1]),
                    Math.abs(rgba[a * 4 + 2] - rgba[a * 4 + 1] - rgba[i + 2] + rgba[i + 1]),
                    Math.abs(rgba[b * 4 + 2] - rgba[b * 4 + 1] - rgba[i + 2] + rgba[i + 1]));
                const confidence = Math.max(0, Math.min(1, (36 - chroma) / 20)) * Math.min(1, (depth - 6) / 9) *
                    Math.max(0, 1 - contrast / (4 * depth + 15));
                best = Math.max(best, depth * confidence);
            }
        }
        // Only fill the deficit remaining after the normal two-band correction.
        const existing = Math.max(0, bands.fine[p] + bands.coarse[p]);
        relief[p] = Math.max(0, Math.min(72, best * .92) - existing);
    }
    // Regress the correction on local tone to follow narrow folds without
    // spreading the lift onto the brighter fabric bordering each crease.
    const span = Math.max(3, Math.round(edge * .006));
    const mean = values => boxBlur(values, width, height, span);
    const mu = mean(surface), offset = mean(relief);
    const variance = mean(surface.map(v => v * v));
    const slope = mean(surface.map((v, p) => v * relief[p]));
    for (let p = 0; p < mask.length; p++) {
        const covariance = slope[p] - mu[p] * offset[p];
        slope[p] = Math.max(-.9, Math.min(0, covariance / (Math.max(0, variance[p] - mu[p] ** 2) + 18)));
        offset[p] -= slope[p] * mu[p];
    }
    const gain = mean(slope), softened = mean(offset);
    const nearby = boxBlur(relief, width, height, radius);
    for (let p = 0; p < mask.length; p++) {
        softened[p] = barrier[p] > .0001 ? 0 :
            Math.max(0, Math.min(nearby[p] * 1.4, 72, softened[p] + gain[p] * surface[p]));
    }
    return softened;
}

function preserveFormLighting(rgba, mask, width, height, regions, bands) {
    const edge = Math.max(width, height);
    const light = new Float32Array(mask.length);
    const horizontal = new Float32Array(mask.length);
    const vertical = new Float32Array(mask.length);
    const edges = new Float32Array(mask.length);
    for (let p = 0; p < mask.length; p++) {
        if (mask[p] && rgba[p * 4 + 3] === 255) light[p] = luminance(rgba, p * 4);
    }
    for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
        if (!mask[p] || rgba[p * 4 + 3] !== 255) continue;
        if (x) horizontal[p] = toneAffinity(p, p - 1, rgba, mask, light, regions, edges);
        if (y) vertical[p] = toneAffinity(p, p - width, rgba, mask, light, regions, edges);
    }
    const surface = smoothTone(light, width, height, horizontal, vertical, Math.max(2, edge * .004));
    const near = Math.max(2, Math.round(edge * .009));
    const foldSpan = Math.max(3, Math.round(edge * .018));
    const far = Math.max(near * 3, Math.round(edge * .049));
    const directions = [[1, 0], [0, 1], [1, 1], [-1, 1]];
    const weave = repeatedTexture(light, surface, mask, width, height, directions);
    const radius = Math.max(6, edge * .051);
    const fineDrift = smoothTone(bands.fine, width, height, horizontal, vertical, radius);
    const fineRelief = fitFineRelief(light, width, height, horizontal, vertical);
    const ramp = new Float32Array(mask.length);
    const localLight = new Float32Array(mask.length);
    const valley = new Float32Array(mask.length);
    const highlight = new Float32Array(mask.length);
    for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
        if (!mask[p] || edges[p]) continue;
        let slope = 0;
        let crease = 0;
        const lower = isLower(regions?.[p]);
        for (const [dx, dy] of directions) {
            if (dx && (x < far || x + far >= width) || dy && (y < far || y + far >= height)) continue;
            const step = dx + dy * width;
            const first = p - step * far, last = p + step * far;
            if (!mask[first] || !mask[last] || isLower(regions?.[first]) !== lower || isLower(regions?.[last]) !== lower) continue;
            const a = surface[p] - surface[first], b = surface[last] - surface[p];
            const local = surface[p + step * near] - surface[p - step * near];
            if (a * b > 0 && a * local > 0) {
                const gradual = Math.min(1, Math.abs(local) / 2.5);
                slope = Math.max(slope, gradual * Math.abs(a + b));
            }
            const ridgeLeft = p - step * foldSpan, ridgeRight = p + step * foldSpan;
            if (!mask[ridgeLeft] || !mask[ridgeRight] || isLower(regions?.[ridgeLeft]) !== lower || isLower(regions?.[ridgeRight]) !== lower) continue;
            const left = surface[ridgeLeft] - surface[p], right = surface[ridgeRight] - surface[p];
            if (left * right > 0) crease = Math.max(crease, Math.min(Math.abs(left), Math.abs(right)));
            if (left > 0 && right > 0) {
                const a = surface[p - step * near] - surface[p], b = surface[p + step * near] - surface[p];
                // A deep crease has a dark core with matching shoulders at both scales.
                // Blending only one shoulder would lift the edge of a cast shadow.
                const paired = Math.min(left, right, a * 2, b * 2);
                const symmetry = Math.min(left, right) / Math.max(left, right);
                valley[p] = Math.max(valley[p], Math.min(8, Math.max(0, paired - 10) * .33) * symmetry);
            }
            if (left < -10 && right < -10 && surface[p] > 174) {
                const intensity = Math.min(1, (surface[p] - 174) / 37);
                highlight[p] = Math.max(highlight[p], intensity * Math.min(1, (-Math.max(left, right) - 10) / 26));
            }
        }
        localLight[p] = 1 - Math.min(1, Math.max(0, (crease - 3) / 9));
        ramp[p] = Math.min(1, Math.max(0, (slope - Math.max(23, crease * 2)) / 16));
    }
    // A continuous lighting transition has shoulders on both sides. Extend
    // protection a short distance along the same connected fabric.
    const spread = smoothTone(ramp, width, height, horizontal, vertical, Math.max(6, edge * .028));
    const creaseGuard = smoothTone(localLight, width, height, horizontal, vertical, Math.max(2, edge * .009));
    const reflections = smoothTone(highlight, width, height, horizontal, vertical, Math.max(2, edge * .009));
    const fabric = smoothTone(surface, width, height, horizontal, vertical, Math.max(5, edge * .038));
    // Separate local relief from the slower change in the garment's form.
    // Smoothing the correction on the same fabric keeps adjoining pixels consistent.
    const residual = Float32Array.from(surface, (value, p) => fabric[p] - value);
    const creaseRelief = smoothTone(residual, width, height, horizontal, vertical, Math.max(3, edge * .01));
    const formRelief = smoothTone(residual, width, height, horizontal, vertical, Math.max(4, edge * .034));
    const creaseActivity = smoothTone(Float32Array.from(residual, (value, p) => Math.abs(value - creaseRelief[p])),
        width, height, horizontal, vertical, Math.max(3, edge * .02));
    for (let p = 0; p < mask.length; p++) {
        if (!mask[p] || edges[p]) continue;
        const lightConfidence = creaseGuard[p];
        const stableLight = Math.min(1, spread[p] * 3.3) * (.45 + .55 * lightConfidence);
        // Remove broad exposure drift from the final correction, after the
        // fine and coarse passes have accumulated. Never invert a correction.
        const fine = bands.fine[p];
        const fineOffset = Math.min(Math.abs(fine), Math.max(0, Math.sign(fine) * fineDrift[p]));
        const lightingWeight = 1 - .99 * stableLight;
        const measuredFine = (fine - Math.sign(fine) * .64 * lightConfidence * fineOffset) * .76;
        const amount = Math.abs(fineRelief[p]);
        // Fine ripples need a stronger response than already prominent ridges,
        // where extrapolating past the reconstructed surface would invert the fold.
        const gain = 1.95 - 1.07 * Math.min(1, Math.max(0, (amount - 1.3) / 4.6));
        const fittedFine = Math.max(-17, Math.min(21, fineRelief[p] * gain));
        const fineConfidence = .25 + Math.min(.75, amount / 4);
        const fineDelta = (.25 * measuredFine + .75 * fittedFine) * fineConfidence * (1 - .76 * stableLight);
        const localRelief = creaseRelief[p] - formRelief[p];
        const activity = Math.min(1, Math.max(0, (creaseActivity[p] - .55) / 2.3));
        const formWeight = Math.max(.42, 1 - .95 * (1 - activity) * lightConfidence);
        // Lift recessed creases more than we lower the neighboring highlights.
        const reliefGain = localRelief > 0 ? 1.45 : .75;
        const coarseDelta = Math.max(-19, Math.min(24, localRelief * 2.6 * reliefGain)) * lightingWeight * formWeight;
        const observed = residual[p];
        const combined = fineDelta + coarseDelta;
        // Limit the coarse correction where both bands already address the same fold.
        const agreement = Math.min(Math.abs(fineDelta), Math.abs(coarseDelta));
        const measuredDepth = combined > 0 && observed > 2 ? valley[p] * (1 - stableLight) : 0;
        const correctionLimit = 2 + Math.abs(observed) * 1.27 + measuredDepth * 1.3;
        const limit = fineDelta * coarseDelta > 0
            ? 1 - Math.min(1, agreement / 3) * Math.max(0, 1 - correctionLimit / Math.abs(combined))
            : 1;
        const textureProtection = weave[p] * (1 - Math.min(1, valley[p] / 8) * .85);
        const highlightProtection = 1 - .83 * Math.max(highlight[p], reflections[p]);
        // The coarse limit comes from a broader tone band and does not describe small ripples.
        bands.fine[p] = fineDelta * (1 - .8 * textureProtection) * (fineDelta < 0 ? .46 + .54 * highlightProtection : 1);
        bands.coarse[p] = coarseDelta * limit * (1 - .31 * textureProtection) *
            (coarseDelta < 0 ? highlightProtection : 1);
    }
}

function fitFineRelief(brightness, width, height, horizontal, vertical) {
    const edge = Math.max(width, height);
    const fabric = smoothTone(brightness, width, height, horizontal, vertical, Math.max(1.2, edge * .0019));
    const light = smoothTone(fabric, width, height, horizontal, vertical, Math.max(3, edge * .032));
    const neighborhood = Math.max(3, edge * .026);
    const average = values => smoothTone(values, width, height, horizontal, vertical, neighborhood);
    // Fit a local linear relationship to the body's illumination. The original
    // microtexture remains in the source pixels when this relief is applied.
    const meanLight = average(light);
    const meanFabric = average(fabric);
    const lightSquared = average(light.map(value => value ** 2));
    const lightFabric = average(light.map((value, p) => value * fabric[p]));
    const slope = meanLight.map((value, p) =>
        (lightFabric[p] - value * meanFabric[p]) / (.8 + Math.max(0, lightSquared[p] - value ** 2)));
    const intercept = meanFabric.map((value, p) => value - slope[p] * meanLight[p]);
    const slopeMean = average(slope);
    const interceptMean = average(intercept);
    return fabric.map((value, p) => slopeMean[p] * light[p] + interceptMean[p] - value);
}

function repeatedTexture(light, surface, mask, width, height, directions) {
    const edge = Math.max(width, height);
    const signal = light.map((value, p) => value - surface[p]);
    const periodic = new Float32Array(mask.length);
    // Use several spacings because thread and knitted ridge widths vary in the image.
    const lags = [.003, .0055, .0085].map(fraction => Math.max(2, Math.round(edge * fraction)));
    const margin = Math.max(...lags) * 2;
    for (let y = margin; y < height - margin; y++) for (let x = margin, p = y * width + margin; x < width - margin; x++, p++) {
        if (!mask[p] || Math.abs(signal[p]) < 1.8) continue;
        const polarity = Math.sign(signal[p]);
        for (const [dx, dy] of directions) {
            for (const lag of lags) {
                const step = (dx + dy * width) * lag;
                if (!mask[p - step * 2] || !mask[p - step] || !mask[p + step] || !mask[p + step * 2]) continue;
                const repeat = Math.min(polarity * signal[p], polarity * signal[p - step * 2], polarity * signal[p + step * 2],
                    -polarity * signal[p - step], -polarity * signal[p + step]);
                periodic[p] = Math.max(periodic[p], Math.min(1, Math.max(0, (repeat - 1.6) / 3)));
            }
        }
    }
    const density = boxBlur(periodic, width, height, Math.max(2, Math.round(edge * .009)));
    return density.map(value => Math.min(1, value * 7));
}

function finishFineFolds(rgba, mask, width, height, regions, bands) {
    const edge = Math.max(width, height);
    const length = mask.length;
    const brightness = new Float32Array(length);
    const corrected = new Float32Array(length);
    const horizontal = new Float32Array(length);
    const vertical = new Float32Array(length);
    const boundaries = new Float32Array(length);
    for (let p = 0; p < length; p++) {
        if (mask[p] && rgba[p * 4 + 3] === 255) {
            brightness[p] = luminance(rgba, p * 4);
            corrected[p] = brightness[p] + Math.max(-36, Math.min(36, bands.fine[p]));
        }
    }
    const affinity = (p, q, before, after) => {
        if (!mask[q] || rgba[q * 4 + 3] !== 255 || isLower(regions?.[p]) !== isLower(regions?.[q])) return 0;
        const light = Math.abs(brightness[p] - brightness[q]);
        const i = p * 4, j = q * 4;
        const chroma = Math.max(Math.abs((rgba[i] - rgba[i + 1]) - (rgba[j] - rgba[j + 1])),
            Math.abs((rgba[i + 2] - rgba[i + 1]) - (rgba[j + 2] - rgba[j + 1])));
        const extended = light >= 6 && before >= 0 && after >= 0 && mask[before] && mask[after] &&
            Math.abs(brightness[after] - brightness[before]) >= 68 &&
            (brightness[p] - brightness[q]) * (brightness[after] - brightness[before]) > 0;
        if (light >= 28 || chroma >= 19 || extended) {
            boundaries[p] = boundaries[q] = 1;
            return 0;
        }
        return Math.exp(-Math.max(0, light - 23) / 16 - Math.max(0, chroma - 4) / 8);
    };
    for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
        if (!mask[p] || rgba[p * 4 + 3] !== 255) continue;
        if (x) horizontal[p] = affinity(p, p - 1, x > 2 ? p - 3 : -1, x + 2 < width ? p + 2 : -1);
        if (y) vertical[p] = affinity(p, p - width, y > 2 ? p - 3 * width : -1, y + 2 < height ? p + 2 * width : -1);
    }
    const density = boxBlur(boundaries, width, height, Math.max(2, Math.round(edge * .009)));
    const base = smoothTone(corrected, width, height, horizontal, vertical, Math.max(1.7, edge * .0026));
    // Keep the large-scale illumination as the guide and fit the remaining fabric relief.
    const shape = smoothTone(base, width, height, horizontal, vertical, Math.max(6, edge * .085));
    const gap = Float32Array.from(base, (value, p) => value - shape[p]);
    const broadGap = smoothTone(gap, width, height, horizontal, vertical, Math.max(3, edge * .018));
    // A smooth drape can have a large residual without containing fine wrinkles.
    // Require nearby relief at a finer scale before finishing those areas.
    const fineActivity = Float32Array.from(gap, (delta, p) => Math.abs(delta - broadGap[p]));
    const activity = smoothTone(fineActivity, width, height, horizontal, vertical, Math.max(3, edge * .011));
    const reliability = gap.map((delta, p) => mask[p] && !boundaries[p] ? 1 / (1 + (delta / 3.5) ** 2) : 0);
    const smoothed = fitFabricResidual(gap, reliability, horizontal, vertical, width, height, Math.max(3, edge * .039) ** 2);
    const initial = Float32Array.from(bands.fine, (value, p) => Math.abs(value + bands.coarse[p]));
    const busyArea = smoothTone(initial, width, height, horizontal, vertical, Math.max(5, edge * .026));
    // Fade at the garment or explicit Photoshop selection boundary.
    const distance = new Uint16Array(length);
    const maxRange = Math.max(5, Math.round(edge * .022));
    for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
        if (!mask[p] || !x || !y || x === width - 1 || y === height - 1) continue;
        distance[p] = Math.min(maxRange, 1 + Math.min(distance[p - 1], distance[p - width]));
    }
    for (let y = height - 1, p = length - 1; y >= 0; y--) for (let x = width - 1; x >= 0; x--, p--) {
        if (!distance[p]) continue;
        distance[p] = Math.min(distance[p], 1 + Math.min(distance[p + 1], distance[p + width]));
    }
    const halfGradient = Math.max(8, Math.round(edge * .082));
    const localGradient = Math.max(2, Math.round(edge * .009));
    const verticalGradient = halfGradient * width;
    for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
        if (!mask[p] || boundaries[p] || bands.hardEdges[p]) continue;
        const strength = Math.max(initial[p], busyArea[p]);
        const room = Math.max(0, Math.min(1, (18 - strength) / 11));
        const nearby = Math.max(0, Math.min(1, (activity[p] - .5) / 1.75));
        const guard = Math.max(0, 1 - density[p] * 2);
        const correction = smoothed[p] - gap[p];
        const feather = Math.min(1, distance[p] * 2 / maxRange);
        let slope = 0;
        if (x >= halfGradient && x + halfGradient < width && mask[p - halfGradient] && mask[p + halfGradient]) {
            slope = continuousSlope(base, p, localGradient, halfGradient);
        }
        if (y >= halfGradient && y + halfGradient < height && mask[p - verticalGradient] && mask[p + verticalGradient]) {
            slope = Math.max(slope, continuousSlope(base, p, localGradient * width, verticalGradient));
        }
        const form = 1 - Math.max(0, Math.min(1, (slope - 5) / 10));
        bands.fine[p] += form * guard * room * nearby * feather * Math.max(-23, Math.min(23, correction * 1.5));
    }
}

function continuousSlope(values, p, near, far) {
    const center = values[p];
    const a = center - values[p - far], b = values[p + far] - center;
    const left = center - values[p - near], right = values[p + near] - center;
    if (a * b <= 0 || a * left <= 0 || b * right <= 0) return 0;
    const balanced = Math.min(Math.abs(left), Math.abs(right)) / Math.max(Math.abs(left), Math.abs(right));
    return balanced * Math.min(Math.abs(a), Math.abs(b));
}

function fitFabricResidual(gap, weights, horizontal, vertical, width, height, lambda) {
    // Solve weighted line fits with the tridiagonal system. Zero affinities
    // split each line at seams, cast shadows and garment boundaries.
    const length = Math.max(width, height);
    const diagonal = new Float32Array(length);
    const rhs = new Float32Array(length);
    const scratch = new Float32Array(gap.length);
    const across = new Float32Array(gap.length);
    const down = new Float32Array(gap.length);
    function fitLines(values, next, lines, count, stride, step, links) {
        for (let line = 0; line < lines; line++) {
            const first = line * stride;
            for (let i = 0, p = first; i < count; i++, p += step) {
                const left = i ? lambda * links[p] : 0;
                const right = i + 1 < count ? lambda * links[p + step] : 0;
                const anchor = .07 + weights[p];
                const denom = anchor + left + right - (i ? left * diagonal[i - 1] : 0);
                diagonal[i] = right / denom;
                rhs[i] = (anchor * values[p] + (i ? left * rhs[i - 1] : 0)) / denom;
            }
            for (let i = count - 1, p = first + i * step; i >= 0; i--, p -= step) {
                next[p] = rhs[i] + (i + 1 < count ? diagonal[i] * next[p + step] : 0);
            }
        }
    }
    fitLines(gap, scratch, height, width, width, 1, horizontal);
    fitLines(scratch, across, width, height, 1, width, vertical);
    fitLines(gap, scratch, width, height, 1, width, vertical);
    fitLines(scratch, down, height, width, width, 1, horizontal);
    for (let p = 0; p < gap.length; p++) across[p] = .5 * (across[p] + down[p]);
    return across;
}
function analyzeToneBands(rgba, mask, width, height, regions, reconstruct, selected) {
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
    const reach = new Uint16Array(mask.length);
    const fineRadius = Math.max(3, Math.round(edge * (reconstruct ? .008 : .006)));
    const coarseRadius = Math.max(fineRadius + 2, Math.round(edge * (reconstruct ? selected ? .054 : .046 : .021)));
    const analysis = { texture, detail, horizontal, vertical, width, height, reach, fine, coarse };
    for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [-1, 1]]) {
        const length = Math.hypot(dx, dy);
        const large = Math.round(coarseRadius / length);
        const medium = reconstruct ? Math.max(3, Math.round(large * .61)) : 0;
        const nearby = reconstruct ? Math.max(2, Math.round(large * .32)) : 0;
        measureFolds(analysis, dx, dy, Math.max(2, Math.round(fineRadius / length)), large, medium, nearby);
    }
    for (let p = 0; p < mask.length; p++) {
        const fabricWeight = 1 - Math.min(.78, edgeDensity[p] * 8);
        const narrowFold = detail[p] - texture[p];
        const broadFold = broad[p] - detail[p];
        if (reconstruct) {
            const protection = hardEdges[p] ? 0 : fabricWeight ** 2;
            fine[p] = protection * reconstructFold(narrowFold, fine[p], 30, selected);
            coarse[p] = protection * reconstructFold(broadFold, coarse[p], 38, selected);
        } else {
            const broadOnly = fine[p] * coarse[p] > 0
                ? Math.sign(coarse[p]) * Math.max(0, Math.abs(coarse[p]) - Math.abs(fine[p])) : coarse[p];
            fine[p] = fabricWeight * foldCorrection(narrowFold, fine[p], .68, .4, 24);
            coarse[p] = fabricWeight * foldCorrection(broadFold, broadOnly, .37, .22, 26);
        }
    }
    const featherScale = !reconstruct ? .0017 : selected ? .0048 : .0037;
    const feather = Math.max(1, edge * featherScale);
    const bands = {
        fine: smoothTone(fine, width, height, horizontal, vertical, feather),
        coarse: smoothTone(coarse, width, height, horizontal, vertical, feather),
    };
    if (reconstruct) {
        bands.hardEdges = hardEdges;
        for (let p = 0; p < mask.length; p++) {
            if (hardEdges[p]) bands.fine[p] = bands.coarse[p] = 0;
        }
    }
    return bands;
}

// Measure a ridge or valley across the fold. Both flanks must be reachable
// within the garment, and a one-sided light transition does not form a fold.
function measureFolds({ texture, detail, horizontal, vertical, width, height, reach, fine, coarse }, dx, dy, small, large, medium, nearby) {
    const step = dx + dy * width;
    function connected(p, q) {
        if (!dy) return horizontal[p] >= .22;
        if (!dx) return vertical[p] >= .22;
        const near = p - dx, far = q + dx;
        return Math.max(
            Math.min(horizontal[dx > 0 ? p : near], vertical[near]),
            Math.min(vertical[p], horizontal[dx > 0 ? far : q]),
        ) >= .22;
    }
    for (let y = 0, p = 0; y < height; y++) {
        for (let x = 0; x < width; x++, p++) {
            const inBounds = y >= dy && x - dx >= 0 && x - dx < width;
            reach[p] = inBounds && connected(p, p - step) ? Math.min(large, reach[p - step] + 1) : 0;
        }
    }
    for (let y = height - 1, p = reach.length - 1; y >= 0; y--) {
        for (let x = width - 1; x >= 0; x--, p--) {
            const inBounds = y + dy < height && x + dx >= 0 && x + dx < width;
            const left = reach[p];
            const right = inBounds && connected(p + step, p) ? Math.min(large, reach[p + step] + 1) : 0;
            reach[p] = right;
            if (!left || !right) continue;
            const narrow = pairedContrast(texture, p, step, left, right, small);
            const broad = pairedContrast(detail, p, step, left, right, large);
            if (Math.abs(narrow) > Math.abs(fine[p])) fine[p] = narrow;
            const middle = medium ? pairedContrast(detail, p, step, left, right, medium, .34) : 0;
            const corner = nearby ? pairedContrast(detail, p, step, left, right, nearby, .34) : 0;
            // The nearest matching flanks describe the crease itself. Wider
            // samples may reach the garment's underlying bend or lighting.
            const fold = corner || middle || broad;
            if (Math.abs(fold) > Math.abs(coarse[p])) coarse[p] = fold;
        }
    }
}

function pairedContrast(values, p, step, left, right, radius, minimumReach = .45) {
    const a = Math.min(radius, left);
    const b = Math.min(radius, right);
    if (Math.min(a, b) < Math.max(1, Math.floor(radius * minimumReach))) return 0;
    const first = values[p - a * step] - values[p];
    const second = values[p + b * step] - values[p];
    if (first * second <= 0) return 0;
    // A short flank next to an occlusion can still support a fold, but
    // cannot use a brighter neighbor across the silhouette as a reference.
    const balanced = Math.min(Math.abs(first), Math.abs(second));
    const baseline = Math.abs((first * b + second * a) / (a + b));
    return Math.sign(first) * Math.min(baseline, balanced * 1.6) * Math.min(1, (a + b) / (radius * 1.65));
}

function foldCorrection(band, directional, lift, lower, maximum) {
    const contrast = band * directional > 0 ? Math.abs(directional) : 0;
    const evidence = Math.min(1, Math.max(0, contrast - 1) / 10);
    const deep = Math.min(1, Math.max(0, contrast - 12) / 18);
    // Allow deeper correction where both flanks agree with the tone band.
    // One-sided lighting transitions keep most of their original contrast.
    return band > 0 ? Math.min(maximum, band * (lift + .20 * evidence + .24 * deep)) :
        Math.max(-14, band * lower * (.72 + .28 * evidence));
}

function reconstructFold(band, directional, maximum, selected) {
    // The paired flanks estimate what the underlying illumination would be
    // without the crease. The tone band rejects inconsistent estimates and
    // caps their influence where the surrounding fabric is not well matched.
    if (band * directional <= 0) return 0;
    const contrast = Math.abs(directional);
    const confidence = Math.min(1, Math.max(0, (contrast - 2) / 6));
    const amount = selected
        ? Math.min(contrast * 1.54, Math.max(Math.abs(band) * 4.5, contrast * .62), maximum)
        : Math.min(contrast * 1.23, Math.max(Math.abs(band) * 3.85, contrast * .43), maximum);
    return Math.sign(band) * confidence * amount * (band > 0 ? 1 : .94);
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

function buildGarmentRelief(original, candidate, mask, width, height, regions) {
    if (mask.length !== width * height || original.length !== mask.length * 4 || candidate.length !== original.length) {
        throw Error("衣物重建尺寸不匹配");
    }
    const usable = mask.map((weight, p) => candidate[p * 4 + 3] === 255 && original[p * 4 + 3] === 255 ? weight : 0);
    const brightness = new Float32Array(mask.length);
    const rebuiltBrightness = new Float32Array(mask.length);
    const delta = new Float32Array(mask.length);
    const hardEdges = new Float32Array(mask.length);
    const horizontal = new Float32Array(mask.length);
    const vertical = new Float32Array(mask.length);
    for (let p = 0; p < mask.length; p++) {
        if (!usable[p]) continue;
        const i = p * 4;
        brightness[p] = luminance(original, i);
        rebuiltBrightness[p] = luminance(candidate, i);
        delta[p] = Math.max(-54, Math.min(54, rebuiltBrightness[p] - brightness[p]));
    }
    for (let y = 0, p = 0; y < height; y++) {
        for (let x = 0; x < width; x++, p++) {
            if (!usable[p]) continue;
            if (x) {
                horizontal[p] = toneAffinity(p, p - 1, original, usable, brightness, regions, hardEdges);
                toneAffinity(p, p - 1, candidate, usable, rebuiltBrightness, regions, hardEdges);
            }
            if (y) {
                vertical[p] = toneAffinity(p, p - width, original, usable, brightness, regions, hardEdges);
                toneAffinity(p, p - width, candidate, usable, rebuiltBrightness, regions, hardEdges);
            }
        }
    }
    const edge = Math.max(width, height);
    const density = boxBlur(hardEdges, width, height, Math.max(2, Math.round(edge * .009)));
    const surface = smoothTone(delta, width, height, horizontal, vertical, Math.max(1.5, edge * .002));
    const quietLight = smoothTone(brightness, width, height, horizontal, vertical, Math.max(4, edge * .026));
    const illumination = smoothTone(surface, width, height, horizontal, vertical, Math.max(4, edge * .062));
    // Estimate the candidate's exposure shift from quiet pixels in each garment.
    // This keeps broader crease corrections that a local high-pass would remove.
    const histograms = [new Uint32Array(109), new Uint32Array(109)];
    const counts = [0, 0];
    for (let p = 0; p < mask.length; p++) {
        if (usable[p] < 192 || hardEdges[p] || Math.abs(brightness[p] - quietLight[p]) > 2.4) continue;
        const group = Number(isLower(regions?.[p]));
        histograms[group][Math.round(surface[p]) + 54]++;
        counts[group]++;
    }
    const exposure = histograms.map((histogram, group) => {
        if (counts[group] < 16) return null;
        let count = 0;
        for (let i = 0; i < histogram.length; i++) {
            count += histogram[i];
            if (count * 2 >= counts[group]) return i - 54;
        }
        return null;
    });
    for (let p = 0; p < mask.length; p++) {
        if (!usable[p] || hardEdges[p]) { delta[p] = 0; continue; }
        const protection = Math.max(0, 1 - density[p] * 7);
        const bias = exposure[Number(isLower(regions?.[p]))] ?? illumination[p];
        delta[p] = protection * Math.max(-42, Math.min(42, surface[p] - bias));
    }
    if (delta.some(value => Math.abs(value) > .55)) {
        finishReconstructedCreases(brightness, delta, usable, width, height, regions, horizontal, vertical, hardEdges, density);
    }
    return delta;
}

function finishReconstructedCreases(brightness, delta, mask, width, height, regions, horizontal, vertical, hardEdges, density) {
    const edge = Math.max(width, height);
    const sourceFine = fitFineRelief(brightness, width, height, horizontal, vertical);
    const supplied = [0, 0];
    const original = [0, 0];
    for (let p = 0; p < mask.length; p++) {
        if (mask[p] < 192 || hardEdges[p]) continue;
        const group = Number(isLower(regions?.[p]));
        supplied[group] += Math.abs(delta[p]);
        original[group] += Math.abs(sourceFine[p]);
    }
    const finishWeight = original.map((energy, group) =>
        Math.min(1, Math.max(0, (.32 - supplied[group] / Math.max(1, energy)) / .18)));
    if (!finishWeight.some(Boolean)) return;

    const corrected = brightness.map((value, p) => value + delta[p]);
    const remaining = fitFineRelief(corrected, width, height, horizontal, vertical);
    const modelActivity = smoothTone(delta.map(Math.abs), width, height, horizontal, vertical, Math.max(3, edge * .022));
    const narrow = Math.max(3, edge * .01);
    const context = Math.max(4, edge * .016);
    const sourceBase = smoothTone(brightness, width, height, horizontal, vertical, narrow);
    const correctedBase = smoothTone(corrected, width, height, horizontal, vertical, narrow);
    const shortDetail = brightness.map((value, p) => value - sourceBase[p]);
    const overlap = smoothTone(shortDetail.map((value, p) => value * (corrected[p] - correctedBase[p])),
        width, height, horizontal, vertical, context);
    const energy = smoothTone(shortDetail.map(value => value ** 2), width, height, horizontal, vertical, context);
    const grainBase = smoothTone(brightness, width, height, horizontal, vertical, Math.max(2, edge * .004));
    const weave = repeatedTexture(brightness, grainBase, mask, width, height, [[1, 0], [0, 1], [1, 1], [-1, 1]]);
    for (let p = 0; p < mask.length; p++) {
        if (!mask[p] || hardEdges[p]) continue;
        // Only finish ripples that still follow the original crease and are
        // inside a patch the candidate has actually retouched.
        const persistence = overlap[p] / Math.max(1, energy[p]);
        const aligned = Math.sign(sourceFine[p]) * remaining[p] / Math.max(1.2, Math.abs(sourceFine[p]));
        const matched = Math.min(1, Math.max(0, (aligned - .34) / .55));
        const stillVisible = Math.min(1, Math.max(0, (persistence - .43) / .30));
        const processed = Math.min(1, Math.max(0, (modelActivity[p] - .8) / 2));
        const weight = finishWeight[Number(isLower(regions?.[p]))] * matched * stillVisible * processed;
        const protection = (1 - .9 * weave[p]) * Math.max(0, 1 - density[p] * 7);
        const detail = Math.max(-9, Math.min(10, remaining[p] * 1.22));
        delta[p] = Math.max(-42, Math.min(42, delta[p] + detail * protection * weight));
    }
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
        const deep = settings.deep && bands.deep ? bands.deep[p] * settings.deep * coarse / 10000 : 0;
        result[p] = (bottom ? lower : upper) *
            (Math.max(-48, Math.min(48, (bands.fine[p] * fine + bands.coarse[p] * coarse) / 100)) + deep);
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

module.exports = { buildToneField, buildToneBands, buildGarmentRelief, combineToneBands, renderTone, hasToneEffect, isLower };
