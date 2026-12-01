const dimension = {
    stripe: ["(?:条纹.{0,4})?(?:周期|宽度|整体|大小)|条纹", "周期"],
    dot: ["(?:波点.{0,4})?(?:直径|大小)|波点", "直径"],
    gap: ["(?:波点.{0,4})?(?:圆心间距|中心间距|间距)", "间距"],
};

function readDimension(text, field, baseline) {
    const [subject, label] = dimension[field];
    const value = "(\\d+(?:\\.\\d+)?)\\s*(%|倍|px|像素)";
    const operation = "(缩小|减小|缩窄|变细|放大|加大|增大|加宽|增加|改为|设为|调整为|缩放到|缩小到|放大到|调整到|缩放至|改到|为|到|至)?";
    const matches = [...text.matchAll(new RegExp(`(?:${subject})\\s*${operation}\\s*${value}`, "gi"))];
    const keep = new RegExp(`(?:保持|保留)\\s*(?:${subject})|(?:${subject})\\s*(?:保持原样|保持不变|不变|不动)`).test(text);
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

export function resolvePatternSpec({ instruction, type, source, piece, measured, pixelsPerReferencePixel }) {
    const text = instruction.normalize("NFKC").replace(/％/g, "%");
    if (!piece.trim()) throw Error("请填写作用衣片，例如衣身或左袖");
    if (!text.trim()) throw Error("请输入精准提示词");
    if ((type === "stripe" && /波点|圆点/.test(text)) || (type === "dot" && /条纹/.test(text))) throw Error("提示词中的纹理类型与面板选择冲突");
    if (source === "original" && /(?:图\s*2|图二)/.test(text)) throw Error("提示词提到了图二，请选择图二作为纹理来源");
    const namedPiece = /(?:编辑区域|作用衣片|只处理)\s*[:：]\s*([^，。；\n]+)/.exec(text)?.[1]?.trim();
    if (namedPiece && namedPiece !== piece.trim()) throw Error("提示词与面板指定的衣片不一致");
    const baseline = Number(pixelsPerReferencePixel);
    if (!Number.isFinite(baseline) || baseline <= 0) throw Error("请填写图二到图一的像素比例");
    const clauses = text.match(/\d+(?:\.\d+)?\s*(?:%|倍|px|像素)/gi) || [];
    if (type === "stripe") {
        const period = stripePeriodOf(measured.bands) * baseline;
        const width = readDimension(text, "stripe", period);
        if (width.count !== clauses.length || (!width.count && source === "original")) throw Error("请明确尺寸，例如「条纹宽度缩小 30%」或「条纹周期设为 24 px」");
        const bands = measured.bands.map(band => ({ ...band, width: band.width / stripePeriodOf(measured.bands) * width.value }));
        if (!Number.isFinite(width.value) || bands.some(band => band.width < 2) || width.value > 512) throw Error("目标条纹超出可测范围，每条至少 2 px，周期最多 512 px");
        return { type, piece: piece.trim(), bands, period: width.value };
    }
    const size = readDimension(text, "dot", measured.diameter * baseline);
    const gap = readDimension(text, "gap", measured.spacingX * baseline);
    if (size.count + gap.count !== clauses.length || (!size.count && !gap.count && source === "original")) throw Error("请明确尺寸，例如「波点直径放大 1.5 倍，间距不变」");
    const spacingY = gap.value * measured.spacingY / measured.spacingX;
    if (!Number.isFinite(size.value) || !Number.isFinite(gap.value) || size.value < 3 ||
        Math.max(gap.value, spacingY) > 512 || Math.min(gap.value, spacingY) - size.value < 2) {
        throw Error("目标波点超出可测范围，直径至少 3 px，两点边缘至少相隔 2 px，间距最多 512 px");
    }
    return { type, piece: piece.trim(), diameter: size.value, spacingX: gap.value, spacingY, stagger: measured.stagger,
        foreground: measured.foreground, background: measured.background };
}

export const stripePeriodOf = bands => bands.reduce((sum, band) => sum + band.width, 0);
const px = number => number.toFixed(2) + " px";

export function describePattern(spec) {
    return spec.type === "stripe"
        ? `周期 ${px(spec.period)}，每周期 ${spec.bands.map(band => `${band.color} ${px(band.width)}`).join(" → ")}`
        : `直径 ${px(spec.diameter)}，列距 ${px(spec.spacingX)}，行距 ${px(spec.spacingY)}，${spec.stagger ? "交错排列" : "对齐排列"}`;
}

export function patternPrompt(instruction, spec, source, width, height) {
    return [
        instruction.trim(),
        `图一是目标原图，尺寸 ${width} × ${height}。只修改 Photoshop 选定的「${spec.piece}」衣片。画布与人物构图保持原样。`,
        source === "reference" ? "图二是图案取样，只取颜色、形状、重复顺序和排列方式。图一决定衣片形状与明暗。" : "沿用图一原有印花的颜色、形状和重复顺序。",
        `最终纹理标尺图展示按本次尺寸生成的单元。平整参考面以图一原始像素计，${describePattern(spec)}。按此数值重建多次重复，沿衣片方向、透视和折曲自然变化。`,
        "保留原有布料质感、光影、缝线、皮肤、头发、配饰和背景。保持各衣片独立，选区外保持原样。只返回完成的图像。",
    ].join("\n");
}
