export const stripePixels = value => Number(value).toFixed(2);

export function adjustStripeBands(bands, scale, colorId, replacements = {}) {
    const factor = Math.max(.25, Math.min(2, scale));
    return bands.map(band => ({
        ...band, width: band.width * (colorId === "all" || band.id === colorId ? factor : 1),
        color: replacements[band.id] || band.color,
    }));
}

export function stripePeriod(bands) {
    return bands.reduce((sum, band) => sum + band.width, 0);
}

export function stripeTexturePng(bands) {
    const period = stripePeriod(bands);
    const canvas = document.createElement("canvas");
    // Rasterize exactly one repeat at an oversampled resolution. Its first
    // pixel follows the last pixel of the preceding tile.
    canvas.width = 128;
    canvas.height = Math.min(4096, Math.max(8, Math.round(period * 4)));
    const ctx = canvas.getContext("2d");
    let position = 0, edge = 0;
    for (const band of bands) {
        position += band.width;
        const end = Math.round(position / period * canvas.height);
        ctx.fillStyle = band.color;
        ctx.fillRect(0, edge, canvas.width, end - edge);
        edge = end;
    }
    return canvas;
}

export function stripeInstruction(name, analysis, target) {
    const bands = target.map(band => `${band.color} / ${stripePixels(band.width)} px`).join(" → ");
    return [
        `编辑区域：${name}。以原照片为底稿，只调整指定衣片内已有条纹的宽度和疏密。纹理 PNG 用作色带顺序和相对宽度标尺。`,
        `在原图平整处垂直于条纹测量。原周期 ${stripePixels(analysis.period)} px，目标周期 ${stripePixels(stripePeriod(target))} px。每周期的颜色和宽度顺序为 ${bands}。`,
        `取样处条纹方向为 ${stripePixels(analysis.angle)}°（图像水平为 0°）。在固定衣片边界内按目标周期连续重复，沿原图各处的纹理方向、透视和褶皱延伸，在车缝、折边和遮挡处截断。`,
        "保留原图尺寸、衣片轮廓、车缝、布纹、褶皱、反光和阴影。其他衣片、人物及背景保持原样。只输出完成后的原照片画面。",
    ].join("\n");
}
