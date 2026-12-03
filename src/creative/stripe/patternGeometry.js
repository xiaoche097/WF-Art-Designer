import { analyzeStripes } from "./stripeAnalysis.js";
import { stripePeriodOf } from "./patternSpec.js";

const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const wrap = (value, period) => ((value % period) + period) % period;
const light = (r, g, b) => .2126 * r + .7152 * g + .0722 * b;
const rgb = hex => [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16));
const hex = values => "#" + values.map(value => Math.round(value).toString(16).padStart(2, "0")).join("");

function sampleBounds(frame, roi) {
    const left = Math.max(0, Math.floor(roi.x * frame.width));
    const top = Math.max(0, Math.floor(roi.y * frame.height));
    return { left, top, right: Math.min(frame.width, Math.ceil((roi.x + roi.width) * frame.width)),
        bottom: Math.min(frame.height, Math.ceil((roi.y + roi.height) * frame.height)) };
}

function dotComponents(classes, width, height, type, mask) {
    const seen = new Uint8Array(classes.length);
    const queue = new Uint32Array(classes.length);
    const centers = [];
    for (let p = 0; p < classes.length; p++) {
        if (seen[p] || classes[p] !== type) continue;
        let end = 1, sumX = 0, sumY = 0, left = width, right = 0, top = height, bottom = 0;
        let clipped = false;
        queue[0] = p;
        seen[p] = 1;
        for (let q = 0; q < end; q++) {
            const index = queue[q], x = index % width, y = Math.floor(index / width);
            sumX += x; sumY += y;
            left = Math.min(left, x); right = Math.max(right, x);
            top = Math.min(top, y); bottom = Math.max(bottom, y);
            for (const adjacent of [x > 0 ? index - 1 : -1, x < width - 1 ? index + 1 : -1, index - width, index + width]) {
                if (mask && adjacent >= 0 && adjacent < seen.length && mask[adjacent] < 240) clipped = true;
                if (adjacent >= 0 && adjacent < seen.length && !seen[adjacent] && classes[adjacent] === type) {
                    seen[adjacent] = 1;
                    queue[end++] = adjacent;
                }
            }
        }
        if (clipped || left === 0 || right === width - 1 || top === 0 || bottom === height - 1 || end < 5) continue;
        const w = right - left + 1, h = bottom - top + 1;
        if (Math.min(w, h) / Math.max(w, h) < .65 || end / (w * h) < .52 || end / (w * h) > .94) continue;
        centers.push({ x: sumX / end, y: sumY / end, diameter: Math.sqrt(end * 4 / Math.PI) });
        if (centers.length > 2500) return [];
    }
    const diameter = median(centers.map(point => point.diameter));
    return centers.filter(point => Math.abs(point.diameter - diameter) <= Math.max(1, diameter * .19));
}

function dotLattice(centers, diameter) {
    const points = centers.slice(0, 350);
    const neighbors = points.flatMap((a, i) => points.slice(i + 1).map(b => {
        const dx = b.x - a.x, dy = b.y - a.y;
        return { dx, dy, length: Math.hypot(dx, dy) };
    })).filter(pair => pair.length > diameter);
    neighbors.sort((a, b) => a.length - b.length);
    const nearest = neighbors.slice(0, Math.max(6, Math.floor(points.length / 2)));
    const estimate = Math.atan2(nearest.reduce((sum, p) => sum + Math.sin(4 * Math.atan2(p.dy, p.dx)), 0),
        nearest.reduce((sum, p) => sum + Math.cos(4 * Math.atan2(p.dy, p.dx)), 0)) / 4;
    let best;
    for (const angle of [0, estimate, estimate + Math.PI / 2]) {
        const cos = Math.cos(angle), sin = Math.sin(angle);
        const projected = neighbors.map(({ dx, dy }) => [Math.abs(dx * cos + dy * sin), Math.abs(dy * cos - dx * sin)]);
        const near = (samples, distance) => samples.filter(value => Math.abs(value - distance) <= Math.max(1, distance * .12));
        const pitch = values => {
            const sorted = values.sort((a, b) => a - b);
            const index = sorted.findIndex((value, i) => sorted[i + 2] - value <= Math.max(1, value * .12));
            return index < 0 ? null : median(near(sorted, sorted[index]));
        };
        const spacingX = pitch(projected.filter(([x, y]) => x > diameter && y < Math.max(1.1, x * .09)).map(([x]) => x));
        if (!spacingX) continue;
        const straight = projected.filter(([x, y]) => y > diameter * .65 && x < Math.max(1.1, y * .09)).map(([, y]) => y);
        const shifted = projected.filter(([x, y]) => y > diameter * .65 && Math.abs(x - spacingX / 2) < Math.max(1.2, spacingX * .08)).map(([, y]) => y);
        const vertical = pitch(straight), offset = pitch(shifted);
        const stagger = !!offset && (!vertical || Math.abs(vertical - 2 * offset) <= Math.max(2, vertical * .12));
        const spacingY = stagger ? offset : vertical;
        if (!spacingY || spacingY < diameter * .65) continue;
        const score = near(stagger ? shifted : straight, spacingY).length + projected.filter(([x, y]) => Math.abs(x - spacingX) <= 1 && y <= 1).length;
        if (!best || score > best.score) best = { spacingX, spacingY, stagger, angle: angle * 180 / Math.PI, score };
    }
    return best;
}

export function analyzeDots(frame, roi) {
    const { left, top, right, bottom } = sampleBounds(frame, roi);
    const width = right - left, height = bottom - top;
    if (Math.min(width, height) < 20) return { reason: "请框入至少两行、两列完整波点" };
    const pixels = new Int32Array(width * height).fill(-1);
    const levels = new Uint8Array(pixels.length);
    const counts = new Uint32Array(256);
    for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
        const i = ((top + y) * frame.width + left + x) * 4;
        if (frame.data[i + 3] < 230) continue;
        pixels[p] = i;
        const value = Math.round(light(...frame.data.subarray(i, i + 3)));
        levels[p] = value;
        counts[value]++;
    }
    const total = counts.reduce((sum, value) => sum + value, 0);
    const sum = counts.reduce((value, count, level) => value + level * count, 0);
    let below = 0, totalBelow = 0, threshold = 0, variance = 0;
    for (let i = 0; i < counts.length - 1; i++) {
        below += counts[i]; totalBelow += counts[i] * i;
        if (!below || below === total) continue;
        const separation = totalBelow / below - (sum - totalBelow) / (total - below);
        const score = below * (total - below) * separation ** 2;
        if (score > variance) { threshold = i; variance = score; }
    }
    const classes = levels.map((level, p) => pixels[p] < 0 ? 0 : level <= threshold ? 1 : 2);
    const byClass = [[], dotComponents(classes, width, height, 1), dotComponents(classes, width, height, 2)];
    const group = byClass[1].length > byClass[2].length ? 1 : 2;
    const centers = byClass[group];
    const diameter = median(centers.map(point => point.diameter));
    const lattice = centers.length >= 5 && dotLattice(centers, diameter);
    if (!lattice) return { reason: "未能可靠测量波点直径和间距，请框住平整且明暗均匀的重复图案" };
    const palette = [null, [0, 0, 0], [0, 0, 0]], count = [0, 0, 0];
    for (let p = 0; p < pixels.length; p++) {
        const k = classes[p], i = pixels[p];
        if (!k) continue;
        count[k]++;
        for (let c = 0; c < 3; c++) palette[k][c] += frame.data[i + c];
    }
    const color = k => hex(palette[k].map(value => value / count[k]));
    const point = centers[Math.floor(centers.length / 2)];
    return { ...lattice, diameter, foreground: color(group), background: color(3 - group),
        anchor: { x: point.x + left, y: point.y + top } };
}

export function measurePattern(frame, roi, type, options) {
    return type === "dot" ? analyzeDots(frame, roi) : analyzeStripes(frame, roi, options);
}

export function verifyPattern(frame, roi, spec) {
    const measured = measurePattern(frame, roi, spec.type);
    const near = (found, target) => Math.abs(found - target) <= Math.max(1, target * .05);
    const similarColor = (found, target) => rgb(found).every((value, c) => Math.abs(value - rgb(target)[c]) <= 24);
    if (measured.reason) return { measured, ok: false };
    if (spec.type === "dot") {
        const ok = near(measured.diameter, spec.diameter) && measured.stagger === spec.stagger &&
            similarColor(measured.foreground, spec.foreground) && similarColor(measured.background, spec.background) &&
            ((near(measured.spacingX, spec.spacingX) && near(measured.spacingY, spec.spacingY)) ||
                (near(measured.spacingY, spec.spacingX) && near(measured.spacingX, spec.spacingY)));
        return { measured, ok };
    }
    const actual = measured.bands, wanted = spec.bands;
    const ok = near(stripePeriodOf(actual), spec.period) && actual.length === wanted.length &&
        actual.some((_, offset) => [1, -1].some(direction => wanted.every((band, index) => {
            const match = actual[wrap(offset + index * direction, actual.length)];
            return near(match.width, band.width) && similarColor(match.color, band.color);
        })));
    return { measured, ok };
}

export function patternSampler(spec, layout, roi, width, height) {
    const theta = (layout.angle + (spec.type === "stripe" ? -90 : 0)) * Math.PI / 180;
    const cx = (roi.x + roi.width / 2) * width, cy = (roi.y + roi.height / 2) * height;
    const anchor = spec.type === "dot" && layout.anchor ? layout.anchor : { x: cx, y: cy };
    const indices = spec.type === "stripe" ? spec.bands.map(band => ({ ...band, rgb: rgb(band.color) })) : [];
    const foreground = spec.type === "dot" ? rgb(spec.foreground) : null;
    const background = spec.type === "dot" ? rgb(spec.background) : null;
    const bends = layout.field?.filter(tile => tile.coherence >= .65).map(tile =>
        Math.sin(2 * (tile.angle - layout.angle) * Math.PI / 180) / 2) || [];
    const bend = bends.length >= 5 ? (bends.at(-1) - bends[0]) * .55 : 0;
    const half = Math.max(1, roi.width * width * .45);
    const edgeWidth = (Math.abs(Math.cos(theta)) + Math.abs(Math.sin(theta))) / 2;
    return (x, y) => {
        const dx = x - anchor.x, dy = y - anchor.y;
        const tangent = -dx * Math.sin(theta) + dy * Math.cos(theta);
        const excess = Math.max(0, Math.abs(tangent) - half);
        const u = dx * Math.cos(theta) + dy * Math.sin(theta) - bend * excess ** 2 / (half + excess);
        if (spec.type === "stripe") {
            let phase = wrap(u, spec.period);
            for (let b = 0; b < indices.length; b++) {
                const band = indices[b];
                if (phase < band.width) {
                    const right = band.width - phase;
                    const distance = Math.min(phase, right);
                    if (distance >= edgeWidth) return band.rgb;
                    const neighbor = indices[wrap(b + (phase < right ? -1 : 1), indices.length)].rgb;
                    const mix = .5 * (1 - distance / edgeWidth);
                    return band.rgb.map((value, c) => value + (neighbor[c] - value) * mix);
                }
                phase -= band.width;
            }
            return indices.at(-1).rgb;
        }
        const row = Math.round(tangent / spec.spacingY);
        const colShift = spec.stagger && row % 2 ? spec.spacingX / 2 : 0;
        const du = wrap(u - colShift + spec.spacingX / 2, spec.spacingX) - spec.spacingX / 2;
        return Math.hypot(du, tangent - row * spec.spacingY) <= spec.diameter / 2 ? foreground : background;
    };
}

function originalDotCoverage(frame, mask, measured, diameter) {
    const { width, height, data } = frame;
    const background = rgb(measured.background), foreground = rgb(measured.foreground);
    const axis = foreground.map((value, c) => value - background[c]);
    const threshold = axis.reduce((sum, value) => sum + value * value / 2, 0);
    const classes = new Uint8Array(mask.length);
    for (let p = 0, i = 0; p < mask.length; p++, i += 4) {
        if (mask[p] < 240 || data[i + 3] < 240) continue;
        const score = axis[0] * (data[i] - background[0]) + axis[1] * (data[i + 1] - background[1]) +
            axis[2] * (data[i + 2] - background[2]);
        if (score >= threshold) classes[p] = 1;
    }
    const centers = dotComponents(classes, width, height, 1, mask)
        .filter(dot => Math.abs(dot.diameter - measured.diameter) <= Math.max(2, measured.diameter * .28));
    if (centers.length < 5) throw Error("衣片中的完整波点不足，请扩大选区或选择边界清晰的衣片");
    const gap = diameter + 2;
    for (let i = 0; i < centers.length; i++) for (let j = 0; j < i; j++) {
        const dx = centers[i].x - centers[j].x, dy = centers[i].y - centers[j].y;
        if (Math.abs(dx) < gap && Math.abs(dy) < gap && dx * dx + dy * dy < gap * gap) {
            throw Error("放大后部分波点边缘会重叠，请减小直径以保留原间距");
        }
    }
    const coverage = new Float32Array(mask.length).fill(-1);
    const radius = diameter / 2;
    for (const dot of centers) {
        const reach = Math.max(radius, dot.diameter / 2 + 1.5);
        for (let y = Math.max(0, Math.floor(dot.y - reach)); y <= Math.min(height - 1, Math.ceil(dot.y + reach)); y++) {
            for (let x = Math.max(0, Math.floor(dot.x - reach)); x <= Math.min(width - 1, Math.ceil(dot.x + reach)); x++) {
                const distance = Math.hypot(x - dot.x, y - dot.y);
                if (distance > reach) continue;
                const p = y * width + x;
                coverage[p] = Math.max(coverage[p], Math.min(1, Math.max(0, radius + .5 - distance)));
            }
        }
    }
    return { coverage, count: centers.length };
}

export function renderPattern(frame, mask, roi, spec, layout, original) {
    const { width, height, data } = frame;
    const sample = patternSampler(spec, layout, roi, width, height);
    const result = new Uint8ClampedArray(data);
    const colors = original?.bands?.map(band => rgb(band.color)) ??
        (original?.foreground ? [rgb(original.foreground), rgb(original.background)] : []);
    const tones = colors.map(color => light(...color));
    const resizedDots = spec.keepCenters ? originalDotCoverage(frame, mask, original, spec.diameter) : null;
    const originalColor = i => {
        let closest = 0, least = Infinity;
        for (let c = 0; c < colors.length; c++) {
            const dr = data[i] - colors[c][0], dg = data[i + 1] - colors[c][1], db = data[i + 2] - colors[c][2];
            const score = .26 * (dr + dg + db) ** 2 + (dr - dg) ** 2 + (db - dg) ** 2;
            if (score < least) { least = score; closest = c; }
        }
        return closest;
    };
    const classes = tones.length ? new Uint8Array(mask.length) : null;
    const field = new Float32Array(mask.length);
    const weighted = new Float32Array(mask.length);
    const window = Math.max(3, Math.min(36, Math.round((spec.period ?? spec.spacingX) / 2)));
    const box = sampleBounds(frame, roi);
    let baselineSum = 0, baselineCount = 0;
    if (!tones.length) {
        for (let y = box.top; y < box.bottom; y++) for (let x = box.left; x < box.right; x++) {
            const p = y * width + x, i = p * 4;
            if (!mask[p]) continue;
            baselineSum += light(data[i], data[i + 1], data[i + 2]) * mask[p];
            baselineCount += mask[p];
        }
        if (!baselineCount) throw Error("图一测量框需要与衣片选区重叠");
    }
    const fallback = baselineCount ? baselineSum / baselineCount : 0;
    for (let p = 0; p < field.length; p++) {
        if (!mask[p]) continue;
        const i = p * 4, value = light(data[i], data[i + 1], data[i + 2]);
        if (classes) classes[p] = originalColor(i);
        field[p] = value - (classes ? tones[classes[p]] : fallback);
        weighted[p] = field[p] * mask[p] / 255;
    }
    const integral = (values, alpha = false) => {
        const stride = width + 1, table = new Float64Array(stride * (height + 1));
        for (let y = 0, p = 0; y < height; y++) {
            let row = 0;
            for (let x = 0; x < width; x++, p++) {
                row += alpha ? values[p] / 255 : values[p];
                table[(y + 1) * stride + x + 1] = row + table[y * stride + x + 1];
            }
        }
        return table;
    };
    const colorSum = integral(weighted), area = integral(mask, true);
    const foreground = resizedDots && rgb(spec.foreground);
    const background = resizedDots && rgb(spec.background);
    const rectSum = (table, x0, y0, x1, y1) =>
        table[y1 * (width + 1) + x1] - table[y0 * (width + 1) + x1] -
        table[y1 * (width + 1) + x0] + table[y0 * (width + 1) + x0];
    for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
        if (!mask[p] || resizedDots && resizedDots.coverage[p] < 0) continue;
        const i = p * 4;
        const x0 = Math.max(0, x - window), y0 = Math.max(0, y - window);
        const x1 = Math.min(width, x + window + 1), y1 = Math.min(height, y + window + 1);
        const average = rectSum(colorSum, x0, y0, x1, y1) / Math.max(.01, rectSum(area, x0, y0, x1, y1));
        const atOldEdge = classes && (x > 0 && mask[p - 1] && classes[p] !== classes[p - 1] ||
            x + 1 < width && mask[p + 1] && classes[p] !== classes[p + 1] ||
            y > 0 && mask[p - width] && classes[p] !== classes[p - width] ||
            y + 1 < height && mask[p + width] && classes[p] !== classes[p + width]);
        const detail = classes && !atOldEdge ? Math.max(-15, Math.min(15, field[p] - average)) * .60 : 0;
        const shade = Math.max(-72, Math.min(72, average * (tones.length ? .92 : .45) + detail));
        const color = resizedDots ? background : sample(x + .5, y + .5);
        const amount = resizedDots ? resizedDots.coverage[p] : 0;
        for (let c = 0; c < 3; c++) {
            result[i + c] = color[c] + shade + (resizedDots ? (foreground[c] - background[c]) * amount : 0);
        }
    }
    return { width, height, data: result, resizedDots: resizedDots?.count };
}

export function blendPattern(frame, candidate, mask) {
    const data = new Uint8ClampedArray(frame.data);
    for (let p = 0; p < mask.length; p++) {
        if (!mask[p]) continue;
        const i = p * 4;
        const weight = mask[p] * candidate.data[i + 3] / 65025;
        for (let c = 0; c < 3; c++) data[i + c] = data[i + c] * (1 - weight) + candidate.data[i + c] * weight;
    }
    return { data, width: frame.width, height: frame.height };
}
