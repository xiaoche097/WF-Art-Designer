export const A_PLUS = Object.freeze({
    pc: { title: "A+裁图-PC", width: 1464, height: 600, suffix: "PC" },
    sj: { title: "A+裁图-SJ", width: 600, height: 450, suffix: "SJ" },
});

/** 单张裁切框的纯白/纯背景占比，用来剔掉「整张都是空白」的空图 */
export function cropBlankRatio(frame, crop, sourceWidth, sourceHeight, bgColor = [255, 255, 255], tolerance = 12) {
    const sx = frame.width / sourceWidth;
    const sy = frame.height / sourceHeight;
    const x0 = Math.max(0, Math.floor(crop.x * sx));
    const y0 = Math.max(0, Math.floor(crop.y * sy));
    const x1 = Math.min(frame.width, Math.ceil((crop.x + crop.width) * sx));
    const y1 = Math.min(frame.height, Math.ceil((crop.y + crop.height) * sy));
    if (x1 <= x0 || y1 <= y0) return 0;
    let blank = 0;
    let total = 0;
    for (let y = y0; y < y1; y += 2) {
        for (let x = x0; x < x1; x += 2) {
            total += 1;
            const offset = (y * frame.width + x) * 4;
            const alpha = frame.data[offset + 3] / 255;
            let isBlank = true;
            for (let c = 0; c < 3; c++) {
                const value = frame.data[offset + c] * alpha + 255 * (1 - alpha);
                if (Math.abs(value - bgColor[c]) > tolerance) { isBlank = false; break; }
            }
            if (isBlank) blank += 1;
        }
    }
    return total ? blank / total : 0;
}

/** 给每个裁切框标上空白占比（0–1），供界面决定是否跳过 */
export function annotateCropBlankRatios(frame, sourceWidth, sourceHeight, plans) {
    const out = {};
    for (const [mode, crops] of Object.entries(plans || {})) {
        out[mode] = (crops || []).map((crop) => ({
            ...crop,
            blank: cropBlankRatio(frame, crop, sourceWidth, sourceHeight),
        }));
    }
    return out;
}

function runs(flags, wanted) {
    const result = [];
    let start = -1;
    for (let i = 0; i <= flags.length; i++) {
        if (i < flags.length && flags[i] === wanted) {
            if (start < 0) start = i;
        } else if (start >= 0) {
            result.push([start, i]);
            start = -1;
        }
    }
    return result;
}

function readPixel(frame, x, y) {
    const offset = (y * frame.width + x) * 4;
    const alpha = frame.data[offset + 3] / 255;
    return [0, 1, 2].map(channel => Math.round(frame.data[offset + channel] * alpha + 255 * (1 - alpha)));
}

function isBackground(frame, x, y, color) {
    const offset = (y * frame.width + x) * 4;
    const alpha = frame.data[offset + 3] / 255;
    for (let c = 0; c < 3; c++) {
        if (Math.abs(frame.data[offset + c] * alpha + 255 * (1 - alpha) - color[c]) > 16) return false;
    }
    return true;
}

/** 文档尺寸正好是规格的整数倍时，直接按文档左上角为原点等分，不去猜内容边界 */
export function gridAPlusCrops(width, height, target) {
    for (const scale of [4, 3, 2, 1]) {
        const tileWidth = target.width * scale;
        const tileHeight = target.height * scale;
        if (width % tileWidth > 2 || height % tileHeight > 2) continue;
        const columns = Math.floor(width / tileWidth);
        const rows = Math.floor(height / tileHeight);
        if (rows < 1 || columns < 1) continue;
        return Array.from({ length: columns * rows }, (_, index) => ({
            x: (index % columns) * tileWidth,
            y: Math.floor(index / columns) * tileHeight,
            width: tileWidth,
            height: tileHeight,
        }));
    }
    return null;
}

export function cropAPlusRegion(box, target, anchor = "center") {
    const ratio = Math.round(box.width / target.width);
    const scale = ratio >= 2 && ratio <= 4 && Math.abs(box.width - target.width * ratio) <= 4 &&
        box.width >= target.width * ratio && box.height >= target.height * ratio ? ratio : 1;
    const width = target.width * scale, height = target.height * scale;
    if (box.width < width || box.height < height) return [];
    const tiles = Math.floor(box.height / height);
    const leftover = box.height - tiles * height;
    const start = anchor === "top" ? 0 : anchor === "bottom" ? leftover : Math.floor(leftover / 2);
    return Array.from({ length: tiles }, (_, index) => ({
        x: box.x + Math.floor((box.width - width) / 2),
        y: box.y + start + index * height,
        width, height,
    }));
}

function classifyBox(box) {
    const candidates = Object.entries(A_PLUS).flatMap(([mode, target]) => {
        const crops = cropAPlusRegion(box, target);
        if (!crops.length) return [];
        const coverage = crops.length * crops[0].width * crops[0].height / (box.width * box.height);
        return [{ mode, score: coverage, crops }];
    });
    return candidates.sort((a, b) => b.score - a.score)[0];
}

export function detectAPlusCrops(frame, width, height) {
    const exact = {};
    for (const [mode, target] of Object.entries(A_PLUS)) {
        const crops = gridAPlusCrops(width, height, target);
        if (crops) exact[mode] = crops.map(crop => ({ ...crop, exact: true }));
    }
    const sw = width / frame.width, sh = height / frame.height;
    const candidates = new Map();
    function add(color, priority) {
        const key = color.map(value => Math.round(value / 12)).join(",");
        const prior = candidates.get(key);
        candidates.set(key, { color: prior?.color || color, weight: (prior?.weight || 0) + priority });
    }
    for (const [x, y] of [[0, 0], [frame.width - 1, 0], [0, frame.height - 1], [frame.width - 1, frame.height - 1]]) add(readPixel(frame, x, y), 6);
    for (let y = 0; y < frame.height; y++) {
        const color = readPixel(frame, 0, y);
        let uniform = true;
        for (let x = 1; x < frame.width; x += 4) {
            if (!isBackground(frame, x, y, color)) { uniform = false; break; }
        }
        if (uniform) add(color, 1);
    }
    const backgrounds = [...candidates.values()].sort((a, b) => b.weight - a.weight).slice(0, 5);
    const full = { x: 0, y: 0, width, height };
    const initial = classifyBox(full);
    let best = initial?.score >= .95 ? [initial] : [];
    let bestScore = best.length ? initial.score : 0;
    let bestMixed = false;
    for (const { color } of backgrounds) {
        const blanks = Array.from({ length: frame.height }, (_, y) => {
            for (let x = 0; x < frame.width; x++) if (!isBackground(frame, x, y, color)) return false;
            return true;
        });
        for (const [start, end] of runs(blanks, true)) {
            if ((end - start) * sh < 3) blanks.fill(false, start, end);
        }
        const plan = [];
        for (const [top, bottom] of runs(blanks, false)) {
            if ((bottom - top) * sh < 440) continue;
            const columns = Array.from({ length: frame.width }, (_, x) => {
                for (let y = top; y < bottom; y++) if (!isBackground(frame, x, y, color)) return true;
                return false;
            });
            for (const [start, end] of runs(columns, false)) {
                if ((end - start) * sw < 8) columns.fill(true, start, end);
            }
            for (const [left, right] of runs(columns, true)) {
                function emptyRow(row) {
                    for (let x = left; x < right; x++) if (!isBackground(frame, x, row, color)) return false;
                    return true;
                }
                let start = top, end = bottom;
                while (start < end && emptyRow(start)) start++;
                while (end > start && emptyRow(end - 1)) end--;
                const x = Math.floor(left * sw), y = Math.floor(start * sh);
                const box = { x, y, width: Math.min(width, Math.ceil(right * sw)) - x,
                    height: Math.min(height, Math.ceil(end * sh)) - y };
                const panel = classifyBox(box);
                if (panel?.score >= .70) plan.push(panel);
            }
        }
        const score = plan.reduce((sum, panel) =>
            sum + panel.score * panel.crops.reduce((area, crop) => area + crop.width * crop.height, 0), 0) / (width * height);
        const mixed = new Set(plan.filter(panel => panel.score >= .92).map(panel => panel.mode)).size > 1;
        if ((mixed && !bestMixed) || (mixed === bestMixed && score > bestScore)) {
            best = plan;
            bestScore = score;
            bestMixed = mixed;
        }
    }
    if (!best.length && initial) best = [initial];
    return Object.fromEntries(Object.keys(A_PLUS).map(mode => [mode, exact[mode] || best
        .filter(panel => panel.mode === mode).flatMap(panel => panel.crops).sort((a, b) => a.y - b.y || a.x - b.x)]));
}
