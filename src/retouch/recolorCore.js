/* 批量改色核心 —— 移植自「衣色 v0.23」colormatch-core（REA 逆向取证 rea-work/colormatch-core.pretty.js）。
   纯函数、零依赖、无随机无时间依赖：同输入必同输出。
   与原版差异（架构层，算法逐行对应）：
   - 蒙版来源：PSD maskWeight → PS 选区权重图（bbox + smoothstep 羽化）
   - 输出：可编辑PSD调整层 → 调色后 PNG 贴回 PS 图层（fitMode mode1 同款像素结果）
   - 不移植：ag-psd 读写 / mode2-4（其为 PSD 原生调整层拟合服务）/ 导出内存预算 */
(function (root) {
  'use strict';

  const clamp = (v, a = 0, b = 255) => Math.max(a, Math.min(b, v));
  const lum = (r, g, b) => .30 * r + .59 * g + .11 * b;
  const lin = v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; };
  const srgb = v => 255 * (v <= .0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - .055);

  function rgbLab(r, g, b) {
    r = lin(r); g = lin(g); b = lin(b);
    const f = v => v > .00885645168 ? Math.cbrt(v) : 7.787037 * v + 16 / 116;
    const x = f((.4124564 * r + .3575761 * g + .1804375 * b) / .95047),
      y = f(.2126729 * r + .7151522 * g + .072175 * b),
      z = f((.0193339 * r + .119192 * g + .9503041 * b) / 1.08883);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  }

  function labRgb(L, a, b) {
    const fy = (L + 16) / 116, inv = t => t > .2068965517 ? t * t * t : (t - 16 / 116) / 7.787037;
    function convert(scale) {
      const x = .95047 * inv(fy + a * scale / 500), y = inv(fy), z = 1.08883 * inv(fy - b * scale / 200);
      return [3.2404542 * x - 1.5371385 * y - .4985314 * z, -.969266 * x + 1.8760108 * y + .041556 * z, .0556434 * x - .2040259 * y + 1.0572252 * z];
    }
    let c = convert(1);
    if (c.some(v => v < -.00005 || v > 1.00005)) {
      let lo = 0, hi = 1;
      for (let i = 0; i < 9; i++) {
        const mid = (lo + hi) / 2, tryC = convert(mid);
        if (tryC.every(v => v >= 0 && v <= 1)) lo = mid; else hi = mid;
      }
      c = convert(lo);
    }
    return c.map(v => Math.round(clamp(srgb(clamp(v, 0, 1)), 0, 255)));
  }

  function setLum(rgb, L) {
    let c = rgb.map(v => v + L - lum(...rgb)), mn = Math.min(...c), mx = Math.max(...c);
    if (mn < 0) {
      const den = L - mn;
      c = c.map(v => den > 0 ? L + (v - L) * L / den : L);
    }
    mx = Math.max(...c);
    if (mx > 255) {
      const den = mx - L;
      c = c.map(v => den > 0 ? L + (v - L) * (255 - L) / den : L);
    }
    return c.map(v => clamp(v));
  }

  function curveLUT(points) {
    const n = points.length, x = points.map(p => p.input), y = points.map(p => p.output),
      a = new Float64Array(n), b = new Float64Array(n), c = new Float64Array(n), d = new Float64Array(n), m = new Float64Array(n);
    b[0] = b[n - 1] = 1;
    for (let i = 1; i < n - 1; i++) {
      const h0 = x[i] - x[i - 1], h1 = x[i + 1] - x[i];
      a[i] = h0; b[i] = 2 * (h0 + h1); c[i] = h1;
      d[i] = 6 * ((y[i + 1] - y[i]) / h1 - (y[i] - y[i - 1]) / h0);
    }
    for (let i = 1; i < n; i++) {
      const v = a[i] / b[i - 1];
      b[i] -= v * c[i - 1]; d[i] -= v * d[i - 1];
    }
    m[n - 1] = d[n - 1] / b[n - 1];
    for (let i = n - 2; i >= 0; i--) m[i] = (d[i] - c[i] * m[i + 1]) / b[i];
    const lut = new Float64Array(256);
    let j = 0;
    for (let v = 0; v < 256; v++) {
      const z = clamp(v, x[0], x[n - 1]);
      while (j < n - 2 && z > x[j + 1]) j++;
      const h = x[j + 1] - x[j], A = (x[j + 1] - z) / h, B = (z - x[j]) / h;
      lut[v] = clamp(A * y[j] + B * y[j + 1] + ((A * A * A - A) * m[j] + (B * B * B - B) * m[j + 1]) * h * h / 6);
    }
    return lut;
  }

  const identityCurve = () => [{ input: 0, output: 0 }, { input: 255, output: 255 }];
  function smoothPoints(fn) {
    return [0, 32, 64, 96, 128, 160, 192, 224, 255].map(input => ({ input, output: Math.round(clamp(fn(input))) }));
  }
  function softAnchor(x, center, target, slope) {
    const delta = (x - center) * slope, room = delta < 0 ? Math.max(.01, target) : Math.max(.01, 255 - target);
    return clamp(target + room * Math.tanh(delta / room));
  }
  function shadowAnchor(x, center, target, slope) {
    const soft = softAnchor(x, center, target, slope);
    if (x >= center) return soft;
    const gap = center - x, q = clamp(gap / Math.max(28, center * .55), 0, 1), weight = .55 * q * q * (3 - 2 * q);
    const retained = clamp(target + (x - center) * Math.max(slope, .85));
    return clamp(soft - Math.min(14, Math.max(0, soft - retained) * weight));
  }

  const TONE_Q = [.01, .05, .10, .20, .35, .50, .65, .80, .90, .95, .99];

  function quantiles(h, total) {
    let acc = 0, idx = 0, qs = [.1, .5, .9], out = [];
    for (let i = 0; i < 256; i++) {
      acc += h[i];
      while (idx < 3 && acc >= qs[idx] * total) { out.push(i); idx++; }
    }
    while (out.length < 3) out.push(255);
    return { p10: out[0], p50: out[1], p90: out[2] };
  }

  function statistics(p, rect, weight) {
    const x0 = clamp(Math.floor(rect.x), 0, p.width - 1), y0 = clamp(Math.floor(rect.y), 0, p.height - 1);
    const x1 = clamp(Math.ceil(rect.x + rect.width), x0 + 1, p.width), y1 = clamp(Math.ceil(rect.y + rect.height), y0 + 1, p.height);
    const h = new Float64Array(256), rh = new Float64Array(256), gh = new Float64Array(256), bh = new Float64Array(256);
    let total = 0;
    const step = Math.max(1, Math.floor(Math.sqrt((x1 - x0) * (y1 - y0) / 160000)));
    for (let y = y0; y < y1; y += step) for (let x = x0; x < x1; x += step) {
      const i = (y * p.width + x) * 4, a = p.data[i + 3] / 255, w = a * (weight ? weight(x, y) : 1);
      if (w < .5) continue;
      const r = p.data[i], g = p.data[i + 1], b = p.data[i + 2];
      h[Math.round(lum(r, g, b))] += w; rh[r] += w; gh[g] += w; bh[b] += w;
      total += w;
    }
    if (total < 32) throw Error('有效像素太少：请框选更大的服饰区域（参考图）或确认PS选区覆盖服装');
    return { rgb: [quantiles(rh, total).p50, quantiles(gh, total).p50, quantiles(bh, total).p50], ...quantiles(h, total), samples: Math.round(total) };
  }

  function clothTones(p, rect, weight) {
    const x0 = Math.max(0, Math.floor(rect.x)), y0 = Math.max(0, Math.floor(rect.y)),
      x1 = Math.min(p.width, Math.ceil(rect.x + rect.width)), y1 = Math.min(p.height, Math.ceil(rect.y + rect.height));
    const step = Math.max(1, Math.floor(Math.sqrt((x1 - x0) * (y1 - y0) / 45000))), hist = new Float64Array(1001), samples = [];
    let total = 0;
    for (let y = y0; y < y1; y += step) for (let x = x0; x < x1; x += step) {
      const i = (y * p.width + x) * 4, w = p.data[i + 3] / 255 * (weight ? weight(x, y) : 1);
      if (w < .7) continue;
      const c = rgbLab(p.data[i], p.data[i + 1], p.data[i + 2]), bin = Math.round(clamp(c[0], 0, 100) * 10);
      hist[bin] += w;
      samples.push({ c, w });
      total += w;
    }
    if (samples.length < 32) throw Error('布料样本不足：请扩大取色范围或换更清晰的参考图');
    const quantiles = [];
    let sum = 0, idx = 0;
    for (let k = 0; k <= 1000; k++) {
      sum += hist[k];
      while (idx < TONE_Q.length && sum >= TONE_Q[idx] * total) { quantiles.push(k / 10); idx++; }
    }
    while (quantiles.length < TONE_Q.length) quantiles.push(100);
    const colors = quantiles.map((L, j) => {
      const radius = Math.max(1.5, ((quantiles[Math.min(j + 1, quantiles.length - 1)] - quantiles[Math.max(0, j - 1)]) / 2));
      let a = 0, b = 0, t = 0;
      for (const s of samples) {
        const d = (s.c[0] - L) / radius, w = s.w * Math.exp(-.5 * d * d);
        a += s.c[1] * w; b += s.c[2] * w; t += w;
      }
      return [L, a / t, b / t];
    });
    return { quantiles, colors, qs: TONE_Q.slice(), samples: samples.length };
  }

  function softModel(stats, options = {}) {
    if (!stats.src.tone || !stats.ref.tone) throw Error('布料明暗统计缺失');
    const st = stats.src.tone, rt = stats.ref.tone,
      at = t => t.qs.reduce((best, q, i) => Math.abs(q - .5) < Math.abs(t.qs[best] - .5) ? i : best, 0), si = at(st), ri = at(rt);
    const source = labRgb(...st.colors[si]), target = labRgb(...rt.colors[ri]), sourceLum = lum(...source), targetLum = lum(...target);
    const cs = clamp(options.colorStrength === undefined ? 1 : options.colorStrength, 0, 1),
      ls = clamp(options.lightStrength === undefined ? 1 : options.lightStrength, 0, 1);
    const qrgb = (t, q) => {
      const i = t.qs.reduce((best, v, i) => Math.abs(v - q) < Math.abs(t.qs[best] - q) ? i : best, 0);
      return lum(...labRgb(...t.colors[i]));
    };
    const spanSource = Math.max(1, qrgb(st, .9) - qrgb(st, .1)), spanTarget = Math.max(1, qrgb(rt, .9) - qrgb(rt, .1));
    const baseSlope = clamp(spanTarget / spanSource, .55, .9),
      same = Math.hypot(...st.colors[si].map((v, i) => v - rt.colors[ri][i])) < .5;
    const lightSlope = same ? 1 : 1 + (baseSlope - 1) * ls, lightTarget = sourceLum + (targetLum - sourceLum) * ls;
    const bright = ls === 0 || same ? identityCurve() : smoothPoints(x => shadowAnchor(x, sourceLum, lightTarget, lightSlope)), blut = curveLUT(bright);
    const middle = rgb => ls === 0 || same ? rgb.slice() : setLum(rgb, lum(...rgb.map(v => blut[Math.floor(clamp(v))])));
    const anchor = ls === 0 || same ? source.slice() : setLum(source, lum(...source.map(v => blut[Math.floor(clamp(v))]))),
      wanted = target.map((v, c) => anchor[c] + (v - anchor[c]) * cs), colorSlope = 1 - .12 * cs;
    const channels = [0, 1, 2].map(c => cs === 0 || same ? identityCurve() : smoothPoints(x => softAnchor(x, anchor[c], wanted[c], colorSlope))), luts = channels.map(curveLUT);
    const mapped = rgb => {
      if (cs === 0 && ls === 0 || same) return rgb.slice();
      const mid = middle(rgb);
      if (cs === 0) return mid;
      return setLum(mid.map((v, c) => luts[c][Math.floor(clamp(v))]), lum(...mid));
    };
    return { source, target, sourceLum, targetLum, lightSlope, bright, channels, mapped, method: 'soft-midtone-color-separated', same };
  }

  function controlValue(options, key, min, max) {
    const v = options[key] === undefined ? 0 : options[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw Error('手动调节参数超出有效范围');
    return v;
  }

  function hueSaturationRGB(rgb, hue, saturation) {
    const r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255, max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, L = (max + min) / 2;
    let H = 0, S = d ? d / (1 - Math.abs(2 * L - 1)) : 0;
    if (d) {
      H = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      H *= 60;
    }
    H = ((H + hue) % 360 + 360) % 360;
    S = saturation >= 0 ? (saturation === 1 ? (S > 0 ? 1 : 0) : S / (1 - saturation)) : S * (1 + saturation);
    S = clamp(S, 0, 1);
    const c = (1 - Math.abs(2 * L - 1)) * S, x = c * (1 - Math.abs((H / 60) % 2 - 1)), m = L - c / 2;
    const q = H < 60 ? [c, x, 0] : H < 120 ? [x, c, 0] : H < 180 ? [0, c, x] : H < 240 ? [0, x, c] : H < 300 ? [x, 0, c] : [c, 0, x];
    return q.map(v => Math.round(clamp((v + m) * 255)));
  }

  function manualColorModel(options = {}) {
    const hue = Math.round(controlValue(options, 'hue', -180, 180)), contrast = controlValue(options, 'contrast', -1, 1),
      shadows = controlValue(options, 'shadows', -1, 1), highlights = controlValue(options, 'highlights', -1, 1),
      saturation = controlValue(options, 'saturation', -1, 1), xs = [0, 32, 64, 96, 128, 160, 192, 224, 255], adjustments = [];
    if (contrast) {
      const points = xs.map(input => ({ input, output: Math.round(clamp(input - 25 * contrast * Math.sin(2 * Math.PI * input / 255))) })), lut = curveLUT(points);
      for (let i = 1; i < 256; i++) if (lut[i] < lut[i - 1]) throw Error('对比度曲线非单调，请重置');
      adjustments.push({
        kind: 'contrast', value: contrast,
        mapped: rgb => setLum(rgb, lum(...rgb.map(v => lut[v]))).map(v => Math.round(clamp(v)))
      });
    }
    for (const [kind, value] of [['shadows', shadows], ['highlights', highlights]]) if (value) {
      const points = kind === 'shadows' && value > 0
        ? [{ input: 0, output: Math.round(85 * value + 1e-9) }, { input: 255, output: 255 }]
        : xs.map(input => {
          const t = kind === 'shadows' ? Math.max(0, (128 - input) / 128) : Math.max(0, (input - 128) / 127);
          return { input, output: Math.round(clamp(input + 40 * value * t * t)) };
        });
      const lut = curveLUT(points);
      for (let i = 1; i < 256; i++) if (lut[i] < lut[i - 1] - .05) throw Error('阴影 / 高光曲线非单调，请重置');
      adjustments.push({ kind, value, mapped: rgb => setLum(rgb, lum(...rgb.map(v => lut[v]))).map(v => Math.round(clamp(v))) });
    }
    if (hue) adjustments.push({ kind: 'hue', value: hue, mapped: rgb => hueSaturationRGB(rgb, hue, 0) });
    if (saturation) adjustments.push({ kind: 'saturation', value: saturation, mapped: rgb => hueSaturationRGB(rgb, 0, Math.round(saturation * 100) / 100) });
    const mapped = rgb => { let out = rgb.map(v => Math.round(clamp(v))); for (const a of adjustments) out = a.mapped(out); return out; };
    return { hue, contrast, shadows, highlights, saturation, adjustments, mapped };
  }

  function colorizationModel(stats, options = {}) {
    if (options.colorize !== undefined && typeof options.colorize !== 'boolean') throw Error('着色开关无效');
    const opacity = options.colorizeOpacity === undefined ? 1 : controlValue(options, 'colorizeOpacity', 0, 1), enabled = options.colorize === true;
    if (!enabled) return { enabled: false, opacity, adjustment: null };
    const rt = stats.ref.tone, i = rt.qs.reduce((best, v, j) => Math.abs(v - .5) < Math.abs(rt.qs[best] - .5) ? j : best, 0),
      rgb = labRgb(...rt.colors[i]), max = Math.max(...rgb) / 255, min = Math.min(...rgb) / 255, d = max - min, L = (max + min) / 2;
    let H = 0;
    if (d) { const [r, g, b] = rgb.map(v => v / 255); H = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4; H *= 60; }
    const hue = Math.round((H + 360) % 360) % 360,
      referenceSaturation = Math.round(clamp(d ? d / Math.max(.00001, 1 - Math.abs(2 * L - 1)) : 0, 0, 1) * 100),
      saturation = Math.max(referenceSaturation, Math.min(90, Math.round(referenceSaturation + Math.min(20, referenceSaturation * .5)))),
      amount = Math.round(opacity * 255) / 255;
    const mapped = rgb => {
      if (!amount) return rgb.slice();
      const l = (Math.max(...rgb) + Math.min(...rgb)) / 510, s = saturation / 100, c = (1 - Math.abs(2 * l - 1)) * s, h = hue / 60,
        x = c * (1 - Math.abs(h % 2 - 1)), m = l - c / 2,
        q = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x],
        colored = q.map(v => Math.round(clamp((v + m) * 255)));
      return rgb.map((v, j) => v + (colored[j] - v) * amount);
    };
    return { enabled: true, opacity: amount, hue, saturation, referenceSaturation, mapped };
  }

  function solidFillSettings(options, mode, colorStrength) {
    if (options.solidFill === undefined && mode === 'mode2') {
      return { opacity: Math.round(.35 * colorStrength * 255) / 255, fillOpacity: 1 };
    }
    return { opacity: colorStrength, fillOpacity: options.solidFill === undefined
      ? Math.round(.75 * 255) / 255 : clamp(options.solidFill, 0, 1) };
  }

  function solidMix({ opacity, fillOpacity }) {
    return opacity * Math.round(fillOpacity * 255) / 255;
  }

  // 完整 mode1 管线：底层手动 → softModel 曲线 → 纯色填充 → 顶层手动 → colorize
  function buildPipeline(stats, options = {}) {
    const base = softModel(stats, options);
    const fillRGB = base.target.map(v => Math.round(clamp(v))),
      cs = base.same ? 0 : Math.round(clamp(options.colorStrength === undefined ? 1 : options.colorStrength, 0, 1) * 255) / 255,
      amount = solidMix(solidFillSettings(options, 'mode1', cs));
    const tone = manualColorModel(options), colorize = colorizationModel(stats, options);
    const bottom = tone.adjustments.filter(a => ['contrast', 'shadows', 'highlights'].includes(a.kind)),
      top = tone.adjustments.filter(a => !['contrast', 'shadows', 'highlights'].includes(a.kind));
    const transform = rgb => {
      let input = rgb.map(v => Math.round(clamp(v)));
      for (const a of bottom) input = a.mapped(input);
      let out = base.mapped(input);
      if (amount) {
        const color = setLum(fillRGB, lum(...out));
        out = out.map((v, c) => v + (color[c] - v) * amount);
      }
      out = out.map(v => Math.round(clamp(v)));
      for (const a of top) out = a.mapped(out);
      if (colorize.enabled && colorize.opacity) out = colorize.mapped(out);
      return out;
    };
    return { base, transform, tone, colorize, method: base.method };
  }

  // ============ mode2：可选颜色（衣色 mode2Model/mode2LightModel 逐行移植） ============
  // SELECTIVE_RANGES / selectiveColorScales / selectiveColorRGB 原样照抄
  const SELECTIVE_RANGES = ['reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas', 'whites', 'neutrals', 'blacks'];
  function selectiveColorScales(rgb) {
    const [r, g, b] = rgb.map(v => clamp(v) / 255), lo = Math.min(r, g, b), hi = Math.max(r, g, b), mid = r + g + b - lo - hi;
    return [r === hi ? hi - mid : 0, b === lo ? mid - lo : 0, g === hi ? hi - mid : 0, r === lo ? mid - lo : 0, b === hi ? hi - mid : 0, g === lo ? mid - lo : 0, Math.max(0, 2 * lo - 1), Math.max(0, 1 - Math.abs(hi - .5) - Math.abs(lo - .5)), Math.max(0, 1 - 2 * hi)];
  }
  function selectiveColorRGB(rgb, adjustment) {
    const input = rgb.map(v => clamp(v) / 255), scales = selectiveColorScales(rgb), delta = [0, 0, 0];
    for (let i = 0; i < SELECTIVE_RANGES.length; i++) {
      const s = scales[i], a = adjustment[SELECTIVE_RANGES[i]];
      if (!s || !a) continue;
      const k = (a.k || 0) / 100;
      for (let c = 0; c < 3; c++) {
        const v = (a[['c', 'm', 'y'][c]] || 0) / 100;
        let change = (-1 - v) * k - v;
        if (adjustment.mode === 'relative') change *= 1 - input[c];
        delta[c] += clamp(change, -input[c], 1 - input[c]) * s;
      }
    }
    return input.map((v, c) => clamp((v + delta[c]) * 255));
  }

  function mode2Model(stats, options = {}) {
    if (!stats.src.tone || !stats.ref.tone) throw Error('布料明暗统计缺失');
    const csInput = clamp(options.colorStrength === undefined ? 1 : options.colorStrength, 0, 1),
      ls = clamp(options.lightStrength === undefined ? 1 : options.lightStrength, 0, 1);
    const light = mode2LightModel(stats, { colorStrength: 1, lightStrength: ls }),
      st = stats.src.tone, rt = stats.ref.tone,
      nearest = (t, q) => t.qs.reduce((b, v, i) => Math.abs(v - q) < Math.abs(t.qs[b] - q) ? i : b, 0),
      blut = curveLUT(light.bright), cs = light.same ? 0 : Math.round(csInput * 255) / 255,
      fillRGB = light.target.map(v => Math.round(clamp(v))), solid = solidFillSettings(options, 'mode2', cs);
    const middle = rgb => light.same || ls === 0 ? rgb.slice() : setLum(rgb, lum(...rgb.map(v => blut[Math.floor(clamp(v))])));
    const adjustment = { type: 'selective color', mode: 'absolute' };
    for (const range of SELECTIVE_RANGES) adjustment[range] = { c: 0, m: 0, y: 0, k: 0 };
    const tint = (rgb, amount) => {
      if (!amount) return rgb.slice();
      const fill = setLum(fillRGB, lum(...rgb));
      return rgb.map((v, c) => v + (fill[c] - v) * amount);
    };
    const rows = st.qs.map((q, i) => ({ q, i })).filter(v => v.q >= .05 && v.q <= .95).map(({ q, i }) => {
      const rgb = middle(labRgb(...st.colors[i])), want = labRgb(...rt.colors[nearest(rt, q)]);
      return { rgb, want, scales: selectiveColorScales(rgb), weight: Math.abs(q - .5) < .001 ? 12 : Math.abs(q - .5) <= .15 ? 2 : 1 };
    });
    const fullFill = Math.round(.35 * 255) / 255;
    const active = SELECTIVE_RANGES.map((name, i) => ({ name, i })).filter(v => rows.some(row => row.scales[v.i] > .003));
    const outputFull = rgb => tint(selectiveColorRGB(rgb, adjustment), fullFill);
    const score = () => {
      let e = 0;
      for (const row of rows) {
        const out = outputFull(row.rgb);
        for (let c = 0; c < 3; c++) e += (out[c] - row.want[c]) ** 2 * row.weight;
      }
      for (const { name } of active) for (const k of ['c', 'm', 'y', 'k']) e += .003 * adjustment[name][k] ** 2;
      return e;
    };
    if (!light.same) {
      let best = score();
      for (const step of [32, 16, 8, 4, 2, 1]) for (let pass = 0; pass < 7; pass++) {
        let changed = false;
        for (const { name } of active) for (const k of ['c', 'm', 'y', 'k']) {
          const old = adjustment[name][k];
          let value = old, error = best;
          for (const sign of [-1, 1]) {
            const v = clamp(old + sign * step, -100, 100);
            if (v === old) continue;
            adjustment[name][k] = v;
            const s = score();
            if (s < error - 1e-6) { value = v; error = s; }
          }
          adjustment[name][k] = value;
          if (value !== old) { best = error; changed = true; }
        }
        if (!changed) break;
      }
    }
    const mapped = rgb => {
      const mid = middle(rgb), selected = selectiveColorRGB(mid, adjustment), out = mid.map((v, c) => v + (selected[c] - v) * cs);
      return tint(out, solidMix(solid));
    };
    return { ...light, cs, fillRGB, solid, adjustment, mapped, method: 'mode2-absolute-selective-color' };
  }

  function mode2LightModel(stats, options = {}) {
    if (!stats.src.tone || !stats.ref.tone) throw Error('布料明暗统计缺失');
    const st = stats.src.tone, rt = stats.ref.tone,
      nearest = (t, q) => t.qs.reduce((b, v, i) => Math.abs(v - q) < Math.abs(t.qs[b] - q) ? i : b, 0),
      si = nearest(st, .5), ri = nearest(rt, .5);
    const source = labRgb(...st.colors[si]), target = labRgb(...rt.colors[ri]), sourceLum = lum(...source), targetLum = lum(...target);
    const same = st.qs.length === rt.qs.length && st.colors.every((v, i) => Math.hypot(...v.map((x, c) => x - rt.colors[i][c])) < .35);
    const cs = same ? 0 : Math.round(clamp(options.colorStrength === undefined ? 1 : options.colorStrength, 0, 1) * 255) / 255,
      ls = clamp(options.lightStrength === undefined ? 1 : options.lightStrength, 0, 1);
    const ids = st.qs.map((q, i) => ({ q, i })).filter(v => v.q >= .05 && v.q <= .95), mid = ids.findIndex(v => v.i === si), sourceL = ids.map(v => st.colors[v.i][0]);
    const wantedL = ids.map(v => {
      const r = rt.colors[nearest(rt, v.q)][0];
      return rt.colors[ri][0] + .85 * (r - rt.colors[ri][0]) + .15 * (st.colors[v.i][0] - st.colors[si][0]);
    });
    if (mid < 0) throw Error('布料中间调统计缺失');
    const sourceRange = sourceL[sourceL.length - 1] - sourceL[0], trust = clamp((sourceRange - 1) / 5, 0, 1);
    for (let i = 0; i < wantedL.length; i++) wantedL[i] = rt.colors[ri][0] + (wantedL[i] - rt.colors[ri][0]) * trust + (sourceL[i] - sourceL[mid]) * (1 - trust);
    wantedL[mid] = rt.colors[ri][0];
    for (let i = mid - 1; i >= 0; i--) {
      const d = Math.max(0, sourceL[i + 1] - sourceL[i]);
      wantedL[i] = clamp(wantedL[i + 1] - clamp(wantedL[i + 1] - wantedL[i], .55 * d, 1.75 * d), 1, 99);
    }
    for (let i = mid + 1; i < wantedL.length; i++) {
      const d = Math.max(0, sourceL[i] - sourceL[i - 1]);
      wantedL[i] = clamp(wantedL[i - 1] + clamp(wantedL[i] - wantedL[i - 1], .55 * d, 1.45 * d), 1, 99);
    }
    // 反演原生 Color 混合（含色域裁剪）匹配目标 Lab 亮度：9点明度曲线（二分）
    const colorAt = (rgb, L, amount = 1) => { const midRGB = setLum(rgb, L), fill = setLum(target, L); return midRGB.map((v, c) => v + (fill[c] - v) * amount); };
    const rows = ids.map((v, j) => {
      const rgb = labRgb(...st.colors[v.i]), goal = v.i === si ? rgbLab(...target)[0] : wantedL[j];
      let lo = 0, hi = 255;
      for (let k = 0; k < 18; k++) {
        const L = (lo + hi) / 2, out = rgbLab(...colorAt(rgb, L))[0];
        if (out < goal) lo = L; else hi = L;
      }
      return { rgb, want: colorAt(rgb, (lo + hi) / 2), L: (lo + hi) / 2, weight: v.q === .5 ? 12 : 1 };
    });
    const bright = ls === 0 || same ? identityCurve() : smoothPoints(x => {
      let best = rows[0].L, bd = Infinity;
      for (const r of rows) { const d = Math.abs(r.L - x); if (d < bd) { bd = d; best = r.L; } }
      return best;
    }), blut = curveLUT(bright);
    const anchorRGB = rows.reduce((acc, r) => acc, null);
    void anchorRGB;
    const light = { source, target, sourceLum, targetLum, same, cs, bright };
    return light;
  }

  // ============ mode3：渐变映射（mode3Model + gradientMapRGB 移植） ============
  function gradientMapRGB(stops, value, rounded = true) {
    const x = clamp(value / 255, 0, 1);
    let i = 0;
    while (i < stops.length - 2 && x > stops[i + 1].location) i++;
    const a = stops[i], b = stops[i + 1], t = clamp((x - a.location) / Math.max(1 / 4096, b.location - a.location), 0, 1);
    return ['r', 'g', 'b'].map(c => {
      const v = clamp(a.color[c] + (b.color[c] - a.color[c]) * t);
      return rounded ? Math.round(v) : v;
    });
  }

  function mode3Model(stats, options = {}) {
    if (!stats.src.tone || !stats.ref.tone) throw Error('布料明暗统计缺失');
    const st = stats.src.tone, rt = stats.ref.tone,
      at = (t, q) => t.qs.reduce((b, v, i) => Math.abs(v - q) < Math.abs(t.qs[b] - q) ? i : b, 0), si = at(st, .5), ri = at(rt, .5);
    const source = labRgb(...st.colors[si]), target = labRgb(...rt.colors[ri]), sourceLum = lum(...source), targetLum = lum(...target);
    const same = st.qs.length === rt.qs.length && st.colors.every((v, i) => Math.hypot(...v.map((x, c) => x - rt.colors[i][c])) < .35);
    const cs = same ? 0 : Math.round(clamp(options.colorStrength === undefined ? 1 : options.colorStrength, 0, 1) * 255) / 255,
      ls = clamp(options.lightStrength === undefined ? 1 : options.lightStrength, 0, 1);
    const span = t => lum(...labRgb(...t.colors[at(t, .9)])) - lum(...labRgb(...t.colors[at(t, .1)]));
    const lightSlope = clamp(span(rt) / Math.max(6, span(st)), .55, 1.25), lightTarget = sourceLum + (targetLum - sourceLum) * ls;
    const bright = ls === 0 || same ? identityCurve() : smoothPoints(x => shadowAnchor(x, sourceLum, lightTarget, 1 + (lightSlope - 1) * ls)), blut = curveLUT(bright);
    const middle = rgb => ls === 0 || same ? rgb.slice() : setLum(rgb, lum(...rgb.map(v => blut[Math.floor(clamp(v))])));
    const nodes = [.05, .2, .5, .8, .95].map(q => ({
      location: Math.round(clamp(lum(...middle(labRgb(...st.colors[at(st, q)]))) / 255, 0, 1) * 4096) / 4096,
      rgb: labRgb(...rt.colors[at(rt, q)]), weight: q === .5 ? 4 : 1
    })).sort((a, b) => a.location - b.location);
    const merged = [];
    for (const n of nodes) {
      const last = merged[merged.length - 1];
      if (last && n.location === last.location) {
        last.rgb = last.rgb.map((v, c) => (v * last.weight + n.rgb[c] * n.weight) / (last.weight + n.weight));
        last.weight += n.weight;
      } else merged.push({ ...n, rgb: n.rgb.slice() });
    }
    if (merged[0].location > 0) merged.unshift({ ...merged[0], location: 0 });
    if (merged[merged.length - 1].location < 1) merged.push({ ...merged[merged.length - 1], location: 1 });
    const colorStops = merged.map(n => ({ location: n.location, midpoint: .5, color: { r: Math.round(n.rgb[0]), g: Math.round(n.rgb[1]), b: Math.round(n.rgb[2]) } }));
    const mapped = rgb => {
      const mid = middle(rgb);
      if (!cs) return mid;
      const color = gradientMapRGB(colorStops, lum(...mid));
      return mid.map((v, c) => v + (color[c] - v) * cs);
    };
    return { source, target, sourceLum, targetLum, same, cs, bright, colorStops, mapped, method: 'mode3-gradient-map-lightness-compensated' };
  }

  // ============ mode4：通道混合器（mode4Model 移植，含岭回归+坐标下降） ============
  // 插件版系数为浮点权重 [-2,2]（非原版整数百分比），公式不再 /100
  function channelMixerRGB(rgb, adjustment) {
    return ['red', 'green', 'blue'].map(c => {
      const a = adjustment[c];
      return clamp(a.red * rgb[0] + a.green * rgb[1] + a.blue * rgb[2] + a.constant * 255);
    });
  }
  function solve3(A, b) {
    const m = A.map((row, i) => [...row, b[i]]);
    for (let c = 0; c < 3; c++) {
      let pivot = c;
      for (let j = c + 1; j < 3; j++) if (Math.abs(m[j][c]) > Math.abs(m[pivot][c])) pivot = j;
      [m[c], m[pivot]] = [m[pivot], m[c]];
      const d = m[c][c];
      if (Math.abs(d) < 1e-9) return null;
      for (let k = c; k < 4; k++) m[c][k] /= d;
      for (let j = 0; j < 3; j++) if (j !== c) {
        const v = m[j][c];
        for (let k = c; k < 4; k++) m[j][k] -= v * m[c][k];
      }
    }
    return m.map(row => row[3]);
  }

  function mode4Model(stats, options = {}) {
    const base = mode3Model(stats, { ...options, colorStrength: 0 }), st = stats.src.tone, rt = stats.ref.tone;
    const at = (t, q) => t.qs.reduce((b, v, i) => Math.abs(v - q) < Math.abs(t.qs[b] - q) ? i : b, 0), lut = curveLUT(base.bright);
    const middle = rgb => options.lightStrength === 0 || base.same ? rgb.slice() : setLum(rgb, lum(...rgb.map(v => lut[Math.floor(clamp(v))])));
    const sourceMid = middle(base.source), targetMid = setLum(base.target, lum(...sourceMid));
    const rows = [.05, .1, .2, .35, .5, .65, .8, .9, .95].map(q => {
      const rgb = middle(labRgb(...st.colors[at(st, q)])), ref = labRgb(...rt.colors[at(rt, q)]);
      return { rgb, want: setLum(ref, lum(...rgb)), weight: q === .5 ? 12 : Math.abs(q - .5) < .2 ? 3 : 1 };
    });
    const adjustment = { type: 'channel mixer', monochrome: false, gray: { red: 30, green: 59, blue: 11, constant: 0 } };
    const variance = rows.reduce((v, row) => v + row.weight * (lum(...row.rgb) - lum(...sourceMid)) ** 2, 0), regularization = Math.max(80, variance * .015), ls = [.30, .59, .11];
    for (let c = 0; c < 3; c++) {
      const range = lum(...rows[rows.length - 1].rgb) - lum(...rows[0].rgb),
        slope = range > 4 ? clamp((rows[rows.length - 1].want[c] - rows[0].want[c]) / range, .2, 1.6) : 1;
      const prior = ls.map((v, j) => .85 * v * slope + (j === c ? .15 : 0)),
        A = Array.from({ length: 3 }, (_, i) => Array.from({ length: 3 }, (_, j) => i === j ? regularization : 0)),
        b = prior.map(v => v * regularization);
      for (const row of rows) {
        const x = row.rgb.map((v, j) => v - sourceMid[j]), y = row.want[c] - targetMid[c];
        for (let i = 0; i < 3; i++) {
          b[i] += row.weight * x[i] * y;
          for (let j = 0; j < 3; j++) A[i][j] += row.weight * x[i] * x[j];
        }
      }
      let weights = solve3(A, b) || prior;
      weights = weights.map(v => clamp(v, -2, 2));
      const total = weights.reduce((a, b) => a + b, 0);
      if (total < .2 || total > 1.8) {
        const d = (clamp(total, .2, 1.8) - total) / 3;
        weights = weights.map(v => clamp(v + d, -2, 2));
      }
      // 插件版直接用浮点系数（不整化——不是导出PSD，精度更高）；保留坐标下降微调
      let candidate = [...weights, clamp((targetMid[c] - weights.reduce((s, v, j) => s + v * sourceMid[j], 0)) / 255, -1, 1)];
      const score = p => {
        const t = p[0] + p[1] + p[2];
        if (t < .18 || t > 1.82) return Infinity;
        let e = 0;
        for (const row of rows) {
          const actual = clamp(p[0] * row.rgb[0] + p[1] * row.rgb[1] + p[2] * row.rgb[2] + p[3] * 255);
          e += row.weight * (actual - row.want[c]) ** 2;
        }
        return e + regularization * p.slice(0, 3).reduce((s, v, j) => s + (v - prior[j]) ** 2, 0);
      };
      let error = score(candidate);
      for (const step of [.04, .02, .01, .002, .001]) for (let pass = 0; pass < 5; pass++) {
        let changed = false;
        for (let j = 0; j < 4; j++) for (const sign of [-1, 1]) {
          const p = candidate.slice();
          p[j] = clamp(p[j] + step * sign, j === 3 ? -1 : -2, j === 3 ? 1 : 2);
          const e = score(p);
          if (e < error - 1e-7) { candidate = p; error = e; changed = true; }
        }
        if (!changed) break;
      }
      adjustment[['red', 'green', 'blue'][c]] = { red: candidate[0], green: candidate[1], blue: candidate[2], constant: candidate[3] };
    }
    if (base.same) for (let c = 0; c < 3; c++) adjustment[['red', 'green', 'blue'][c]] = { red: c === 0 ? 100 : 0, green: c === 1 ? 100 : 0, blue: c === 2 ? 100 : 0, constant: 0 };
    const cs = base.same ? 0 : Math.round(clamp(options.colorStrength === undefined ? 1 : options.colorStrength, 0, 1) * 255) / 255;
    const mapped = rgb => {
      const mid = middle(rgb);
      if (!cs) return mid;
      const mixed = channelMixerRGB(mid, adjustment);
      return mid.map((v, c) => v + (mixed[c] - v) * cs);
    };
    return { ...base, cs, adjustment, mapped, method: 'mode4-channel-mixer-bounded-ridge-fit' };
  }

  function levelsModel(stats, options) {
    const { src, ref } = stats, source = src.rgb, target = ref.rgb;
    const sourceMid = lum(...source), targetMid = clamp(lum(...target), 8, 247);
    const spread = src.p90 - src.p10, padding = Math.max(16, Math.round(spread * .35));
    const input = [Math.max(0, Math.floor(Math.min(src.p10, ...source) - padding)),
      Math.min(255, Math.ceil(Math.max(src.p90, ...source) + padding))];
    const slope = clamp(36 / Math.max(1, spread), 1, 1.35);
    const output = [Math.max(0, Math.round(targetMid - (sourceMid - input[0]) * slope)),
      Math.min(255, Math.round(targetMid + (input[1] - sourceMid) * slope))];
    const levelValue = (channel, gamma) => {
      const normalized = clamp((channel - input[0]) / (input[1] - input[0]), 0, 1);
      return output[0] + (output[1] - output[0]) * normalized ** (1 / gamma);
    };
    let lower = .1, upper = 9.99;
    for (let iteration = 0; iteration < 16; iteration++) {
      const mid = (lower + upper) / 2;
      if (lum(...source.map(channel => levelValue(channel, mid))) < targetMid) lower = mid;
      else upper = mid;
    }
    const gamma = Math.round((lower + upper) * 50) / 100;
    const lut = Array.from({ length: 256 }, (_, channel) => levelValue(channel, gamma));
    const same = source.every((channel, index) => channel === target[index]);
    const cs = same ? 0 : Math.round(clamp(options.colorStrength ?? 1, 0, 1) * 255) / 255;
    const blend = (bottom, top) => bottom.map((channel, index) => channel + (top[index] - channel) * cs);
    const mapped = rgb => {
      if (!cs) return rgb;
      const adjusted = setLum(rgb, lum(...rgb.map(channel => lut[channel])));
      const toned = blend(rgb, adjusted);
      return blend(toned, setLum(target, lum(...toned)));
    };
    return { target, mapped, same, cs, levels: { input, output, gamma }, method: 'levels-preserve-luminance' };
  }

  const modeModels = new Map([
    ['mode1', softModel], ['mode2', mode2Model], ['mode3', mode3Model], ['mode4', mode4Model], ['mode5', levelsModel],
  ]);

  // 按模式构建完整管线（手动调节叠加顺序与原版一致：底层对比/阴影/高光 → 模式映射 → 顶层色相/饱和度 → colorize）
  function buildPipelineMode(stats, options = {}) {
    const mode = modeModels.has(options.matchMode) ? options.matchMode : 'mode1';
    const base = modeModels.get(mode)(stats, options);
    const fillRGB = base.target.map(v => Math.round(clamp(v))),
      cs = base.same ? 0 : Math.round(clamp(options.colorStrength === undefined ? 1 : options.colorStrength, 0, 1) * 255) / 255,
      solid = mode === 'mode1' ? solidFillSettings(options, mode, cs) : base.solid,
      amount = mode === 'mode1' ? solidMix(solid) : 0;
    const tone = manualColorModel(options), colorize = colorizationModel(stats, options);
    const bottom = tone.adjustments.filter(a => ['contrast', 'shadows', 'highlights'].includes(a.kind)),
      top = tone.adjustments.filter(a => !['contrast', 'shadows', 'highlights'].includes(a.kind));
    const transform = rgb => {
      let input = rgb.map(v => Math.round(clamp(v)));
      for (const a of bottom) input = a.mapped(input);
      let out = base.mapped(input);
      if (amount) {
        const color = setLum(fillRGB, lum(...out));
        out = out.map((v, c) => v + (color[c] - v) * amount);
      }
      out = out.map(v => Math.round(clamp(v)));
      for (const a of top) out = a.mapped(out);
      if (colorize.enabled && colorize.opacity) out = colorize.mapped(out);
      return out;
    };
    return { base, transform, tone, colorize, method: base.method, mode, solid };
  }


  // 选区权重图：bbox 内 1、边缘 featherPx smoothstep 羽化、外 0。null=全图 1（整幅参与）
  function buildWeight(W, H, selection, featherPx) {
    const w = new Float32Array(W * H);
    if (!selection || typeof selection.x !== 'number') { w.fill(1); return w; }
    const f = Math.max(0, Math.min(32, featherPx === undefined ? 2 : featherPx));
    const x0 = clamp(Math.floor(selection.x), 0, W), y0 = clamp(Math.floor(selection.y), 0, H),
      x1 = clamp(Math.ceil(selection.x + selection.width), 0, W), y1 = clamp(Math.ceil(selection.y + selection.height), 0, H);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      let e = 1;
      if (f > 0) {
        const dx = Math.min(x - x0 + 1, x1 - x), dy = Math.min(y - y0 + 1, y1 - y);
        const d = Math.min(dx, dy);
        if (d < f) { const t = d / f; e = t * t * (3 - 2 * t); }
      }
      w[y * W + x] = e;
    }
    return w;
  }

  function analyzeSource(p, weight) {
    const rect = { x: 0, y: 0, width: p.width, height: p.height };
    const wf = (x, y) => weight[y * p.width + x];
    return { ...statistics(p, rect, wf), tone: clothTones(p, rect, wf) };
  }

  function analyzeReference(p, rect) {
    if (!rect || rect.width < 3 || rect.height < 3) throw Error('请在参考图上拖框选取色范围（至少3×3），避开背景');
    return { ...statistics(p, rect), tone: clothTones(p, rect) };
  }

  // 全图渲染：transform 逐像素 + 32768 色 LRU-ish 缓存（原版同款 clear-all）+ 权重 alpha
  function renderToImageData(src, weight, transform, onProgress) {
    const W = src.width, H = src.height, out = new Uint8ClampedArray(src.data), cache = new Map();
    let dirty = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4, w = weight[y * W + x], a = src.data[i + 3] / 255;
        if (w <= 0 || a <= 0) { out[i + 3] = 0; continue; }
        const r = src.data[i], g = src.data[i + 1], b = src.data[i + 2], ck = (r << 16) | (g << 8) | b;
        let final = cache.get(ck);
        if (!final) {
          final = transform([r, g, b]);
          if (cache.size >= 32768) cache.clear();
          cache.set(ck, final);
        }
        out[i] = final[0]; out[i + 1] = final[1]; out[i + 2] = final[2];
        out[i + 3] = Math.round(clamp(w * a * 255, 0, 255));
        dirty++;
      }
      if (onProgress && (y & 255) === 0) onProgress(y / H, dirty);
    }
    return { width: W, height: H, data: out, painted: dirty };
  }
  function analyzeReferenceMask(p, mask) {
    const size = p.width * p.height;
    if (!mask || mask.length !== size) throw Error('上衣取色蒙版尺寸不匹配');
    let covered = 0;
    for (let i = 0; i < size; i++) if (mask[i] && p.data[i * 4 + 3] >= 240) covered++;
    if (covered < Math.max(32, Math.ceil(size * .002))) {
      throw Error('未识别到足够可靠的上衣布料，请在参考图上手动框选上衣内部取色');
    }
    const sample = { x: 0, y: 0, width: p.width, height: p.height };
    const weight = (x, y) => mask[y * p.width + x] / 255;
    const coverage = covered / size;
    return { ...statistics(p, sample, weight), tone: clothTones(p, sample, weight),
      method: 'reference-upper-garment', uncertain: coverage < .01, coverage: Math.round(coverage * 100) };
  }


  // 原生调整层配方，按从底到顶顺序保存；不包含调色后的像素结果。
  function buildNativeRecipe(stats, options = {}) {
    const pipe = buildPipelineMode(stats, options), base = pipe.base;
    const layers = [];
    const add = (name, kind, blend, extra, opacity = 1, fillOpacity = 1) => layers.push({ name, kind, blend, opacity, fillOpacity, ...extra });
    for (const adjustment of pipe.tone.adjustments) {
      const value = adjustment.value;
      if (adjustment.kind === 'contrast') add('对比度—曲线', 'curves', 'luminosity', { channels: [smoothPoints(x => x - 25 * value * Math.sin(2 * Math.PI * x / 255))] });
      if (adjustment.kind === 'shadows' || adjustment.kind === 'highlights') {
        const points = adjustment.kind === 'shadows' && value > 0
          ? [{ input: 0, output: Math.round(85 * value) }, { input: 255, output: 255 }]
          : smoothPoints(x => { const t = adjustment.kind === 'shadows' ? Math.max(0, (128 - x) / 128) : Math.max(0, (x - 128) / 127); return x + 40 * value * t * t; });
        add(adjustment.kind === 'shadows' ? '阴影—曲线' : '高光—曲线', 'curves', 'luminosity', { channels: [points] });
      }
    }
    if (pipe.mode !== 'mode5') add('柔和明暗—曲线', 'curves', 'luminosity', { channels: [base.bright] });
    if (pipe.mode === 'mode1') {
      add('主色匹配—RGB曲线', 'curves', 'color', { channels: [identityCurve(), ...base.channels] });
      add('颜色增强—纯色填充', 'solid', 'color', { rgb: base.target.map(v => Math.round(clamp(v))) }, pipe.solid.opacity, pipe.solid.fillOpacity);
    } else if (pipe.mode === 'mode2') {
      add('参考颜色—可选颜色（绝对）', 'selectiveColor', 'normal', { adjustment: base.adjustment }, base.cs);
      add('颜色辅助—纯色填充', 'solid', 'color', { rgb: base.fillRGB }, pipe.solid.opacity, pipe.solid.fillOpacity);
    } else if (pipe.mode === 'mode3') {
      add('参考明暗色阶—渐变映射', 'gradientMap', 'normal', { stops: base.colorStops }, base.cs);
    } else if (pipe.mode === 'mode5') {
      add('亮度层次—色阶', 'levels', 'luminosity', base.levels, base.cs);
      add('参考颜色—色阶配色', 'solid', 'color', { rgb: base.target }, base.cs);
    } else {
      const adjustment = {};
      for (const ch of ['red', 'green', 'blue']) {
        adjustment[ch] = {};
        for (const c of ['red', 'green', 'blue', 'constant']) adjustment[ch][c] = Math.round(base.adjustment[ch][c] * (base.same ? 1 : 100));
      }
      add('参考RGB—通道混合器', 'channelMixer', 'normal', { adjustment }, base.cs);
    }
    for (const a of pipe.tone.adjustments) if (a.kind === 'hue' || a.kind === 'saturation') {
      add(a.kind === 'hue' ? '色相—色相饱和度' : '饱和度—色相饱和度', 'hueSaturation', 'normal', { colorize: false, hue: a.kind === 'hue' ? a.value : 0, saturation: a.kind === 'saturation' ? Math.round(a.value * 100) : 0 });
    }
    if (pipe.colorize.enabled) add('着色—色相饱和度', 'hueSaturation', 'normal', { colorize: true, hue: pipe.colorize.hue, saturation: pipe.colorize.saturation }, pipe.colorize.opacity);
    return { version: 1, mode: pipe.mode, algorithm: 'colorlab-native-v1', layers };
  }

  const api = {
    clamp, lum, rgbLab, labRgb, setLum, curveLUT, identityCurve, softAnchor, shadowAnchor,
    TONE_Q, statistics, clothTones, softModel, manualColorModel, colorizationModel,
    buildPipeline, buildWeight, analyzeSource, analyzeReference, renderToImageData, hueSaturationRGB,
    analyzeReferenceMask, buildPipelineMode, buildNativeRecipe,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window === 'object' ? window : globalThis);
