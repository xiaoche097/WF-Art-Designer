// 法线推边纯算法：SDF 距离场 + 沿蒙版法线反向双线性采样。
// 本模块不引用 Photoshop API，可在 Node 单测中直接加载。
// 算法来源：本机已验证可用的 com.doubao.edgelab.uxp 原型 main.js。

function edt1(f, d, v, z, n) {
    let k = 0;
    v[0] = 0;
    z[0] = -Infinity;
    z[1] = Infinity;
    for (let q = 1; q < n; q++) {
        let s;
        do {
            s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
            if (s <= z[k]) k--;
            else break;
        } while (k >= 0);
        k++;
        v[k] = q;
        z[k] = s;
        z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
        while (z[k + 1] < q) k++;
        d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
    }
}

// 二值图到 value 类像素的欧氏距离场（平方距离先算，最后开方）。
function distance(binary, width, height, value) {
    const out = new Float32Array(width * height);
    const f = new Float64Array(Math.max(width, height));
    const d = new Float64Array(f.length);
    const v = new Int32Array(f.length);
    const z = new Float64Array(f.length + 1);
    for (let x = 0; x < width; x++) {
        for (let y = 0; y < height; y++) f[y] = binary[y * width + x] === value ? 0 : 1e12;
        edt1(f, d, v, z, height);
        for (let y = 0; y < height; y++) out[y * width + x] = d[y];
    }
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) f[x] = out[y * width + x];
        edt1(f, d, v, z, width);
        for (let x = 0; x < width; x++) out[y * width + x] = Math.sqrt(d[x]);
    }
    return out;
}

/**
 * 沿蒙版边界法线推移像素。
 * @param {Uint8Array|Uint8ClampedArray} rgba 目标层 RGBA，w*h*4
 * @param {Uint8Array} mask 蒙版灰度，w*h
 * @param {number} width 像素宽
 * @param {number} height 像素高
 * @param {{amount:number, band:number, dir:number}} opt dir<0 向内收缩，dir>0 向外扩展
 * @returns {{rgba:Uint8ClampedArray, changed:number, maxDistance:number, inside:number}}
 */
function shiftPixels(rgba, mask, width, height, opt) {
    const amount = Number(opt.amount);
    const band = Number(opt.band);
    const dir = Number(opt.dir);
    if (width < 3 || height < 3 || rgba.length !== width * height * 4 || mask.length !== width * height) {
        throw Error("像素层 / 蒙版尺寸不一致");
    }
    if (!Number.isFinite(amount) || amount <= 0) throw Error("推边幅度无效");
    if (!Number.isFinite(band) || band <= 1.5) throw Error("推边过渡带无效");
    if (dir !== -1 && dir !== 1) throw Error("推边方向无效");

    const result = new Uint8ClampedArray(rgba);
    const binary = new Uint8Array(width * height);
    let inside = 0;
    for (let i = 0; i < binary.length; i++) {
        binary[i] = mask[i] >= 128 ? 1 : 0;
        inside += binary[i];
    }
    if (!inside) throw Error("方向蒙版全黑，没有可识别的轮廓");
    if (inside === binary.length) throw Error("方向蒙版全白，没有可推的轮廓");

    const toOut = distance(binary, width, height, 0);
    const toIn = distance(binary, width, height, 1);
    const sdf = new Float32Array(width * height);
    for (let i = 0; i < sdf.length; i++) {
        sdf[i] = binary[i] ? toOut[i] - 0.5 : -(toIn[i] - 0.5);
    }

    const sample = (x, y, channel) => {
        const cx = Math.max(0, Math.min(width - 1, x));
        const cy = Math.max(0, Math.min(height - 1, y));
        const x0 = Math.floor(cx);
        const y0 = Math.floor(cy);
        const x1 = Math.min(width - 1, x0 + 1);
        const y1 = Math.min(height - 1, y0 + 1);
        const fx = cx - x0;
        const fy = cy - y0;
        return rgba[(y0 * width + x0) * 4 + channel] * (1 - fx) * (1 - fy) +
            rgba[(y0 * width + x1) * 4 + channel] * fx * (1 - fy) +
            rgba[(y1 * width + x0) * 4 + channel] * (1 - fx) * fy +
            rgba[(y1 * width + x1) * 4 + channel] * fx * fy;
    };

    let changed = 0;
    let maxDistance = 0;
    for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
            const i = y * width + x;
            const s = sdf[i];
            const abs = Math.abs(s);
            if (abs >= band) continue;
            if (rgba[i * 4 + 3] === 0) continue;

            let nx = (sdf[i + 1] - sdf[i - 1]) * 0.5;
            let ny = (sdf[i + width] - sdf[i - width]) * 0.5;
            const norm = Math.sqrt(nx * nx + ny * ny);
            if (norm < 0.01) continue;
            nx /= norm;
            ny /= norm;

            const t = Math.max(0, Math.min(1, (abs - 1.5) / (band - 1.5)));
            const weight = 1 - t * t * (3 - 2 * t);
            const step = amount * weight;
            if (!step) continue;

            const sx = dir < 0 ? x - nx * step : x + nx * step;
            const sy = dir < 0 ? y - ny * step : y + ny * step;
            if (sx < 0 || sy < 0 || sx > width - 1 || sy > height - 1) continue;
            if (sample(sx, sy, 3) < 250) continue;

            let diff = false;
            for (let c = 0; c < 3; c++) {
                const q = Math.round(sample(sx, sy, c));
                result[i * 4 + c] = q;
                if (q !== rgba[i * 4 + c]) diff = true;
            }
            if (diff) changed++;
            if (step > maxDistance) maxDistance = step;
        }
    }
    return { rgba: result, changed, maxDistance, inside };
}

module.exports = { distance, shiftPixels };
