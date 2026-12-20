export const NANO_BANANA_3_ID = "gemini-nano-banana-3";
export const isNanoBanana3 = model => /^(?:gemini-)?nano-banana-3(?:-preview)?$/i.test(String(model || "").trim().split("/").at(-1));

export const LAYER_PROMPT = "分层svg";
export const isLayerPrompt = task => isNanoBanana3(task.model) &&
    (!task.imageTool || task.imageTool === "generate") && /^分层\s*svg$/i.test(String(task.prompt || "").trim());

export const IMAGE_TOOL_LABELS = {
    generate: "生图 / 编辑", mask: "蒙版编辑", upscale: "直接超分", svg: "分层 SVG",
    cutout: "对象抠图", layers: "导出 PNG 图层", segments: "实例分割图", depth: "深度图", normals: "表面法线图",
};
export const SEARCH_LABELS = { off: "关闭", web: "网页", images: "网页和图片" };
export const THINKING_LABELS = { MINIMAL: "低", MEDIUM: "中", HIGH: "高" };

const tools = {
    generate: { ratios: true, autoSize: true },
    mask: { input: true, prompt: "只修改蒙版的白色区域。" },
    upscale: { input: true, sizes: ["2K", "4K", "8K"], task: "UPSCALE" },
    svg: { ratios: true, sizes: ["1K", "2K"], task: "SVG_LAYERING", prompt: "输出带独立图层和可编辑文字的 SVG。" },
    cutout: { input: true, ratios: true, sizes: ["1K", "2K"], png: true, background: "transparent",
        prompt: "抠出指定对象（未指定时取主对象），保留原图中的对象位置和大小，其他区域输出真实透明通道。" },
    layers: { input: true, ratios: true, sizes: ["1K", "2K"], png: true,
        prompt: "拆分为 3 到 6 张独立的全画幅 PNG。第一张为补全后的背景，其余为透明底前景图层。每层与原图对齐，保持位置与大小，并按从底到顶的顺序返回。" },
    segments: { input: true, ratios: true, sizes: ["1K", "2K"], png: true,
        prompt: "生成与原图像素对齐的实例分割图。每个对象实例使用不同的纯 RGB 色块，背景为纯黑，无渐变、描边或文字。" },
    depth: { input: true, ratios: true, sizes: ["1K", "2K"], png: true,
        prompt: "输出与原图像素对齐的单目相对深度灰度图，近处亮，远处暗，避免叠加原图纹理、光照或文字。" },
    normals: { input: true, ratios: true, sizes: ["1K", "2K"], png: true,
        prompt: "输出与原图像素对齐的相机空间表面法线图。X 向右、Y 向上、Z 朝向镜头。RGB 分别编码 (1−Nx)/2、(1+Ny)/2、(1+Nz)/2，去除光照和纹理。" },
};

export function nanoBanana3Tool(id) {
    return Object.hasOwn(tools, id) ? tools[id] : tools.generate;
}

export function nanoBanana3ImageOptions(options, id) {
    const tool = nanoBanana3Tool(id);
    return {
        ...options,
        ratios: tool.ratios ? options.ratios : [],
        sizes: tool.sizes ?? (tool.autoSize ? options.sizes : []),
        autoSize: !!tool.autoSize,
    };
}

export function geminiSearchTools(mode) {
    if (mode !== "web" && mode !== "images") return undefined;
    return [{ googleSearch: { searchTypes: { webSearch: {}, ...(mode === "images" ? { imageSearch: {} } : {}) } } }];
}

export function nanoBanana3Payload(task, images, options) {
    const id = task.imageTool || "generate";
    const tool = nanoBanana3Tool(id);
    const fail = message => { throw Object.assign(Error(message), { retryable: false }); };
    if (tool.input && !images.length) fail("请先捕获要处理的图像");
    if (id === "mask" && (!task.prompt || !task.mask?.base64 || task.mask.mimeType !== "image/png")) {
        fail("蒙版编辑需要修改说明和与底图同尺寸的黑白 PNG 蒙版");
    }
    const input = id === "upscale" ? images.slice(0, 1) : images;
    const imagePart = (image, referenceType) => ({
        inlineData: { mimeType: image.mimeType || "image/png", data: image.base64 },
        ...(referenceType ? { imageMetadata: { referenceType } } : {}),
    });
    const parts = input.map((image, index) => imagePart(image, id === "mask" && index === 0 ? "BASE_IMAGE" : undefined));
    if (id === "mask") parts.push(imagePart(task.mask, "MASK"));
    const prompt = id === "upscale" ? "" : [task.prompt, tool.prompt].filter(Boolean).join("\n\n");
    if (prompt) parts.push({ text: prompt });
    const { sizes, ratios } = nanoBanana3ImageOptions(options, id);
    const imageSize = sizes.includes(task.size) ? task.size : tool.sizes?.find(size => size === "2K");
    const background = tool.background || (id === "generate" ? task.background : undefined);
    const imageConfig = {
        ...(imageSize ? { imageSize } : {}),
        ...(ratios.includes(task.aspectRatio) ? { aspectRatio: task.aspectRatio } : {}),
        ...(tool.task ? { task: tool.task } : {}),
        ...(["opaque", "transparent"].includes(background) ? { background: background.toUpperCase() } : {}),
    };
    const usePng = tool.png || id === "mask" || background === "transparent";
    const thinkingLevel = Object.hasOwn(THINKING_LABELS, task.thinkingLevel) ? task.thinkingLevel : "MEDIUM";
    const search = id === "generate" ? geminiSearchTools(task.googleSearch) : undefined;
    return {
        contents: [{ role: "user", parts }],
        ...(search ? { tools: search } : {}),
        generationConfig: {
            responseModalities: id === "upscale" ? ["IMAGE"] : ["TEXT", "IMAGE"],
            ...(id === "upscale" ? {} : { thinkingConfig: { thinkingLevel, includeThoughts: false } }),
            ...(Object.keys(imageConfig).length ? { imageConfig } : {}),
            ...(usePng ? { responseFormat: { image: { mimeType: "IMAGE_PNG" } } } : {}),
        },
    };
}
