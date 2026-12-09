const { insetConfidenceMask } = require("../../plugin/host/retouch/clothComposite.js");

const regionForClass = { 4: 1, 5: 5, 6: 2, 7: 3, 9: 4, 10: 4 };
const isLower = region => region === 2 || region === 5;

function sampleScores(values, edge, width, height, channels, planar, visit) {
    const plane = edge * edge;
    const sample = (p, c) => values[planar ? c * plane + p : p * channels + c];
    const xPositions = Float32Array.from({ length: width }, (_, x) =>
        Math.min(edge - 1, Math.max(0, (x + .5) * edge / width - .5)));
    const scores = new Float32Array(channels);
    for (let y = 0, p = 0; y < height; y++) {
        const v = Math.min(edge - 1, Math.max(0, (y + .5) * edge / height - .5));
        const row = Math.floor(v) * edge;
        const bottom = Math.min(row + edge, plane - edge);
        for (let x = 0; x < width; x++, p++) {
            const u = xPositions[x], x0 = Math.floor(u), x1 = Math.min(x0 + 1, edge - 1);
            for (let c = 0; c < channels; c++) {
                const top = sample(row + x0, c) + (sample(row + x1, c) - sample(row + x0, c)) * (u - x0);
                const lower = sample(bottom + x0, c) + (sample(bottom + x1, c) - sample(bottom + x0, c)) * (u - x0);
                scores[c] = top + (lower - top) * (v - Math.floor(v));
            }
            visit(scores, p);
        }
    }
}

function portraitEvidence(scores, width, height) {
    const edge = Math.sqrt(scores.length / 6);
    const body = new Float32Array(width * height);
    const clothes = new Float32Array(body.length);
    const skin = new Uint8Array(body.length);
    let anchors = 0;
    sampleScores(scores, edge, width, height, 6, false, (s, p) => {
        const strongestSkin = Math.max(s[2], s[3]);
        body[p] = s[4] - Math.max(s[1], strongestSkin, s[5]);
        clothes[p] = Math.min(body[p], s[4] - s[0]);
        if (strongestSkin > Math.max(s[0], s[1], s[4], s[5]) + 1.8) {
            skin[p] = 1;
            anchors++;
        }
    });
    return { body, clothes, skin, portrait: anchors >= Math.max(24, body.length * .002) };
}

function garmentEvidence(scores, width, height) {
    const edge = Math.sqrt(scores.length / 18);
    const regions = new Uint8Array(width * height);
    const margin = new Float32Array(regions.length);
    const protectedMargin = new Float32Array(regions.length);
    const accessoryMargin = new Float32Array(regions.length);
    const limbMargin = new Float32Array(regions.length);
    const lowerMargin = new Float32Array(regions.length);
    const lowerAgainstTop = new Float32Array(regions.length);
    sampleScores(scores, edge, width, height, 18, true, (s, p) => {
        let bestGarment = 4, other = -Infinity;
        for (let label = 0; label < s.length; label++) {
            if (!regionForClass[label]) other = Math.max(other, s[label]);
            else if (s[label] > s[bestGarment]) bestGarment = label;
        }
        regions[p] = regionForClass[bestGarment];
        margin[p] = s[bestGarment] - other;
        protectedMargin[p] = Math.max(s[2], s[11], s[12], s[13], s[14], s[15]) - s[bestGarment];
        limbMargin[p] = Math.max(s[14], s[15]) - s[bestGarment];
        accessoryMargin[p] = Math.max(s[1], s[3], s[8], s[16], s[17]) - s[bestGarment];
        const lower = Math.max(s[5], s[6]);
        lowerMargin[p] = lower - s[bestGarment];
        lowerAgainstTop[p] = lower - s[4];
    });
    return { regions, margin, protectedMargin, accessoryMargin, limbMargin, lowerMargin, lowerAgainstTop };
}

function colorBin(pixels, p) {
    const i = p * 4;
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2], sum = r + g + b;
    if (sum < 45 || r <= g || g <= b) return -1;
    const red = Math.min(31, Math.max(0, Math.round(96 * (r / sum - .24))));
    const blue = Math.min(31, Math.max(0, Math.round(96 * (b / sum - .10))));
    return blue * 32 + red;
}

function skinColors(pixels, person, garments) {
    const skin = new Uint32Array(1024), fabric = new Uint32Array(1024);
    let skinTotal = 0, fabricTotal = 0;
    for (let p = 0; p < person.skin.length; p++) {
        const bin = colorBin(pixels, p);
        if (bin < 0 || pixels[p * 4 + 3] !== 255) continue;
        if (person.skin[p]) {
            skin[bin]++;
            skinTotal++;
        } else if (person.clothes[p] > 1.7 && garments.margin[p] > 1.5) {
            fabric[bin]++;
            fabricTotal++;
        }
    }
    const reject = new Uint8Array(1024);
    if (skinTotal < 24) return reject;
    for (let y = 0, p = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++, p++) {
            let skinCount = 0, fabricCount = 0;
            for (let row = Math.max(0, y - 1); row <= Math.min(31, y + 1); row++) {
                for (let col = Math.max(0, x - 1); col <= Math.min(31, x + 1); col++) {
                    skinCount += skin[row * 32 + col];
                    fabricCount += fabric[row * 32 + col];
                }
            }
            if (skinCount > Math.max(12, skinTotal * .009) &&
                skinCount / skinTotal > 4 * (fabricCount + 5) / Math.max(fabricTotal, 1)) reject[p] = 1;
        }
    }
    return reject;
}

// A dark garment can be mistaken for background by the portrait model.
function connectFabric(mask, pending, regions, width, height) {
    const queue = new Int32Array(mask.length);
    let end = 0;
    function recover(p) {
        pending[p] = 2;
        mask[p] = 220;
        queue[end++] = p;
    }
    const sameGarment = (p, q) => regions[p] === regions[q] || (isLower(regions[p]) && isLower(regions[q]));
    const touchesFabric = (p, q) => mask[q] >= 220 && (sameGarment(p, q) || isLower(regions[p]) && regions[q] === 1);
    for (let p = 0; p < pending.length; p++) {
        if (pending[p] === 2) queue[end++] = p;
        if (pending[p] !== 3) continue;
        // A shirt may cover the connection between the two visible pant legs.
        const x = p % width;
        if ((x >= 3 && touchesFabric(p, p - 3)) || (x + 3 < width && touchesFabric(p, p + 3)) ||
            (p >= 3 * width && touchesFabric(p, p - 3 * width)) || touchesFabric(p, p + 3 * width)) recover(p);
    }
    function visit(p, q) {
        if ((pending[q] === 1 || pending[q] === 3) && sameGarment(p, q)) recover(q);
    }
    for (let i = 0; i < end; i++) {
        const p = queue[i], x = p % width;
        if (x) visit(p, p - 1);
        if (x < width - 1) visit(p, p + 1);
        if (p >= width) visit(p, p - width);
        if (p < (height - 1) * width) visit(p, p + width);
    }
}

function recoverFabricEdges(pixels, mask, pending, regions, width, height) {
    for (let y = 1; y < height - 1; y++) {
        for (let x = 1, p = y * width + 1; x < width - 1; x++, p++) {
            if (pending[p] !== 4) continue;
            const i = p * 4;
            let matches = 0;
            for (const step of [-1, 1, -width, width]) {
                const q = p + step;
                if (mask[q] < 220 || regions[q] !== regions[p]) continue;
                const j = q * 4;
                const red = pixels[i] - pixels[j], green = pixels[i + 1] - pixels[j + 1], blue = pixels[i + 2] - pixels[j + 2];
                if (Math.abs(green) <= 23 && Math.abs(red - green) <= 10 && Math.abs(blue - green) <= 10) matches++;
            }
            if (matches >= 2) mask[p] = 170;
        }
    }
}

function connectConfirmedClothing(pixels, mask, pending, regions, width, height) {
    const queue = new Int32Array(mask.length);
    let end = 0;
    for (let p = 0; p < mask.length; p++) {
        if (pending[p] === 2 && mask[p] >= 220 && regions[p] !== 4) queue[end++] = p;
    }
    function visit(p, q) {
        if (pending[q] !== 5 || regions[p] !== regions[q]) return;
        const i = p * 4, j = q * 4;
        const red = pixels[i] - pixels[j], green = pixels[i + 1] - pixels[j + 1], blue = pixels[i + 2] - pixels[j + 2];
        if (Math.abs(green) > 36 || Math.abs(red - green) > 14 || Math.abs(blue - green) > 14) return;
        pending[q] = 6;
        mask[q] = 225;
        queue[end++] = q;
    }
    for (let i = 0; i < end; i++) {
        const p = queue[i], x = p % width;
        if (x) visit(p, p - 1);
        if (x + 1 < width) visit(p, p + 1);
        if (p >= width) visit(p, p - width);
        if (p + width < mask.length) visit(p, p + width);
    }
}

function mergeLowerLabels(mask, regions, width, height) {
    const seen = new Uint8Array(mask.length);
    const group = new Int32Array(mask.length);
    const small = mask.length * .007;
    for (let start = 0; start < mask.length; start++) {
        if (seen[start] || !mask[start] || !isLower(regions[start])) continue;
        let end = 1, pants = 0, upper = 0;
        group[0] = start;
        seen[start] = 1;
        function visit(p) {
            if (!mask[p]) return;
            if (regions[p] === 1) upper++;
            if (seen[p] || !isLower(regions[p])) return;
            seen[p] = 1;
            group[end++] = p;
        }
        for (let i = 0; i < end; i++) {
            const p = group[i], x = p % width;
            pants += regions[p] === 2 ? 1 : 0;
            if (x) visit(p - 1);
            if (x < width - 1) visit(p + 1);
            if (p >= width) visit(p - width);
            if (p < (height - 1) * width) visit(p + width);
        }
        const label = end < small && upper > 8 && pants === 0 ? 1 : pants >= end * .15 ? 2 : 5;
        for (let i = 0; i < end; i++) regions[group[i]] = label;
    }
}

function resolveDressLabels(mask, garments, pixels, width) {
    const { regions, lowerMargin, lowerAgainstTop } = garments;
    let upper = 0, lower = 0;
    for (let p = 0; p < mask.length; p++) {
        if (mask[p] < 160) continue;
        if (regions[p] === 1 && lowerAgainstTop[p] < -1.5) upper++;
        if (isLower(regions[p]) && lowerAgainstTop[p] > 1.5) lower++;
    }
    const minimum = Math.max(24, mask.length * .01);
    if (Math.min(upper, lower) < minimum) return;

    // When the model also finds distinct top and bottom garments, its dress
    // class can straddle their boundary. Resolve these pixels from the lower
    // class score and contiguous fabric before the host insets the part masks.
    const queue = new Int32Array(mask.length);
    let end = 0;
    const belongsWithLower = p => mask[p] && regions[p] === 3 &&
        lowerAgainstTop[p] >= -.2 && lowerMargin[p] >= -3.9;
    for (let p = 0; p < mask.length; p++) {
        if (mask[p] >= 160 && isLower(regions[p]) && lowerAgainstTop[p] > 1.5) queue[end++] = p;
    }
    function visit(p, q) {
        if (!belongsWithLower(q)) return;
        const i = p * 4, j = q * 4;
        const green = pixels[i + 1] - pixels[j + 1];
        if (Math.abs(green) > 38 || Math.abs(pixels[i] - pixels[j] - green) > 15 ||
            Math.abs(pixels[i + 2] - pixels[j + 2] - green) > 15) return;
        regions[q] = regions[p];
        queue[end++] = q;
    }
    for (let i = 0; i < end; i++) {
        const p = queue[i], x = p % width;
        if (x) visit(p, p - 1);
        if (x + 1 < width) visit(p, p + 1);
        if (p >= width) visit(p, p - width);
        if (p + width < mask.length) visit(p, p + width);
    }

    // Stitching and pocket edges can interrupt a color match. A short run
    // bracketed by lower-garment pixels on the same scan line stays with them.
    const maxGap = Math.max(2, Math.round(Math.max(width, mask.length / width) * .024));
    const ambiguousLower = p => mask[p] && regions[p] === 3 &&
        lowerAgainstTop[p] >= -.85 && lowerMargin[p] >= -3.9;
    for (let row = 0; row < mask.length; row += width) {
        for (let x = 1; x < width - 1; x++) {
            const start = row + x;
            if (!ambiguousLower(start) || !mask[start - 1] || !isLower(regions[start - 1])) continue;
            while (x < width && ambiguousLower(row + x)) x++;
            const end = row + x;
            if (x === width || end - start > maxGap || !mask[end] || !isLower(regions[end])) continue;
            regions.fill(regions[start - 1], start, end);
        }
    }
}

function buildClothingScope({ pixels, width, height }, limit, atr, selfie, hasManualLimit = false) {
    const person = portraitEvidence(selfie, width, height);
    if (!person.portrait && !hasManualLimit) return null;
    const garments = garmentEvidence(atr, width, height);
    const regions = garments.regions;
    const mask = new Uint8Array(regions.length);
    const pending = new Uint8Array(regions.length);
    const reject = person.portrait && skinColors(pixels, person, garments);
    for (let p = 0; p < mask.length; p++) {
        if (!limit[p] || pixels[p * 4 + 3] !== 255) continue;
        const region = regions[p], margin = garments.margin[p];
        if (!person.portrait) {
            mask[p] = Math.min(255, Math.max(0, Math.round((margin - 1.5) * 170)));
            continue;
        }
        const body = person.body[p], clothing = person.clothes[p];
        const uncertainLimb = garments.limbMargin[p] > -.75 && margin < 2.8 && clothing < 3.9;
        if (person.skin[p] || uncertainLimb || (body < .25 && clothing > -1.5) || garments.accessoryMargin[p] > 1.6 ||
            (garments.protectedMargin[p] > 1.8 && clothing < 2.4) || reject[colorBin(pixels, p)]) continue;
        const i = p * 4;
        const dark = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) < 78;
        if (region === 4) {
            if (margin > 2.2) mask[p] = 255;
        } else if (clothing > .45 && margin > -2.8) {
            mask[p] = Math.round(Math.min(1, (clothing - .45) / 1.45) * 255);
            if (mask[p] >= 160) pending[p] = 2;
        } else if (clothing > 2.5 && garments.accessoryMargin[p] < .35 &&
            (garments.protectedMargin[p] < .7 || garments.protectedMargin[p] < 4.2 && pixels[i + 1] > 180)) {
            // The portrait model still sees clothing when the other model loses a
            // pale panel to background or mistakes a bright reflection for skin.
            pending[p] = 5;
        } else if (dark && margin > 2.3) {
            pending[p] = 3;
        } else if (dark && garments.lowerMargin[p] > -2.6 && margin > -.4) {
            if (!isLower(region)) regions[p] = 2;
            pending[p] = 1;
        } else if (body > 1.25 && clothing > -.65 && margin > 1.5 &&
            garments.protectedMargin[p] < -.7 && garments.accessoryMargin[p] < -.7) {
            // A local dip in clothing confidence near an overlap can be repaired
            // using adjacent, high-confidence pixels of the same material.
            pending[p] = 4;
        }
    }
    if (person.portrait) {
        connectFabric(mask, pending, regions, width, height);
        recoverFabricEdges(pixels, mask, pending, regions, width, height);
        connectConfirmedClothing(pixels, mask, pending, regions, width, height);
        resolveDressLabels(mask, garments, pixels, width);
        mergeLowerLabels(mask, regions, width, height);
    }
    for (let p = 0; p < mask.length; p++) {
        if (mask[p]) mask[p] = Math.min(mask[p], limit[p]);
        else regions[p] = 0;
    }
    const inset = person.portrait ? mask : insetConfidenceMask(mask, regions, width, height);
    return inset.some(Boolean) ? { mask: inset, regions } : null;
}

function keepConfirmedUpperComponent(mask, width) {
    const queue = new Int32Array(mask.length);
    let largest = new Int32Array(0);
    let mostConfirmed = 0;
    for (let start = 0; start < mask.length; start++) {
        if (!mask[start]) continue;
        let end = 1;
        let confirmed = Number(mask[start] === 255);
        queue[0] = start;
        mask[start] = 0;
        for (let i = 0; i < end; i++) {
            const p = queue[i], x = p % width;
            for (const next of [x ? p - 1 : -1, x + 1 < width ? p + 1 : -1, p - width, p + width]) {
                if (!mask[next]) continue;
                confirmed += Number(mask[next] === 255);
                mask[next] = 0;
                queue[end++] = next;
            }
        }
        if (confirmed > mostConfirmed) {
            mostConfirmed = confirmed;
            largest = queue.slice(0, end);
        }
    }
    if (mostConfirmed >= 32) for (const p of largest) mask[p] = 255;
    return mask;
}

function buildUpperGarmentSample({ pixels, width, height }, atr, selfie) {
    const upper = 4, skirt = 5, pants = 6, dress = 7;
    const mask = new Uint8Array(width * height);
    const lowerRows = new Uint32Array(height);
    const person = portraitEvidence(selfie, width, height);
    sampleScores(atr, Math.sqrt(atr.length / 18), width, height, 18, true, (scores, p) => {
        if (pixels[p * 4 + 3] < 240 || person.skin[p] || person.body[p] < -1.5 ||
            (person.portrait && person.clothes[p] < .35)) return;
        let best = 0, runnerUp = -Infinity;
        for (let label = 1; label < scores.length; label++) {
            if (scores[label] > scores[best]) {
                runnerUp = scores[best];
                best = label;
            } else runnerUp = Math.max(runnerUp, scores[label]);
        }
        const confident = scores[best] - runnerUp >= 1.5;
        if (confident && best === upper) mask[p] = 255;
        if (!person.portrait) return;
        if (confident && (best === skirt || best === pants)) lowerRows[Math.floor(p / width)]++;
        if (mask[p] === 0 && (best === upper || best === dress) && person.clothes[p] > 1.5 &&
            scores[upper] > Math.max(scores[skirt], scores[pants]) + .5) {
            mask[p] = 1;
        }
    });
    const firstUpper = mask.indexOf(255);
    if (firstUpper < 0) return mask.fill(0);
    const lowerRowWidth = Math.max(4, Math.ceil(width * .04));
    const waist = lowerRows.findIndex((count, y) => y > Math.floor(firstUpper / width) &&
        count >= lowerRowWidth && lowerRows[y + 1] >= lowerRowWidth && lowerRows[y + 2] >= lowerRowWidth);
    // On a tucked or long T-shirt the parser may call part of the torso a dress.
    // Use that region only above a confirmed separate lower garment and connected to a confirmed upper garment.
    const end = waist < 0 ? 0 : width * (waist + 1);
    for (let p = end; p < mask.length; p++) if (mask[p] === 1) mask[p] = 0;
    keepConfirmedUpperComponent(mask, width);
    // Take samples inside the garment so antialiasing at skin and clothing boundaries cannot affect the swatch.
    return insetConfidenceMask(mask, mask, width, height).map(value => value ? 255 : 0);
}

function buildEdgeGarmentEvidence({ pixels, width, height }, atr, selfie) {
    const person = portraitEvidence(selfie, width, height);
    const { regions, margin, protectedMargin, accessoryMargin } = garmentEvidence(atr, width, height);
    return regions.map((region, p) => {
        const reliable = margin[p] >= 1.5 || (person.portrait && person.clothes[p] >= 2.5 &&
            margin[p] >= 0 && protectedMargin[p] <= 0 && accessoryMargin[p] <= 0);
        return region !== 4 && pixels[p * 4 + 3] >= 245 && reliable && !person.skin[p] &&
            person.body[p] > -1 && (!person.portrait || person.clothes[p] >= 1.25) ? region : 0;
    });
}

module.exports = { buildClothingScope, buildUpperGarmentSample, buildEdgeGarmentEvidence };
