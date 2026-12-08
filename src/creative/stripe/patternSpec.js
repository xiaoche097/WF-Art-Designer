const dimension = {
    stripe: ["(?:条纹.{0,4})?(?:周期|宽度|整体|大小)|条纹", "周期"],
    dot: ["(?:波点.{0,4})?(?:直径|大小)|波点", "直径"],
    gap: ["(?:波点.{0,4})?(?:圆心间距|中心间距|间距)", "间距"],
};

function readDimension(text, field, baseline) {
    const [subject, label] = dimension[field];
    const value = "(\\d+(?:\\.\\d+)?)\\s*(%|倍|px|像素)";
    const operation = "(缩小|减小|缩窄|变细|放大|加大|增大|加宽|增加|改为|设为|调整为|缩放到|缩小到|放大到|调整到|缩放至|改到|为|到|至)?";
    const matches = [...text.matchAll(new RegExp(`(?:${subject})\\s*${operation}\\s*(?:原(?:来的|有的)\\s*)?${value}`, "gi"))];
    const keep = new RegExp(`(?:保持|保留)\\s*(?:${subject})\\s*(?=$|[，。；、,.;\\n])|(?:${subject})\\s*(?:保持原样|保持不变|不变|不动)`).test(text);
    const values = matches.map(([, verb = "", number, unit]) => {
        const amount = Number(number);
        if (unit === "px" || unit === "像素") {
            if (/^(缩小|减小|缩窄|变细|放大|加大|增大|加宽|增加)$/.test(verb)) {
                return baseline + amount * (/^(缩|减|变细)/.test(verb) ? -1 : 1);
            }
            return amount;
        }
        if (unit === "%" && /^(缩小|减小|缩窄|变细|放大|加大|增大|加宽|增加)$/.test(verb)) {
            return baseline * (1 + amount / 100 * (/^(缩|减|变细)/.test(verb) ? -1 : 1));
        }
        return baseline * (unit === "%" ? amount / 100 : amount);
    });
    if (keep) values.push(baseline);
    if (values.some(number => Math.abs(number - values[0]) > .01)) throw Error(`${label}指令冲突，请只保留一个目标值`);
    return { value: values[0] ?? baseline, count: matches.length };
}

export function resolvePatternSpec({ instruction, type, source, piece, measured, pixelsPerReferencePixel, size, unit = "percent" }) {
    const text = instruction.normalize("NFKC").replace(/％/g, "%");
    if ((type === "stripe" && /波点|圆点/.test(text)) || (type === "dot" && /条纹/.test(text))) throw Error("提示词中的纹理类型与面板选择冲突");
    if (source === "original" && /(?:图\s*2|图二)/.test(text)) throw Error("提示词提到了图二，请选择图二作为纹理来源");
    const namedPiece = /(?:编辑区域|作用衣片|只处理)\s*:\s*([^,。;\n]+)/.exec(text)?.[1]?.trim();
    if (namedPiece && piece.trim() && namedPiece !== piece.trim()) throw Error("提示词与面板指定的衣片不一致");
    const baseline = Number(pixelsPerReferencePixel);
    if (!Number.isFinite(baseline) || baseline <= 0) throw Error("请填写图二到图一的像素比例");
    const clauses = text.match(/\d+(?:\.\d+)?\s*(?:%|倍|px|像素)/gi) || [];
    const entered = size != null && String(size).trim() !== "";
    const targetSize = original => entered ? Number(size) * (unit === "px" ? 1 : original / 100) : original;
    const pieceName = piece.trim() || namedPiece || "当前衣片";
    if (type === "stripe") {
        const measuredPeriod = stripePeriodOf(measured.bands);
        const period = measuredPeriod * baseline;
        const width = readDimension(text, "stripe", period);
        if (width.count !== clauses.length) throw Error("请明确尺寸，例如「条纹宽度缩小 30%」或「条纹周期设为 24 px」");
        const value = entered ? targetSize(period) : width.value;
        if (entered && width.count && Math.abs(width.value - value) > .01) throw Error("数值设置和提示词中的条纹尺寸不一致");
        const bands = measured.bands.map(band => ({ ...band, width: band.width / measuredPeriod * value }));
        if (!Number.isFinite(value) || bands.some(band => band.width < 2) || value > 512) throw Error("目标条纹超出可测范围，每条至少 2 px，周期最多 512 px");
        return { type, piece: pieceName, sourcePeriod: period, bands, period: value };
    }
    const diameter = measured.diameter * baseline;
    const dot = readDimension(text, "dot", diameter);
    const gap = readDimension(text, "gap", measured.spacingX * baseline);
    if (dot.count + gap.count !== clauses.length) throw Error("请明确尺寸，例如「波点直径放大 1.5 倍，间距不变」");
    const value = entered ? targetSize(diameter) : dot.value;
    if (entered && dot.count && Math.abs(dot.value - value) > .01) throw Error("数值设置和提示词中的波点直径不一致");
    const spacingY = gap.value * measured.spacingY / measured.spacingX;
    const neighbor = measured.stagger ? Math.min(gap.value, spacingY * 2, Math.hypot(gap.value / 2, spacingY)) : Math.min(gap.value, spacingY);
    if (!Number.isFinite(value) || !Number.isFinite(gap.value) || value < 3 || Math.max(gap.value, spacingY) > 512 || neighbor - value < 2) {
        throw Error("目标波点超出可测范围，直径至少 3 px，两点边缘至少相隔 2 px，间距最多 512 px");
    }
    return { type, piece: pieceName, diameter: value, spacingX: gap.value, spacingY, stagger: measured.stagger,
        keepCenters: source === "original" && Math.abs(gap.value - measured.spacingX * baseline) <= .01,
        foreground: measured.foreground, background: measured.background };
}

export const stripePeriodOf = bands => bands.reduce((sum, band) => sum + band.width, 0);
const px = number => number.toFixed(2) + " px";

export function describePattern(spec, scale = 1) {
    return spec.type === "stripe"
        ? `周期 ${px(spec.period * scale)}，每周期 ${spec.bands.map(band => `${band.color} ${px(band.width * scale)}`).join(" → ")}`
        : `直径 ${px(spec.diameter)}，列距 ${px(spec.spacingX)}，行距 ${px(spec.spacingY)}，${spec.stagger ? "交错排列" : "对齐排列"}`;
}

export function patternPrompt(instruction, spec, source, width, height) {
    if (spec.type === "stripe") {
        const original = source === "original";
        return [
            `以图一原照为底稿，局部调整「${spec.piece}」表面印花的条纹宽度和疏密。图一原始内容尺寸为 ${width} × ${height} px。`,
            original ? "从图一读取现有条纹的色组、相邻颜色顺序和各色宽度比例，调整后仍沿相同顺序重复。"
                : "图二是图案取样，用来确定条纹的色组、相邻颜色顺序和各色宽度比例。衣片形状、明暗和局部走向取自图一。",
            original ? `在原图平整处垂直于条纹测量。源周期 ${px(spec.sourcePeriod)}，目标为原宽度的 ${(spec.period / spec.sourcePeriod * 100).toFixed(2)}%，目标${describePattern(spec)}。`
                : `在目标衣片平整处垂直于条纹测量，使用图一原始像素标尺。目标${describePattern(spec)}。`,
            "让条纹在固定的衣片边界内按目标周期连续重复。沿用原条纹在每块衣片上的方向和弯曲，随透视、褶皱自然压缩，在缝线、折边和遮挡处按原结构截断。",
            "保留原衣片轮廓、车缝、布纹、褶皱、反光和阴影。保持人物姿态、皮肤、配饰、背景与画面构图。编辑范围以附件选区为准。",
            instruction.trim() && `用户补充要求（尺寸以计算值为准）：${instruction.trim()}`,
            "只输出完成后的原照片画面。",
        ].filter(Boolean).join("\n");
    }
    return [
        instruction.trim(),
        `图一是目标原图，尺寸 ${width} × ${height}。只修改 Photoshop 选定的「${spec.piece}」衣片。画布与人物构图保持原样。`,
        source === "reference" ? "图二是图案取样，只取颜色、形状、重复顺序和排列方式。图一决定衣片形状与明暗。" : "沿用图一原有印花的颜色、形状和重复顺序。",
        `最终纹理标尺图展示按本次尺寸生成的单元。平整参考面以图一原始像素计，${describePattern(spec)}。按此数值重建多次重复，沿衣片方向、透视和折曲自然变化。`,
        "保留原有布料质感、光影、缝线、皮肤、头发、配饰和背景。保持各衣片独立，选区外保持原样。只返回完成的图像。",
    ].join("\n");
}
