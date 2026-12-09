const colorDistance = (a, p, b, q) => Math.max(
    Math.abs(a[p] - b[q]), Math.abs(a[p + 1] - b[q + 1]), Math.abs(a[p + 2] - b[q + 2])
);
const lightness = (rgba, p) => {
    const i = p * 4;
    return .30 * rgba[i] + .59 * rgba[i + 1] + .11 * rgba[i + 2];
};

function brightNeutral(rgba, p) {
    const i = p * 4;
    return rgba[i + 3] >= 245 && lightness(rgba, p) >= 180 &&
        Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) - Math.min(rgba[i], rgba[i + 1], rgba[i + 2]) <= 38;
}

function scanWhiteFringe({ original, composite, mask, selection, width, height }, classes, reach, output, add) {
    const review = new Uint8Array(mask.length);
    const samples = new Map();
    const position = (x, y) => x >= 0 && x < width && y >= 0 && y < height ? y * width + x : -1;
    const cardinal = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const neighbors = [...cardinal, [1, 1], [1, -1], [-1, 1], [-1, -1]];
    for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
        const p = y * width + x;
        if (mask[p] < 128 || cardinal.every(([dx, dy]) => mask[p + dx + dy * width] >= 128)) continue;
        // Follow the local mask normal on curved and diagonal silhouettes.
        const nw = mask[p - width - 1], ne = mask[p - width + 1];
        const sw = mask[p + width - 1], se = mask[p + width + 1];
        const gx = nw + sw - ne - se + 2 * (mask[p - 1] - mask[p + 1]);
        const gy = nw + ne - sw - se + 2 * (mask[p - width] - mask[p + width]);
        const hasDiagonal = Math.min(Math.abs(gx), Math.abs(gy)) > .4 * Math.max(Math.abs(gx), Math.abs(gy));
        const directions = hasDiagonal ? [[Math.sign(gx), Math.sign(gy)], ...cardinal] : cardinal;
        for (const [dx, dy] of directions) {
            if (gx * dx + gy * dy < .5 * Math.max(Math.abs(gx), Math.abs(gy))) continue;
            const near = position(x + dx, y + dy);
            if (mask[near] >= 128) continue;
            const inside = position(x - 3 * dx, y - 3 * dy);
            const support = position(x - 5 * dx, y - 5 * dy);
            if (inside < 0 || mask[inside] < 230) continue;
            const fabricClass = classes[inside] || (mask[support] >= 230 ? classes[support] : 0);
            const innerLight = lightness(composite, inside);
            for (let offset = -2; offset <= reach; offset++) {
                if (offset > 0 && offset * offset * (dx * dx + dy * dy) > reach * reach) break;
                const px = x + offset * dx, py = y + offset * dy;
                const q = position(px, py);
                if (q < 0 || output[q] > mask[q] || (selection && selection[q] < 128) || !brightNeutral(composite, q)) continue;
                const luma = lightness(composite, q);
                if (luma - innerLight < 6) continue;
                if (mask[q] < 128 && colorDistance(original, q * 4, composite, q * 4) <= 8 &&
                    neighbors.filter(([ax, ay]) => {
                        const neighbor = position(px + ax, py + ay);
                        return neighbor >= 0 && mask[neighbor] < 128 &&
                            colorDistance(original, q * 4, original, neighbor * 4) <= 8;
                    }).length >= 4) continue;
                let bandWidth = 1;
                for (const sign of [-1, 1]) for (let step = 1; step <= 4; step++) {
                    const neighbor = position(px + sign * step * dx, py + sign * step * dy);
                    if (neighbor < 0 || !brightNeutral(composite, neighbor) ||
                        lightness(composite, neighbor) < luma - 5) break;
                    bandWidth++;
                }
                if (bandWidth > 4) continue;
                // A narrow ridge must continue alongside the mask, rather than being a single bright pixel.
                const followsEdge = sign => [-1, 0, 1].some(step => {
                    const neighbor = position(px - sign * dy + step * dx, py + sign * dx + step * dy);
                    return neighbor >= 0 && brightNeutral(composite, neighbor) &&
                        Math.abs(lightness(composite, neighbor) - luma) <= 11;
                });
                if (!followsEdge(1) || !followsEdge(-1)) continue;
                let outside = -1;
                for (let step = Math.max(1, offset + 1); step <= Math.max(4, offset + 4); step++) {
                    const a = position(x + step * dx, y + step * dy);
                    const b = position(x + (step + 1) * dx, y + (step + 1) * dy);
                    if (a >= 0 && b >= 0 && mask[a] < 128 && mask[b] < 128 &&
                        luma - Math.max(lightness(composite, a), lightness(composite, b)) >= 13) {
                        outside = a;
                        break;
                    }
                }
                if (outside < 0) continue;
                review[q] = 1;
                const fromFabric = colorDistance(original, q * 4, original, inside * 4);
                const fromOutside = colorDistance(original, q * 4, original, outside * 4);
                if (mask[q] >= 128 && original[q * 4 + 3] >= 245 && composite[inside * 4 + 3] >= 245 &&
                    fromFabric <= 32 && fromOutside >= fromFabric + 12 &&
                    lightness(original, q) - lightness(original, inside) <= 12 &&
                    (!classes[q] || !fabricClass || classes[q] === fabricClass)) {
                    const previous = samples.get(q);
                    if (previous === undefined || lightness(composite, previous) > innerLight) samples.set(q, inside);
                }
                if ((dx && dy) || !fabricClass || mask[q] >= 230 || original[q * 4 + 3] < 245 ||
                    (classes[q] && classes[q] !== fabricClass)) continue;
                if (fromFabric > 15 || fromOutside < fromFabric + 20) continue;
                // An external ridge may only extend a continuous run of confirmed material.
                let connected = true;
                for (let step = 0; step < offset; step++) {
                    const previous = position(x + step * dx, y + step * dy);
                    if (output[previous] === mask[previous] && mask[previous] < 128) connected = false;
                }
                if (connected) add(q, 255);
            }
        }
    }
    let reviewCount = 0;
    for (let p = 0; p < review.length; p++) {
        if (!review[p]) continue;
        if (output[p] > mask[p]) samples.delete(p);
        if (output[p] > mask[p] || samples.has(p)) review[p] = 0;
        if (review[p]) reviewCount++;
    }
    return { review, reviewCount, samples };
}

function detectPush({ original, composite, mask, selection, width, height }, evidence, sw, sh, reach) {
    const size = width * height;
    if (original.length !== size * 4 || composite.length !== size * 4 || mask.length !== size ||
        (selection && selection.length !== size) || evidence.length !== sw * sh ||
        !Number.isInteger(reach) || reach < 1 || reach > 16) throw Error("推边数据尺寸或范围无效");
    const output = mask.slice();
    const classes = new Uint8Array(size);
    const seen = new Uint8Array(size);
    const xs = Uint32Array.from({ length: width }, (_, x) => Math.floor((x + .5) * sw / width));
    for (let y = 0, p = 0; y < height; y++) {
        const row = Math.floor((y + .5) * sh / height) * sw;
        for (let x = 0; x < width; x++, p++) classes[p] = evidence[row + xs[x]];
    }
    let count = 0;
    const bounds = { left: width, top: height, right: 0, bottom: 0 };
    function add(p, value) {
        if (output[p] === mask[p]) count++;
        output[p] = Math.max(output[p], value);
        const x = p % width, y = Math.floor(p / width);
        bounds.left = Math.min(bounds.left, x);
        bounds.top = Math.min(bounds.top, y);
        bounds.right = Math.max(bounds.right, x + 1);
        bounds.bottom = Math.max(bounds.bottom, y + 1);
    }
    // Every new pixel must be reachable from recolored fabric, within the original material.
    const queue = new Int32Array(size);
    const anchors = new Int32Array(size);
    let end = 0;
    for (let p = 0; p < size; p++) {
        if (mask[p] < 230 || !classes[p] || original[p * 4 + 3] < 245 ||
            colorDistance(original, p * 4, composite, p * 4) < 12) continue;
        const x = p % width;
        if (!(x > 0 && mask[p - 1] < 230 || x + 1 < width && mask[p + 1] < 230 ||
            p >= width && mask[p - width] < 230 || p + width < size && mask[p + width] < 230)) continue;
        queue[end] = p;
        anchors[end++] = p;
        seen[p] = 1;
    }
    for (let head = 0; head < end; head++) {
        const p = queue[head], anchor = anchors[head], distance = seen[p], x = p % width;
        if (distance > reach) continue;
        for (const q of [x ? p - 1 : -1, x + 1 < width ? p + 1 : -1, p - width, p + width]) {
            if (q < 0 || q >= size || seen[q] || mask[q] >= 230 || classes[q] !== classes[anchor] ||
                (selection && selection[q] < 128) || original[q * 4 + 3] < 245 ||
                colorDistance(original, q * 4, composite, q * 4) > 14 ||
                colorDistance(original, q * 4, original, anchor * 4) > 26 ||
                colorDistance(original, q * 4, original, p * 4) > 18) continue;
            seen[q] = distance + 1;
            queue[end] = q;
            anchors[end++] = anchor;
            add(q, distance === reach ? 235 : 255);
        }
    }
    const fringe = scanWhiteFringe({ original, composite, mask, selection, width, height }, classes, reach, output, add);
    return { output, count, bounds: count ? bounds : null, ...fringe };
}

module.exports = { detectPush };
